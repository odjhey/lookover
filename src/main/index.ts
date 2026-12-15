import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, net, protocol, session, shell, webContents } from 'electron'
import { copyFile, mkdir, open, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { constants } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { randomUUID } from 'node:crypto'
import { findingStage, recordFindingChanges, saveReviewerNote } from '../shared/agent-findings'
import { agentCommandSchema, agentCursorSchema, agentLinkSchema, noteConflictSchema, reviewerFindingActionSchema } from '../shared/agent-schema'
import { AgentServer } from './agent-server'
import { applyWorkspaceCommand, findingScopeLabel, inScope, LIVE_PANE_LIMIT, livePaneCount, replaceActiveLayout, requirePaneBudget, storedState } from '../shared/library'
import { copyPane, findingsByIds, findingsToSend, initialState, isSensitive, minimalSelection, nextRoleColour, pageUrl, prepareExport, redactSensitiveFinding, renderMarkdown, safeResumeUrl, screenshotName, sensitivePageUrl, snapshotPane } from '../shared/logic'
import { chromeShortcuts, type AppState, type ElementFinding, type Finding, type FindingScope, type HttpAuthChallenge, type LinkAction, type Pane, type ReviewEvent, type Selection, type Session, type SessionTarget, type Workspace } from '../shared/model'
import { pathsSchema } from '../shared/element-schema'
import { batchIdsSchema, chromeSchema, findingLinkActionSchema, findingScopeSchema, linkCommandSchema, panesSchema, parseTiling, selectionSchema, sessionNameSchema, sessionTargetSchema, stateSchema, tagCommandSchema, workspaceCommandSchema, workspaceSizeSchema } from '../shared/schema'
import { applyLinkCommand, linkUrl } from '../shared/links'
import { applyTagCommand, tagNames } from '../shared/tags'
import { reviewerThreadCommand, writeThread } from '../shared/threads'
import { addTile, retainTiles, type Tiling } from '../shared/tiling'
import { guestWorkspaceKeys } from '../shared/workspace'
import { registerWorkspaceFiles } from './workspace-file-ipc'
import { productName, version } from '../../package.json'
import windowIcon from '../../build/icons/256x256.png?asset'

app.setName(productName)
const customData = process.env.REVIEW_USER_DATA
if (customData) app.setPath('userData', resolve(customData))
protocol.registerSchemesAsPrivileged([{ scheme: 'review-capture', privileges: { standard: true, secure: true, supportFetchAPI: true } }])
let window: BrowserWindow
let state: AppState
let store: string
let workspace = { x: 0, y: 0, width: 0, height: 0 }
let captureDir: string
let agents: AgentServer | undefined
const agentFilteredSessions = new WeakSet<Electron.Session>()
let workspaceMode = false
let recordingChord = false
let forwardingChordTo: Electron.WebContents | undefined
const mac = process.platform === 'darwin'
const guestPreload = resolve(import.meta.dirname, '../preload/guest.cjs')
const guests = new Map<number, string>()
const observedSafeUrls = new Map<number, string>()
interface GuestAttachment {
  promise: Promise<string>
  resolve(paneId: string): void
  reject(error: Error): void
}
const attachments = new Map<number, GuestAttachment>()
const authQueue = new Map<string, {
  challenge: HttpAuthChallenge
  reply: (username?: string, password?: string) => void
}>()
let activeAuth: string | undefined
let quitting = false
let operations = Promise.resolve<unknown>(undefined)

function serial<T>(operation: () => Promise<T>): Promise<T> {
  const result = operations.then(operation)
  operations = result.catch(() => undefined)
  return result
}
function text(value: unknown, max: number): string {
  if (typeof value !== 'string' || value.length > max) throw new Error('Invalid text field.')
  return value
}
async function persist(nextState: AppState): Promise<AppState> {
  nextState = { ...nextState, revision: Math.max(nextState.revision, state?.revision ?? -1) + 1 }
  await writeFile(`${store}.tmp`, JSON.stringify(storedState(nextState), null, 2), { mode: 0o600 })
  await rename(`${store}.tmp`, store)
  state = nextState
  return state
}
function handle(channel: string, action: (...args: unknown[]) => Promise<unknown>): void {
  ipcMain.handle(channel, (event, ...args) => {
    if (event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame)
      throw new Error('This operation is only available to the review shell.')
    return serial(() => action(...args))
  })
}

function notify(event: ReviewEvent): void {
  if (window && !window.isDestroyed()) window.webContents.send('review:event', event)
}

function showNextAuth(): void {
  if (activeAuth) return
  const next = authQueue.values().next().value
  if (!next) return
  activeAuth = next.challenge.id
  notify({ kind: 'httpAuth', challenge: next.challenge })
}

function cancelAuth(guestId?: number): void {
  for (const [id, { challenge, reply }] of authQueue) {
    if (guestId !== undefined && challenge.guestId !== guestId) continue
    authQueue.delete(id)
    if (activeAuth === id) {
      activeAuth = undefined
      notify({ kind: 'httpAuthDismissed', id })
    }
    reply()
  }
  showNextAuth()
}

function bindHttpAuth(guest: Electron.WebContents): void {
  const guestId = guest.id
  guest.on('login', (event, details, auth, reply) => {
    event.preventDefault()
    if (quitting || window.isDestroyed()) { reply(); return }
    const { host, port, scheme, realm, isProxy } = auth
    // Chromium normalizes the scheme token. Preserve its wire spelling when
    // available, skipping commas inside quoted challenge parameters.
    const headers = details.responseHeaders?.[isProxy ? 'proxy-authenticate' : 'www-authenticate']
    const parts = (Array.isArray(headers) ? headers.join(',') : headers)?.match(/(?:[^,"]|"(?:[^"\\]|\\.)*")+/g)
    const wireScheme = parts?.map(part => part.trimStart().match(/^[^\s=]+(?=\s|$)/)?.[0])
      .find(token => token?.toLowerCase() === scheme.toLowerCase())
    const id = randomUUID()
    authQueue.set(id, { challenge: {
      id, guestId, host, port, scheme: wireScheme ?? scheme, realm, isProxy,
      insecure: details.url.startsWith('http:'), retry: !details.firstAuthAttempt
    }, reply })
    showNextAuth()
  })
  guest.on('did-start-navigation', event => { if (event.isMainFrame) cancelAuth(guestId) })
  guest.on('render-process-gone', () => cancelAuth(guestId))
  guest.once('destroyed', () => cancelAuth(guestId))
}
function showFailure(error: unknown): void {
  notify({ kind: 'notice', message: error instanceof Error ? error.message : 'Operation failed.' })
}
function setWorkspaceMode(active: boolean, paneId?: string): void {
  workspaceMode = active && state.chrome.workspaceShortcuts
  notify({ kind: 'workspaceMode', active: workspaceMode, paneId })
}

function activeWorkspace(): Workspace {
  return state.workspaces.find(item => item.id === state.activeWorkspaceId)!
}

function newSession(owner: Workspace, name: string): Session {
  return { id: randomUUID(), name, colour: nextRoleColour(owner.sessions.map(item => item.colour)) }
}

function savePaneLayout(panes: Pane[], tiling: Tiling, created?: Session): Promise<AppState> {
  const next = replaceActiveLayout(state, panes, tiling)
  if (created) next.workspaces = next.workspaces.map(item => item.id === next.activeWorkspaceId
    ? { ...item, sessions: [...item.sessions, created] } : item)
  return persist(next)
}

function livePane(paneId: unknown) {
  for (const item of state.workspaces) {
    if (!state.liveWorkspaceIds.includes(item.id)) continue
    const pane = item.panes.find(pane => pane.id === paneId)
    if (pane && item.sessions.some(session => session.id === pane.session)) return pane
  }
}

function guestForPane(paneId: string): Electron.WebContents | undefined {
  for (const [guestId, id] of guests) {
    if (id === paneId) return webContents.fromId(guestId) ?? undefined
  }
}

function associateGuest(paneId: unknown, guestId: unknown): Electron.WebContents {
  const pane = livePane(paneId)
  const guest = typeof guestId === 'number' ? webContents.fromId(guestId) : undefined
  const attachment = guest ? attachments.get(guest.id) : undefined
  if (!pane || !guest || !attachment || guest.session !== session.fromPartition(`persist:${pane.session}`) ||
    (guests.has(guest.id) && guests.get(guest.id) !== pane.id) ||
    [...guests].some(([id, mappedPane]) => id !== guest.id && mappedPane === pane.id))
    throw new Error('Guest does not belong to this pane.')
  guests.set(guest.id, pane.id)
  attachment.resolve(pane.id)
  return guest
}

function loadGuestPage(guest: Electron.WebContents, url: string): void {
  const guestId = guest.id
  // Electron logs rejected WebviewTag.loadURL calls in its internal IPC
  // handler even if the renderer catches the rejection.
  void guest.loadURL(url).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ERR_ABORTED' || error.errno === -3 || guest.isDestroyed()) return
    const pane = state.panes.find(item => item.id === guests.get(guestId))
    if (!pane) return
    const code = error.code && /^ERR_[A-Z0-9_]+$/.test(error.code) ? `: ${error.code}` : ''
    notify({ kind: 'notice', message: `Could not load ${pane.label}${code}` })
  })
}

function currentSafeUrl(paneId: string): string | undefined {
  const guest = guestForPane(paneId)
  if (!guest || guest.isDestroyed()) return undefined
  const last = observedSafeUrls.get(guest.id)
  return safeResumeUrl(guest.getURL(), state.sensitivePaths)
    ?? (last && safeResumeUrl(last, state.sensitivePaths))
}

async function closeInactiveGuests(): Promise<void> {
  let closing: Promise<void>[] | undefined
  for (const [guestId, paneId] of guests) {
    if (livePane(paneId)) continue
    const guest = webContents.fromId(guestId)
    if (!guest || guest.isDestroyed()) continue
    cancelAuth(guestId)
    const { promise, resolve } = Promise.withResolvers<void>()
    guest.once('destroyed', () => resolve())
    if (closing) closing.push(promise)
    else closing = [promise]
    guest.close({ waitForBeforeUnload: false })
  }
  // Let closing guests release their slots before the shell mounts the new workspace.
  if (closing) await Promise.all(closing)
}

function bindShortcuts(contents: Electron.WebContents, guest = false): void {
  const consumed = new Set<string>()
  contents.on('before-input-event', (event, input) => {
    if (forwardingChordTo === contents) return
    if (input.type === 'keyUp' || input.isAutoRepeat) {
      if (consumed.has(input.code)) event.preventDefault()
      if (input.type === 'keyUp') consumed.delete(input.code)
      return
    }
    if (input.type !== 'keyDown') return
    consumed.delete(input.code)
    if (activeAuth || (!guest && recordingChord)) return
    const prevent = (): void => { consumed.add(input.code); event.preventDefault() }
    const paneId = guest ? guests.get(contents.id) : undefined
    if (guest && (!paneId || !state.panes.some(pane => pane.id === paneId))) return
    const key = input.key.toLowerCase()
    if (!input.isComposing) {
      const primary = mac ? input.meta && !input.control : input.control && !input.meta
      const binding = state.chrome.workspaceChord
      const chord = !input.alt && primary && input.shift === binding.startsWith('Shift+') && key === binding.at(-1)!.toLowerCase()
      const f6 = key === 'f6' && !input.alt && !input.meta && !input.control && !input.shift
      if (state.chrome.workspaceShortcuts && (chord || f6)) {
        if (chord && workspaceMode) {
          setWorkspaceMode(false, paneId)
          if (guest) return
          const target = state.tiling.current ? guestForPane(state.tiling.current) : undefined
          if (target) {
            const modifiers: Electron.KeyboardInputEvent['modifiers'] = [mac ? 'meta' : 'control']
            if (input.shift) modifiers.push('shift')
            forwardingChordTo = target
            try {
              target.focus()
              target.sendInputEvent({ type: 'keyDown', keyCode: binding.at(-1)!, modifiers })
              target.sendInputEvent({ type: 'keyUp', keyCode: binding.at(-1)!, modifiers })
            } finally { forwardingChordTo = undefined }
          }
        } else if (!workspaceMode) setWorkspaceMode(true, paneId)
        prevent()
        return
      }
      const chrome = state.chrome.keyboardShortcuts && input.shift && (input.control || input.meta) && !input.alt && chromeShortcuts[key]
      if (chrome) { prevent(); notify({ kind: 'toggleChrome', key: chrome }); return }
    }
    if (!guest || !workspaceMode) return
    prevent()
    if (!input.isComposing && !input.alt && !input.meta && !input.control && guestWorkspaceKeys.has(input.key))
      notify({ kind: 'workspaceKey', key: input.key })
  })
  if (guest) contents.on('before-mouse-event', (_, input) => {
    if (input.type !== 'mouseDown') return
    const paneId = guests.get(contents.id)
    if (!paneId || !state.panes.some(pane => pane.id === paneId)) return
    if (workspaceMode || paneId !== state.tiling.current) setWorkspaceMode(false, paneId)
  })
}

async function openLink(rawPaneId: unknown, rawUrl: unknown, rawAction: unknown, rawTarget?: unknown): Promise<AppState> {
  const source = state.panes.find(pane => pane.id === rawPaneId)
  if (!source) throw new Error('Source pane is no longer available.')
  const target = sessionTargetSchema.parse(rawTarget)
  const action = text(rawAction, 20)
  if (action !== 'pane' && action !== 'here' && action !== 'external') throw new Error('Invalid link action.')
  if (target && action !== 'pane') throw new Error('A session can only be chosen when opening a new pane.')
  const currentUrl = rawUrl === null && target ? guestForPane(source.id)?.getURL() : rawUrl
  const url = pageUrl(text(currentUrl, 8192))
  if (action === 'external') {
    await shell.openExternal(url)
    return state
  }
  if (action === 'here') {
    const guest = guestForPane(source.id)
    if (!guest) throw new Error('Source page is no longer available.')
    loadGuestPage(guest, url)
    return state
  }
  requirePaneBudget(livePaneCount(state.workspaces, state.liveWorkspaceIds) + 1)
  const owner = activeWorkspace()
  const created = target && 'newSession' in target ? newSession(owner, target.newSession) : undefined
  const sessionId = target && 'sessionId' in target ? target.sessionId : source.session
  if (!owner.sessions.some(item => item.id === sessionId)) throw new Error('Session no longer exists in this workspace.')
  if (rawUrl === null && !created && sessionId === source.session)
    throw new Error('Choose a different session for this copy.')
  const pane = { ...copyPane(source, state.panes, randomUUID(), url), session: created?.id ?? sessionId }
  const index = state.panes.indexOf(source)
  const panes = [...state.panes.slice(0, index + 1), pane, ...state.panes.slice(index + 1)]
  const tiling = addTile(state.tiling, workspace, pane.id, source.id)
  const next = await savePaneLayout(panes, tiling, created)
  notify({ kind: 'state', state: next })
  return next
}

function openGuestLink(guest: Electron.WebContents, url: string, action: LinkAction, target?: SessionTarget): void {
  const attachment = attachments.get(guest.id)
  if (!attachment) return
  void attachment.promise.then(paneId => serial(() => {
    if (guest.isDestroyed() || guests.get(guest.id) !== paneId) throw new Error('Source pane was closed.')
    if (!state.panes.some(pane => pane.id === paneId))
      throw new Error('Switch to the source workspace before opening links from its panes.')
    return openLink(paneId, url, action, target)
  })).catch(showFailure)
}

async function geometryMatches(guest: Electron.WebContents, selection: Selection): Promise<boolean> {
  return await guest.executeJavaScriptInIsolatedWorld(1001, [{ code: `(() => {
    const element = document.querySelector(${JSON.stringify(selection.selector)})
    if (!element) return false
    const rect = element.getBoundingClientRect()
    const expected = ${JSON.stringify(selection.bbox)}
    return innerWidth === ${selection.viewport.width} && innerHeight === ${selection.viewport.height} &&
      ['x', 'y', 'width', 'height'].every(key => rect[key] === expected[key])
  })()` }]) === true
}

async function capture(rawPaneId: unknown, rawGuestId: unknown, raw: unknown): Promise<AppState> {
  const pane = state.panes.find(item => item.id === rawPaneId)
  const guest = typeof rawGuestId === 'number' ? webContents.fromId(rawGuestId) : undefined
  if (!pane || !guest || guests.get(guest.id) !== pane.id) throw new Error('Pane is no longer available.')
  const currentUrl = guest.getURL()
  const sensitive = isSensitive(currentUrl, state.sensitivePaths)
  const parsedSelection = selectionSchema.parse(raw)
  const selection = sensitive ? minimalSelection(parsedSelection) : parsedSelection
  if (selection.url !== (sensitive ? sensitivePageUrl(currentUrl) : currentUrl))
    throw new Error('Page changed; pick the element again.')
  const id = randomUUID()
  let screenshot = 'skipped: sensitive path'
  if (!sensitive) {
    if (!await geometryMatches(guest, selection)) throw new Error('Page layout changed; pick the element again.')
    const image = await guest.capturePage()
    if (guest.isDestroyed() || guest.getURL() !== currentUrl || isSensitive(guest.getURL(), state.sensitivePaths))
      throw new Error('Page changed during capture; pick the element again.')
    if (!await geometryMatches(guest, selection)) throw new Error('Page layout changed during capture; pick the element again.')
    screenshot = `${id}.png`
    await writeFile(join(captureDir, screenshot), image.toPNG(), { mode: 0o600 })
  }
  const finding: ElementFinding = {
    ...selection, kind: 'element', workspaceId: state.activeWorkspaceId, timestamp: new Date().toISOString(), id, paneId: pane.id,
    role: pane.label, note: '', screenshot, paneSnapshot: snapshotPane(activeWorkspace(), pane)
  }
  try {
    return await persist({ ...state, findings: [...state.findings, finding] })
  } catch (error) {
    if (!sensitive) await unlink(join(captureDir, screenshot))
    throw error
  }
}
function findingScope(rawScope: unknown): FindingScope {
  const scope = findingScopeSchema.parse(rawScope) ?? { kind: 'workspace', id: state.activeWorkspaceId }
  if (scope.kind === 'workspace' && !state.workspaces.some(item => item.id === scope.id))
    throw new Error('Workspace no longer exists.')
  if (scope.kind === 'folder' && !state.folders.some(item => item.id === scope.id))
    throw new Error('Folder no longer exists.')
  return scope
}
function selectedFindings(rawIds: unknown, rawScope: unknown): Finding[] {
  const ids = batchIdsSchema.parse(rawIds)
  if (!ids?.length) throw new Error('Select at least one finding.')
  return findingsByIds(inScope(state, findingScope(rawScope)), ids)
}
async function setArchived(selected: Finding[], archived: boolean): Promise<AppState> {
  const ids = new Set(selected.filter(finding => archived ? !finding.archivedAt : !!finding.archivedAt).map(finding => finding.id))
  if (!ids.size) return state
  return persist(recordFindingChanges(state, ids, { action: archived ? 'archive' : 'restore' }, { kind: 'reviewer' }, new Date().toISOString()))
}
async function removeCaptures(selected: Finding[]): Promise<void> {
  let failure: unknown
  for (const finding of selected) {
    if (finding.kind !== 'element' || finding.screenshot.startsWith('skipped:')) continue
    try { await unlink(join(captureDir, finding.screenshot)) } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') continue
      failure ??= error
    }
  }
  if (failure !== undefined) {
    notify({ kind: 'state', state })
    throw new Error(`Finding deleted, but capture PNG cleanup failed: ${failure instanceof Error ? failure.message : 'Unknown file error'}`, { cause: failure })
  }
}
async function deleteArchived(rawIds: unknown, rawScope: unknown): Promise<AppState> {
  const selected = selectedFindings(rawIds, rawScope)
  if (selected.some(finding => !finding.archivedAt)) throw new Error('Only archived findings can be permanently deleted.')
  const ids = new Set(selected.map(finding => finding.id))
  await persist({ ...state, findings: state.findings.filter(finding => !ids.has(finding.id)) })
  await removeCaptures(selected)
  return state
}

async function exportBatch(rawIds: unknown, rawScope: unknown, copyForAgent = false): Promise<AppState> {
  const scope = findingScope(rawScope)
  const label = findingScopeLabel(state, scope)
  const selected = findingsToSend(inScope(state, scope), batchIdsSchema.parse(rawIds))
  if (!selected.length) throw new Error('There are no unsent active findings.')
  const selectedIds = new Set(selected.map(finding => finding.id))
  const exportedAt = new Date().toISOString()
  const next = recordFindingChanges(state, selectedIds, { action: 'send' }, { kind: 'reviewer' }, exportedAt)
  const byId = new Map(next.findings.map(finding => [finding.id, finding]))
  const folder = join(app.getPath('userData'), 'exports', exportedAt.replace(/[:.]/g, '-'))
  await mkdir(folder, { recursive: true, mode: 0o700 })
  const findings: Finding[] = []
  for (const [index, original] of selected.entries()) {
    const finding = byId.get(original.id)!
    if (finding.kind === 'general') {
      findings.push(finding)
      continue
    }
    let screenshot = finding.screenshot
    if (!screenshot.startsWith('skipped:')) {
      screenshot = screenshotName(finding, index)
      await copyFile(join(captureDir, finding.screenshot), join(folder, screenshot))
    }
    findings.push(redactSensitiveFinding({ ...finding, screenshot }))
  }
  const prepared = prepareExport(findings, state.workspaces, state.tagRegistry)
  const workspaceIds = new Set(selected.map(finding => finding.workspaceId))
  const workspaceInfo = state.workspaces.flatMap(({ id, name, info, tags }) => {
    const names = tagNames(state.tagRegistry, tags)
    return workspaceIds.has(id) && (info || names.length) ? [{ id, name, info: info ?? '', ...(names.length ? { tags: names } : {}) }] : []
  })
  const scopeName = scope.kind === 'workspace' ? `Workspace: ${label}` : scope.kind === 'folder' ? `Folder: ${label}` : label
  const source = { schemaVersion: 2, exportedAt, scope: scopeName, workspaceInfo, ...prepared }
  await writeFile(join(folder, 'findings.json'), JSON.stringify(source, null, 2), { mode: 0o600 })
  await writeFile(join(folder, 'findings.md'), renderMarkdown(source.findings, source.exportedAt, undefined, source.panes, source.scope, workspaceInfo), { mode: 0o600 })
  if (copyForAgent) clipboard.writeText(renderMarkdown(source.findings, source.exportedAt, folder, source.panes, source.scope, workspaceInfo))
  return persist({ ...next, lastExport: folder })
}

async function createWindow(): Promise<void> {
  workspaceMode = recordingChord = false
  window = new BrowserWindow({
    width: 1540, height: 1000, minWidth: 900, minHeight: 620, title: productName,
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset' as const } : {}),
    ...(process.platform === 'linux' || (process.platform === 'win32' && !app.isPackaged) ? { icon: windowIcon } : {}),
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true, nodeIntegration: false, sandbox: true, webviewTag: true
    }
  })
  if (process.platform === 'darwin') window.setWindowButtonVisibility(!state.chrome.zen)
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  bindShortcuts(window.webContents)
  window.webContents.on('did-start-navigation', event => {
    if (event.isMainFrame && !event.isSameDocument) cancelAuth()
  })
  window.webContents.on('render-process-gone', () => cancelAuth())
  window.webContents.on('will-navigate', event => event.preventDefault())
  window.webContents.on('will-attach-webview', (event, preferences, params) => {
    const allowed = state.workspaces.some(item => state.liveWorkspaceIds.includes(item.id) &&
      item.sessions.some(session => `persist:${session.id}` === params.partition && item.panes.some(pane => pane.session === session.id)))
    try { pageUrl(params.src) } catch { event.preventDefault(); return }
    if (!allowed) { event.preventDefault(); return }
    preferences.preload = guestPreload
    preferences.nodeIntegration = false
    preferences.contextIsolation = true
    preferences.sandbox = true
    preferences.webSecurity = true
    preferences.webviewTag = false
  })
  window.webContents.on('did-attach-webview', (_, guest) => {
    const allowed = state.workspaces.some(item => state.liveWorkspaceIds.includes(item.id) &&
      item.sessions.some(itemSession => item.panes.some(pane => pane.session === itemSession.id) &&
        guest.session === session.fromPartition(`persist:${itemSession.id}`)))
    if (!allowed || attachments.size >= LIVE_PANE_LIMIT) { guest.close(); return }
    const attachment = Promise.withResolvers<string>()
    attachments.set(guest.id, attachment)
    void attachment.promise.catch(() => undefined)
    guest.once('destroyed', () => {
      guests.delete(guest.id)
      observedSafeUrls.delete(guest.id)
      attachments.delete(guest.id)
      attachment.reject(new Error('Source pane was closed.'))
    })
    bindShortcuts(guest, true)
    bindHttpAuth(guest)
    guest.setWindowOpenHandler(({ url }) => { openGuestLink(guest, url, 'pane'); return { action: 'deny' } })
    const observe = (url: string): void => {
      const safe = safeResumeUrl(url, state.sensitivePaths)
      if (safe) observedSafeUrls.set(guest.id, safe)
    }
    guest.on('did-navigate', (_, url) => observe(url))
    guest.on('did-navigate-in-page', (_, url, mainFrame) => { if (mainFrame) observe(url) })
    guest.on('context-menu', (_, params) => {
      const paneId = guests.get(guest.id)
      if (!paneId || !params.linkURL || !state.panes.some(pane => pane.id === paneId)) return
      try { pageUrl(params.linkURL) } catch { return }
      Menu.buildFromTemplate([
        { label: 'Open in new pane', click: () => openGuestLink(guest, params.linkURL, 'pane') },
        { label: 'Open in session', submenu: [
          ...activeWorkspace().sessions.map(item => ({
            label: item.name, click: () => openGuestLink(guest, params.linkURL, 'pane', { sessionId: item.id })
          })),
          { type: 'separator' },
          { label: 'New session…', click: () => {
            if (guests.get(guest.id) === paneId && state.panes.some(pane => pane.id === paneId))
              notify({ kind: 'newLinkSession', paneId, url: params.linkURL })
          } }
        ] },
        { label: 'Open here', click: () => openGuestLink(guest, params.linkURL, 'here') },
        { label: 'Open in system browser', click: () => openGuestLink(guest, params.linkURL, 'external') }
      ]).popup({ window })
    })
    guest.session.setPermissionRequestHandler((_, __, callback) => callback(false))
    guest.session.setPermissionCheckHandler(() => false)
    if (agents && !agentFilteredSessions.has(guest.session)) {
      const port = new URL(agents.config().endpoint).port
      guest.session.webRequest.onBeforeRequest({ urls: [`http://127.0.0.1:${port}/*`, `http://localhost:${port}/*`] },
        (_details, callback) => callback({ cancel: true }))
      agentFilteredSessions.add(guest.session)
    }
    guest.on('will-navigate', (event, url) => {
      try { pageUrl(url) } catch { event.preventDefault() }
    })
    guest.on('will-redirect', (event, url) => {
      try { pageUrl(url) } catch { event.preventDefault() }
    })
  })
  if (process.env.ELECTRON_RENDERER_URL) await window.loadURL(process.env.ELECTRON_RENDERER_URL)
  else await window.loadFile(join(import.meta.dirname, '../renderer/index.html'))
}

async function start(): Promise<void> {
  await app.whenReady()
  const root = app.getPath('userData')
  await mkdir(root, { recursive: true, mode: 0o700 })
  store = join(root, 'state.json')
  captureDir = join(root, 'captures')
  await mkdir(captureDir, { recursive: true, mode: 0o700 })
  try {
    const stored: unknown = JSON.parse(await readFile(store, 'utf8'))
    const loaded = stateSchema.parse(stored)
    if (JSON.stringify(storedState(loaded)) !== JSON.stringify(stored)) await persist(loaded)
    else state = loaded
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('Could not read app state; the original file has been kept.')
    state = initialState()
  }
  try {
    agents = await AgentServer.start(root, {
      state: () => state, serial,
      commit: async next => {
        const saved = await persist(next).catch(() => { throw new Error('Could not save agent activity.') })
        notify({ kind: 'state', state: saved })
        return saved
      },
      publish: status => notify({ kind: 'agents', status }),
      screenshot: async finding => {
        if (finding.screenshot !== `${finding.id}.png`) return undefined
        try {
          const file = await open(join(captureDir, finding.screenshot), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
          try {
            const stat = await file.stat()
            if (!stat.isFile() || stat.size > 16 * 1024 * 1024) return undefined
            return (await file.readFile()).toString('base64')
          } finally { await file.close() }
        } catch (error) {
          if (['ENOENT', 'ELOOP'].includes((error as NodeJS.ErrnoException).code ?? '')) return undefined
          throw new Error('The capture image could not be read.')
        }
      }
    })
  } catch {
    // A busy or invalid optional endpoint must not prevent local review.
    agents = undefined
  }
  app.on('before-quit', () => {
    quitting = true
    cancelAuth()
    agents?.close()
  })
  ipcMain.on('review:answer-http-auth', (event, id: unknown, username: unknown, password: unknown) => {
    if (!window || window.isDestroyed() || event.sender !== window.webContents ||
      event.senderFrame !== window.webContents.mainFrame || typeof id !== 'string' || id !== activeAuth) return
    const request = authQueue.get(id)
    if (!request) return
    authQueue.delete(id)
    activeAuth = undefined
    // This path is deliberately synchronous and outside the state/agent queues.
    if (typeof username === 'string' && typeof password === 'string') request.reply(username, password)
    else request.reply()
    showNextAuth()
  })
  protocol.handle('review-capture', request => {
    const url = new URL(request.url)
    const filename = /^\/([a-f0-9-]{36}\.png)$/.exec(url.pathname)?.[1]
    if (!['GET', 'HEAD'].includes(request.method) || url.host !== 'capture' || url.search || !filename ||
      !state.findings.some(finding => finding.kind === 'element' && finding.screenshot === filename))
      return new Response('Not found', { status: 404 })
    return net.fetch(pathToFileURL(join(captureDir, filename)).href)
  })
  handle('review:load', async () => ({ state, guestPreload: pathToFileURL(guestPreload).href, userData: root }))
  registerWorkspaceFiles(handle, {
    host: () => window, state: () => state, save: persist, publish: state => notify({ kind: 'state', state }),
    captureDir, version
  })
  const requireAgentServer = (): AgentServer => {
    if (!agents) throw new Error('Local agent access is unavailable.')
    return agents
  }
  handle('review:agent-status', async () => agents?.status() ?? {
    endpoint: null, paused: false, askBeforeArchive: false, approvals: [], connections: [], prompts: [], losses: []
  })
  handle('review:agent-config', async id => requireAgentServer().config(id === undefined ? undefined : text(id, 80)))
  handle('review:agent-command', async value => requireAgentServer().command(agentCommandSchema.parse(value)))
  handle('review:agent-open-link', async value => { await shell.openExternal(agentLinkSchema.parse(value)) })
  handle('review:agent-review-finding', async (id, value, rawSequence) => {
    const action = reviewerFindingActionSchema.parse(value)
    const sequence = agentCursorSchema.optional().parse(rawSequence)
    const finding = state.findings.find(item => item.id === id)
    if (!finding) throw new Error('Finding no longer exists.')
    if (sequence !== undefined && finding.history?.at(-1)?.sequence !== sequence)
      throw new Error('Finding changed. Review its latest history and try again.')
    return persist(recordFindingChanges(state, new Set([finding.id]), { action }, { kind: 'reviewer' }, new Date().toISOString()))
  })
  const requireRevision = (revision: unknown): void => {
    if (revision === state.revision) return
    notify({ kind: 'state', state })
    throw new Error('Panes changed in another action. Try again.')
  }
  handle('review:change-workspace', async (value, revision) => {
    requireRevision(revision)
    const command = workspaceCommandSchema.parse(value)
    if (command.kind === 'saveLink') {
      const safe = safeResumeUrl(command.url, state.sensitivePaths)
      if (!safe) throw new Error('Choose a non-sensitive HTTP(S) page for the saved link.')
      command.url = safe
    }
    const next = applyWorkspaceCommand(state, command, { id: randomUUID, now: new Date().toISOString(), currentUrl: currentSafeUrl })
    if (next === state) return state
    const removed = command.kind === 'delete' && !command.keepNotes
      ? state.findings.filter(finding => finding.workspaceId === command.id) : []
    await persist(next)
    await closeInactiveGuests()
    await removeCaptures(removed)
    if (command.kind === 'removeSession' && command.clearData) {
      const browser = session.fromPartition(`persist:${command.id}`)
      const clears = await Promise.allSettled([browser.clearData(), browser.clearAuthCache()])
      if (clears.some(result => result.status === 'rejected')) {
        notify({ kind: 'state', state })
        throw new Error('Session removed, but Chromium could not clear all its browser data.')
      }
    }
    return state
  })
  handle('review:links', async value => {
    const next = applyLinkCommand(state, linkCommandSchema.parse(value), randomUUID)
    return next === state ? state : persist(next)
  })
  handle('review:thread', async value => {
    const command = reviewerThreadCommand.parse(value)
    const finding = state.findings.find(item => item.id === command.findingId)
    if (!finding) throw new Error('Finding no longer exists.')
    const at = new Date().toISOString()
    const reviewer = { kind: 'reviewer' } as const
    const { thread, action } = writeThread(finding.thread ?? [], command, reviewer, at, randomUUID)
    return persist(recordFindingChanges(state, new Set([finding.id]), { action, thread }, reviewer, at))
  })
  handle('review:finding-link', async (findingId, linkId, rawAction) => {
    const action = findingLinkActionSchema.parse(rawAction)
    const link = state.findings.find(item => item.id === findingId)?.links?.find(item => item.id === linkId)
    if (!link) throw new Error('That link no longer exists.')
    // Stored links were validated on save; check again before handing one to the OS.
    const url = linkUrl(link.url)
    if (action === 'open') await shell.openExternal(url)
    else clipboard.writeText(url)
  })
  handle('review:panes', async (value, revision, rawTiling, rawSessionName) => {
    requireRevision(revision)
    const existing = new Map(state.panes.map(pane => [pane.id, pane]))
    const owner = activeWorkspace()
    const sessionName = sessionNameSchema.optional().parse(rawSessionName)
    let created: Session | undefined
    const panes: Pane[] = panesSchema.parse(value).map(({ wakeUrl: _wakeUrl, ...pane }) => {
      const old = existing.get(pane.id)
      if (old && pane.session !== old.session) throw new Error('An existing pane cannot change its browser session.')
      if (old && pane.session !== null) {
        // Tags change only through review:tags; keep the stored ones whatever the renderer sent.
        const kept = { ...pane, session: pane.session, ...(old.tags ? { tags: old.tags } : {}) }
        return old.startUrl === pane.startUrl && old.wakeUrl ? { ...kept, wakeUrl: old.wakeUrl } : kept
      }
      if (state.workspaces.some(item => item.id !== state.activeWorkspaceId && item.panes.some(item => item.id === pane.id)) ||
        state.findings.some(finding => finding.paneId === pane.id))
        throw new Error('This pane ID is already in use.')
      if (pane.session === null) {
        if (!sessionName || created) throw new Error('Enter a name for the new session.')
        created = newSession(owner, sessionName)
        return { ...pane, session: created.id }
      }
      if (!owner.sessions.some(item => item.id === pane.session))
        throw new Error('Session no longer exists in this workspace.')
      return { ...pane, session: pane.session }
    })
    if (sessionName && !created) throw new Error('Choose a new pane for the new session.')
    const tiling = rawTiling === undefined ? retainTiles(state.tiling, panes.map(pane => pane.id)) : parseTiling(rawTiling, panes)
    await savePaneLayout(panes, tiling, created)
    await closeInactiveGuests()
    return state
  })
  handle('review:tags', async value => {
    const next = applyTagCommand(state, tagCommandSchema.parse(value), randomUUID)
    return next === state ? state : persist(next)
  })
  handle('review:chrome', async value => {
    const next = await persist({ ...state, chrome: chromeSchema.parse(value) })
    if (workspaceMode && !next.chrome.workspaceShortcuts) setWorkspaceMode(false)
    if (process.platform === 'darwin') window.setWindowButtonVisibility(!next.chrome.zen)
    return next
  })
  handle('review:tiling', async (value, revision) => {
    requireRevision(revision)
    return persist(replaceActiveLayout(state, state.panes, parseTiling(value, state.panes)))
  })
  handle('review:workspace-size', async (width, height) => {
    workspace = { ...workspace, width: workspaceSizeSchema.parse(width), height: workspaceSizeSchema.parse(height) }
  })
  handle('review:workspace-mode', async active => {
    if (typeof active !== 'boolean') throw new Error('Invalid workspace mode.')
    setWorkspaceMode(active)
  })
  handle('review:record-workspace-chord', async active => {
    if (typeof active !== 'boolean') throw new Error('Invalid chord recording state.')
    recordingChord = active
  })
  handle('review:associate', async (paneId, guestId) => { associateGuest(paneId, guestId) })
  handle('review:navigate-pane', async (paneId, guestId, url) => {
    const target = pageUrl(text(url, 8192))
    loadGuestPage(associateGuest(paneId, guestId), target)
  })
  handle('review:open-link', openLink)
  handle('review:sensitive', async value => {
    const sensitivePaths = pathsSchema.parse(value)
    const workspaces = state.workspaces.map(item => ({
      ...item,
      panes: item.panes.map(pane => {
        if (!pane.wakeUrl || safeResumeUrl(pane.wakeUrl, sensitivePaths)) return pane
        const { wakeUrl: _wakeUrl, ...settings } = pane
        return settings
      })
    }))
    const active = workspaces.find(item => item.id === state.activeWorkspaceId)!
    return persist({ ...state, workspaces, panes: active.panes, sensitivePaths })
  })
  handle('review:capture', capture)
  handle('review:edit', async (id, note, scope, conflict) => {
    const finding = inScope(state, findingScope(scope)).find(item => item.id === id)
    if (!finding) throw new Error('Finding not found.')
    return persist(saveReviewerNote(state, finding, text(note, 20000), noteConflictSchema.parse(conflict), new Date().toISOString()))
  })
  handle('review:general', async (note, paneId) => {
    const noteText = text(note, 20000)
    if (!noteText.trim()) throw new Error('Write a note before saving.')
    const pane = paneId === undefined ? undefined : state.panes.find(pane => pane.id === paneId)
    if (paneId !== undefined && !pane) throw new Error('Selected pane no longer exists.')
    const finding: Finding = {
      kind: 'general', id: randomUUID(), workspaceId: state.activeWorkspaceId, timestamp: new Date().toISOString(), note: noteText,
      ...(pane ? { paneId: pane.id, role: pane.label, paneSnapshot: snapshotPane(activeWorkspace(), pane) } : {})
    }
    return persist({ ...state, findings: [...state.findings, finding] })
  })
  handle('review:delete', async (id, scope) => {
    const finding = inScope(state, findingScope(scope)).find(item => item.id === id && findingStage(item) === 'unsent' && !item.archivedAt)
    if (!finding) throw new Error('Active unsent finding not found.')
    await persist({ ...state, findings: state.findings.filter(item => item !== finding) })
    await removeCaptures([finding])
    return state
  })
  handle('review:archive', async (ids, scope) => setArchived(selectedFindings(ids, scope), true))
  handle('review:archive-all-sent', async scope =>
    setArchived(inScope(state, findingScope(scope)).filter(finding => findingStage(finding) !== 'unsent' && !finding.archivedAt), true))
  handle('review:restore', async (ids, scope) => setArchived(selectedFindings(ids, scope), false))
  handle('review:delete-archived', deleteArchived)
  handle('review:export', async (ids, scope) => exportBatch(ids, scope))
  handle('review:copy-agent', async (ids, scope) => exportBatch(ids, scope, true))
  handle('review:copy-finding', async (id, rawScope) => {
    const scope = findingScope(rawScope)
    const finding = inScope(state, scope).find(finding => finding.id === id)
    if (!finding) throw new Error('Finding not found.')
    const prepared = prepareExport([finding], state.workspaces, state.tagRegistry)
    clipboard.writeText(renderMarkdown(prepared.findings, new Date().toISOString(), captureDir, prepared.panes, findingScopeLabel(state, scope)))
  })
  handle('review:copy', async () => { if (state.lastExport) clipboard.writeText(state.lastExport) })
  await createWindow()
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) void createWindow() })
  app.on('window-all-closed', () => app.quit())
}
void start().catch(error => {
  dialog.showErrorBox(`${productName} could not start`, error instanceof Error ? error.message : 'Startup failed.')
  app.quit()
})
