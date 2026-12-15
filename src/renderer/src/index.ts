import './style.css'
import { chromeShortcuts, type AppState, type Box, type ChromeState, type ElementFinding, type Finding, type FindingFilter, type FindingScope, type HttpAuthChallenge, type LinkCommand, type Pane, type ReviewAPI, type SavedLink, type Selection, type Session, type TagCommand, type TagCondition, type WorkspaceCommand } from '../../shared/model'
import { copyPane, findingsToSend, isSensitive, matchesFinding, matchesStage, pageUrl } from '../../shared/logic'
import { locateResultSchema } from '../../shared/element-schema'
import { sameLocatePage } from '../../shared/locate'
import { addTile, equalise, goToPane, maximise, neighbour, parkPane, preset, projectTiles, resizeTile, SPLIT_REFUSAL, splitPane, swapPanes, tileIds, type Direction, type Divider, type LayoutPreset, type Tiling } from '../../shared/tiling'
import { validWorkspaceChord, workspaceChords, workspaceKeyGroups } from '../../shared/workspace'
import { placeInlineNote } from './inline-note'
import { findingScopeLabel, folderPath, inScope, LIVE_PANE_LIMIT, livePaneCount } from '../../shared/library'
import { findingStage, recentResolution } from '../../shared/agent-findings'
import type { NoteConflictChoice } from '../../shared/agent-types'
import { createAgentUI } from './agents'
import { createLinkUI } from './links'
import { createLibrary } from './library'
import { createNavigator } from './navigator'
import { createTagUI } from './tags'
import { conditionExists, matchesTags, sortByNamespace } from '../../shared/tags'
import { linkDisplay } from '../../shared/links'
import { needsMyAnswer } from '../../shared/threads'
import { createThreadCards, rememberThreadFocus, waitingBadge } from './threads'

declare global { interface Window { review: ReviewAPI } }
const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T
const api = window.review
let state: AppState
let guestPreload: string
let editingPane: string | null = null
interface NoteEditor { id: string; afterSequence: number; shownResolution?: number; saving?: boolean }
let editingNote: (NoteEditor & { scope: FindingScope }) | null = null
let inlineNote: (NoteEditor & { paneId: string; bbox: Box }) | null = null
let zenFindingsOpen = false
let actions = Promise.resolve()
let sending = false
const selected = new Set<string>()
let scope: FindingScope
let scopedFindings: Finding[] = []
const knownPanes = new Map<string, { pane: Pane; session: Session }>()
// View state: rail tag filter (AND) and namespace sort reset on restart.
let tagFilter: TagCondition[] = []
interface PaneView {
  element: HTMLElement
  page: HTMLElement
  webview: Electron.WebviewTag
  label: HTMLElement
  context: HTMLElement
  menuContext: HTMLElement
  menuTags: HTMLElement
  tags: HTMLElement
  menu: HTMLElement
  menuToggle: HTMLButtonElement
  url: HTMLInputElement
  width: HTMLSelectElement
  pick: HTMLButtonElement
  back: HTMLButtonElement
  forward: HTMLButtonElement
  reload: HTMLButtonElement
  letterPick: HTMLButtonElement
  ready: boolean
  lastBox: Box
}
const views = new Map<string, PaneView>()
interface LocateAttempt {
  id: string
  finding: ElementFinding
  phase: 'restoring' | 'page' | 'prompt' | 'opening' | 'matching' | 'result'
  message: string
  navigationStarted?: boolean
}
let locating: LocateAttempt | undefined
let splitRequest: { id: string; direction: Direction } | undefined
let workspaceMode = false
let modeOrigin: string | null = null
let previousPane: string | null = null
const paneLetters = 'asdfghjklqwertui'
let letterPickPane: string | null = null
let urlPane: string | null = null
type ChoiceOption = [label: string, action: () => void, key?: string]
let splitErrorTimer: ReturnType<typeof setTimeout>
const workspace = $('workspace')
const directions = [['left', 'Left'], ['below', 'Down'], ['above', 'Up'], ['right', 'Right']] as const
const mac = /Mac/i.test(navigator.platform)
document.body.classList.toggle('mac', mac)
const formatChord = (chord: string) => `${mac ? 'Cmd' : 'Ctrl'}+${chord}`
const activeWorkspace = () => state.workspaces.find(item => item.id === state.activeWorkspaceId)!
const paneSession = $<HTMLSelectElement>('pane-session')
const paneSessionName = $<HTMLInputElement>('pane-session-name')
const linkSessionDialog = $<HTMLDialogElement>('new-link-session')
const linkSessionName = $<HTMLInputElement>('new-link-session-name')
let pendingLinkSession: { paneId: string; url: string | null } | undefined
paneSession.addEventListener('change', () => { $('pane-session-name-field').hidden = !!paneSession.value })
function closeMenus(): void {
  for (const menu of document.querySelectorAll<HTMLElement>('.popup-menu:popover-open')) menu.hidePopover()
}
function positionMenu(menu: HTMLElement, anchor: HTMLElement): void {
  const rect = anchor.getBoundingClientRect()
  const above = rect.top > innerHeight / 2
  menu.style.top = `${above ? rect.top - 4 : rect.bottom + 4}px`
  menu.style.transform = above ? 'translateY(-100%)' : ''
  menu.style.maxHeight = `${above ? rect.top - 10 : innerHeight - rect.bottom - 10}px`
  menu.style.left = `${Math.max(6, Math.min(rect.right - 240, window.innerWidth - 246))}px`
}
function status(message: string, error = false): void {
  $('status').textContent = message
  $('status').title = message
  $('status').classList.toggle('error', error)
  $('zen-status').textContent = error ? message : ''
  $('zen-status').title = error ? message : ''
  $('zen-status').hidden = !error
}
async function run(action: () => Promise<void>): Promise<void> {
  try { await action() } catch (error) { status(error instanceof Error ? error.message : 'Operation failed.', true) }
}
// Read the current state when an action starts, not when it was queued.
function act(action: () => Promise<void>): void {
  actions = actions.then(() => run(action))
}

const httpAuth = $<HTMLDialogElement>('http-auth')
const authUser = $<HTMLInputElement>('http-auth-username')
const authPassword = $<HTMLInputElement>('http-auth-password')
let authId: string | undefined

function finishHttpAuth(submit = false, respond = true): void {
  const id = authId
  authId = undefined
  const username = submit ? authUser.value : undefined
  const password = submit ? authPassword.value : undefined
  authUser.value = authPassword.value = ''
  if (id && respond) api.answerHttpAuth(id, username, password)
  httpAuth.close()
}

function showHttpAuth(challenge: HttpAuthChallenge): void {
  // A pane can be challenged before its first document reaches dom-ready.
  const paneId = [...views].find(([, view]) => {
    try { return view.webview.getWebContentsId() === challenge.guestId } catch { return false }
  })?.[0]
  const known = paneId && knownPanes.get(paneId)
  if (!known) { api.answerHttpAuth(challenge.id); return }
  const { pane, session } = known
  authId = challenge.id
  closeMenus()
  if (letterPickPane) endLetterPick()
  httpAuth.style.setProperty('--role-colour', session.colour)
  $('http-auth-pane').textContent = pane.label
  $('http-auth-source').textContent = challenge.isProxy ? 'Proxy' : 'Server'
  const host = challenge.host.includes(':') && !challenge.host.startsWith('[') ? `[${challenge.host}]` : challenge.host
  $('http-auth-host').textContent = `${host}:${challenge.port}`
  $('http-auth-scheme').textContent = challenge.scheme
  $('http-auth-realm').textContent = challenge.realm
  $('http-auth-retry').hidden = !challenge.retry
  const warning = $('http-auth-warning')
  warning.hidden = !challenge.insecure && !challenge.isProxy
  warning.textContent = challenge.insecure ? 'This connection uses plain HTTP. Your credentials will be sent unencrypted.'
    : 'The page’s HTTPS connection does not guarantee encryption to the proxy.'
  httpAuth.showModal()
  void api.associateGuest(pane.id, challenge.guestId).catch(() => {
    if (authId === challenge.id) finishHttpAuth()
  })
}

$('http-auth-form').addEventListener('submit', event => {
  event.preventDefault()
  finishHttpAuth(true)
})
$('http-auth-cancel').addEventListener('click', () => finishHttpAuth())
httpAuth.addEventListener('cancel', event => { event.preventDefault(); finishHttpAuth() })
httpAuth.addEventListener('close', () => { if (!httpAuth.open && authId) finishHttpAuth() })
window.addEventListener('beforeunload', () => finishHttpAuth(false, false))
function button(label: string, action: () => void, title?: string): HTMLButtonElement {
  const element = document.createElement('button')
  element.type = 'button'
  element.textContent = label
  if (title) element.setAttribute('aria-label', title)
  element.addEventListener('click', action)
  return element
}
const agents = createAgentUI({
  api, act, status, button, closeMenus, scopeLabel, openFinding: openActivityFinding,
  applyReviewState(next, action) {
    if (action === 'restore') selected.clear()
    applyState(next)
  },
  state: () => state, scope: () => scope, scopes: scopeOptions
})
const livePanes = (): number => livePaneCount(state.workspaces, state.liveWorkspaceIds)
function openSwitcher(): void {
  if (!state) return
  library.openSwitcher()
}
function changeLibrary(command: WorkspaceCommand): Promise<AppState> {
  const operation = actions.then(async () => {
    const before = state
    let next: AppState
    try {
      next = await api.changeWorkspace(command, before.revision)
    } catch (error) {
      if (command.kind === 'delete') applyState((await api.load()).state)
      throw error
    }
    applyState(next)
    if (before.activeWorkspaceId !== next.activeWorkspaceId) {
      const previous = before.workspaces.find(item => item.id === before.activeWorkspaceId)!
      const detail = next.liveWorkspaceIds.includes(previous.id) && previous.panes.length
        ? ` ${previous.name} is still running offscreen.`
        : next.workspaces.some(item => item.id === previous.id) && previous.panes.length
          ? ` ${previous.name} is asleep.` : ''
      const waking = !before.liveWorkspaceIds.includes(next.activeWorkspaceId) && next.panes.length ? 'Waking' : 'Opened'
      status(`${waking} ${next.workspaces.find(item => item.id === next.activeWorkspaceId)!.name}.${detail}`)
    }
    return next
  })
  actions = operation.then(() => undefined, () => undefined)
  return operation
}
function changeTags(command: TagCommand): Promise<AppState> {
  const operation = actions.then(async () => {
    const next = await api.changeTags(command)
    applyState(next)
    return next
  })
  actions = operation.then(() => undefined, () => undefined)
  return operation
}
const tagUI = createTagUI({ getState: () => state, change: changeTags })
function changeLinks(command: LinkCommand): Promise<AppState> {
  const operation = actions.then(async () => {
    const next = await api.changeLinks(command)
    applyState(next)
    return next
  })
  actions = operation.then(() => undefined, () => undefined)
  return operation
}
// Link sessions follow the finding's pane, which must be open in the current workspace.
function linkPaneUnavailable(finding: Finding): string | undefined {
  if (!finding.paneId) return 'This note has no pane, so there is no session to use.'
  if (finding.workspaceId === state.activeWorkspaceId && state.panes.some(pane => pane.id === finding.paneId)) return undefined
  return knownPanes.has(finding.paneId) ? 'Open this finding’s workspace to use its pane’s session.' : 'The finding’s pane was removed.'
}
const linkUI = createLinkUI({
  api, act, status, button, closeMenus, positionMenu, change: changeLinks, label: findingLabel,
  paneUnavailable: linkPaneUnavailable,
  openInPane(finding, link) {
    const pane = !linkPaneUnavailable(finding) && state.panes.find(item => item.id === finding.paneId)
    if (pane) openNewPage(linkDisplay(link).slice(0, 120), link.url, pane.session, pane.id)
  },
  agentChip: agents.agentLinkChip
})
async function navigatePane(id: string, url: string): Promise<void> {
  const view = views.get(id)
  if (!view || !state.panes.some(pane => pane.id === id)) throw new Error('This pane is no longer available.')
  await api.navigatePane(id, view.webview.getWebContentsId(), url)
}

function locateCard(finding: ElementFinding): HTMLElement | null {
  // Finding IDs are validated UUIDs.
  return $('queue').querySelector(`[data-finding-id="${finding.id}"]`)
}

function locateUnavailable(finding: ElementFinding): string | undefined {
  if (!knownPanes.has(finding.paneId)) return 'The finding’s pane was removed.'
  if (finding.workspaceId !== state.activeWorkspaceId) return 'Open this finding’s workspace to locate its element.'
}

function renderLocate(card: HTMLElement, attempt?: LocateAttempt): void {
  card.querySelector('.locate-message')!.textContent = attempt?.message ?? ''
  card.querySelector<HTMLElement>('.locate-prompt')!.hidden = attempt?.phase !== 'prompt'
}

function locateStatus(attempt: LocateAttempt, phase: LocateAttempt['phase'], message: string): void {
  if (locating !== attempt) return
  attempt.phase = phase
  attempt.message = `${findingLabel(attempt.finding)}: ${message}`
  const card = locateCard(attempt.finding)
  if (card) renderLocate(card, attempt)
}

function clearLocatedElement(): void {
  if (locating?.phase !== 'matching' && locating?.phase !== 'result') return
  const view = views.get(locating.finding.paneId)
  if (view?.ready) void view.webview.send('picker:clear-location').catch(() => {}) // The document may be leaving.
}

function cancelLocate(focusButton = false): void {
  if (!locating) return
  clearLocatedElement()
  const card = locateCard(locating.finding)
  locating = undefined
  if (!card) return
  renderLocate(card)
  if (focusButton) card.querySelector<HTMLButtonElement>('.locate-button')?.focus()
}

function locateWhenReady(attempt: LocateAttempt, view: PaneView): void {
  if (locating !== attempt || !['page', 'opening'].includes(attempt.phase) ||
      (attempt.phase === 'opening' && !attempt.navigationStarted) || !view.ready || view.webview.isLoadingMainFrame()) return
  const { url, selector, tag, text, attrs, bbox, viewport } = attempt.finding
  if (!sameLocatePage(view.webview.getURL(), url)) {
    if (attempt.phase === 'opening') locateStatus(attempt, 'result', 'The finding URL did not open.')
    else locateStatus(attempt, 'prompt', 'This pane is on a different page.')
    return
  }
  const sensitivePaths = state.sensitivePaths
  locateStatus(attempt, 'matching', 'Locating…')
  void view.webview.send('picker:locate', {
    id: attempt.id, url, sensitivePaths,
    element: { selector, tag, text: isSensitive(url, sensitivePaths) ? undefined : text, attrs, bbox, viewport }
  }).catch(() => locateStatus(attempt, 'result', 'Could not locate the element. Try again after the page loads.'))
}

function startLocate(finding: ElementFinding): void {
  if (locateUnavailable(finding)) return
  const view = views.get(finding.paneId)
  if (!view) return
  cancelLocate()
  const attempt: LocateAttempt = { id: crypto.randomUUID(), finding, phase: 'page', message: '' }
  locating = attempt
  const locate = (): void => {
    if (locating !== attempt) return
    locateStatus(attempt, 'page', 'Waiting for the page…')
    locateWhenReady(attempt, view)
  }
  if (view.element.inert) {
    locateStatus(attempt, 'restoring', 'Restoring pane…')
    goTo(finding.paneId, false, locate)
  } else locate()
}

function openLocateUrl(finding: ElementFinding): void {
  const attempt = locating
  const view = views.get(finding.paneId)
  if (!view || attempt?.finding.id !== finding.id || attempt.phase !== 'prompt' || locateUnavailable(finding)) return
  locateCard(finding)?.querySelector<HTMLButtonElement>('.locate-button')?.focus({ preventScroll: true })
  if (view.ready && sameLocatePage(view.webview.getURL(), finding.url)) {
    locateStatus(attempt, 'page', 'Waiting for the page…')
    locateWhenReady(attempt, view)
    return
  }
  locateStatus(attempt, 'opening', 'Opening finding URL…')
  void navigatePane(finding.paneId, finding.url)
    .catch(() => locateStatus(attempt, 'result', 'Could not open the finding URL.'))
}

function openSavedLink(link: SavedLink, paneId = state.tiling.current ?? undefined): void {
  if (link.session) {
    openNewPage(link.label, link.url, link.session)
    return
  }
  if (!paneId) return
  goTo(paneId)
  act(() => navigatePane(paneId, pageUrl(link.url)))
}
function openNewPage(label: string, url: string, sessionId?: string, near?: string): void {
  if (livePanes() >= LIVE_PANE_LIMIT) { library.showBudget(); return }
  act(async () => {
    const id = crypto.randomUUID()
    applyState(await api.savePanes([
      ...state.panes, { id, session: sessionId ?? null, label, startUrl: url, context: '', width: 'fill' }
    ], state.revision, addTile(state.tiling, workspaceBounds(), id, near), sessionId ? undefined : label))
  })
}
const library = createLibrary({
  getState: () => state,
  change: changeLibrary,
  status,
  beforeOpen: closeMenus,
  showFindings: scope => setFindingScope(scope, true),
  currentUrl: () => {
    const view = state.tiling.current ? views.get(state.tiling.current) : undefined
    try { return view?.webview.getURL() } catch { return undefined }
  },
  openLink: openSavedLink,
  openInfoLink: url => openNewPage(new URL(url).hostname.slice(0, 120), url),
  openNavigator: () => navigatorUI.open(),
  tags: tagUI
})
const railThreads = createThreadCards(api.writeThread, applyState)
const navigatorThreads = createThreadCards(api.writeThread, applyState)
const navigatorUI = createNavigator({
  getState: () => state,
  tags: tagUI,
  beforeOpen: closeMenus,
  findingLabel,
  paneSession: id => knownPanes.get(id)?.session,
  currentUrl: id => {
    try { return views.get(id)?.webview.getURL() } catch { return undefined }
  },
  decorateStatus: agents.decorateStatus,
  findingLinks: linkUI.row,
  findingThread: navigatorThreads.render,
  resetThreads: navigatorThreads.reset,
  findingControls,
  decorateCard: agents.decorateCard,
  rememberHistory: agents.rememberHistory,
  showScreenshot,
  // Locate reports on the rail card, so reveal it first when the rail hides it.
  locate: finding => {
    if (!locateCard(finding)?.checkVisibility()) openActivityFinding(finding)
    startLocate(finding)
  },
  goToPane: (workspaceId, paneId) => {
    if (workspaceId === state.activeWorkspaceId) goTo(paneId)
    else library.openWorkspace(workspaceId, () => goTo(paneId))
  },
  openWorkspace: id => library.openWorkspace(id),
  showInfo: id => library.showInfo(id),
  showFindings: next => setFindingScope(next, true)
})
$('open-navigator').addEventListener('click', () => navigatorUI.open())
function openAddPane(): void {
  if (livePanes() >= LIVE_PANE_LIMIT) { library.showBudget(); return }
  openPane()
}
function applyState(next: AppState): void {
  if (state && next.revision < state.revision) return
  if (locating && (next.activeWorkspaceId !== locating.finding.workspaceId ||
      !next.panes.some(pane => pane.id === locating?.finding.paneId) ||
      !next.findings.some(finding => finding.id === locating?.finding.id))) cancelLocate()
  const switched = !state || state.activeWorkspaceId !== next.activeWorkspaceId
  if (switched) {
    for (const pane of state?.panes ?? []) {
      const view = views.get(pane.id)
      if (view?.pick.getAttribute('aria-pressed') === 'true') view.pick.click()
    }
    previousPane = null
    modeOrigin = next.tiling.current
    scope = { kind: 'workspace', id: next.activeWorkspaceId }
    resetScopeSelection()
  } else if (state.tiling.current !== next.tiling.current && state.tiling.current) previousPane = state.tiling.current
  state = next
  knownPanes.clear()
  for (const workspace of state.workspaces) {
    for (const pane of workspace.panes) {
      const session = workspace.sessions.find(item => item.id === pane.session)!
      knownPanes.set(pane.id, { pane, session })
      views.get(pane.id)?.element.style.setProperty('--role-colour', session.colour)
    }
  }
  updateScopedFindings()
  if (letterPickPane && (!state.chrome.pickByLetter || letterPickPane !== state.tiling.current)) endLetterPick()
  for (const id of selected) if (!scopedFindings.some(finding => finding.id === id)) selected.delete(id)
  if (inlineNote && !state.findings.some(finding => finding.id === inlineNote?.id)) closeInlineNote()
  renderChrome()
  renderPanes()
  renderPaneFilter()
  renderTagControls()
  renderQueue()
  if (inlineNote) refreshNote('inline-note', inlineNote)
  if (editingNote) refreshNote('note', editingNote)
  agents.refresh()
  positionInlineNote()
  library.refresh()
  navigatorUI.refresh()
  tagUI.refresh()
}
function updatePane(id: string, patch: Partial<Pane>): void {
  act(async () => {
    if (!state.panes.some(pane => pane.id === id)) throw new Error('This pane has been removed.')
    applyState(await api.savePanes(state.panes.map(pane => pane.id === id ? { ...pane, ...patch } : pane), state.revision))
  })
}
function openPane(pane?: Pane, split?: typeof splitRequest): void {
  splitRequest = split
  editingPane = pane?.id || null
  closeMenus()
  $('pane-heading').textContent = pane ? 'Edit pane' : 'Add pane'
  $<HTMLInputElement>('pane-label').value = pane?.label || ''
  $<HTMLInputElement>('pane-url').value = pane?.startUrl || ''
  $<HTMLTextAreaElement>('pane-context').value = pane?.context || ''
  const sessions = activeWorkspace().sessions
  paneSession.replaceChildren()
  for (const session of sessions) {
    if (!pane || pane.session === session.id) paneSession.add(new Option(session.name, session.id))
  }
  if (!pane) paneSession.add(new Option('New session', ''))
  paneSession.value = pane?.session ?? ''
  paneSession.disabled = !!pane
  paneSessionName.value = ''
  $('pane-session-name-field').hidden = !!pane
  $('pane-session-hint').textContent = pane ? 'A live pane cannot change sessions. Use “Open copy in session” from its menu.' : 'Panes in one session share sign-ins and site data.'
  $('pane-error').hidden = true
  $<HTMLDialogElement>('pane-dialog').showModal()
  $<HTMLInputElement>('pane-label').focus()
}
function findingLabel(finding: Finding): string {
  return (finding.paneId ? knownPanes.get(finding.paneId)?.pane.label : undefined) ?? finding.paneSnapshot?.label ?? finding.role ?? 'General'
}
function openNote(finding: Finding, noteScope = scope): void {
  editingNote = { id: finding.id, scope: noteScope, afterSequence: state.activityCursor ?? 0 }
  $('note-context').textContent = finding.kind === 'general'
    ? `${findingLabel(finding)} · General note`
    : `${findingLabel(finding)} · ${finding.tag} · ${finding.screenshot.startsWith('skipped:') ? finding.screenshot : 'Screenshot captured'}`
  $('note-hint').textContent = finding.kind === 'general'
    ? 'No URL, selector or screenshot. Closing keeps the finding in the queue.'
    : 'Element context and screenshot are already saved. Closing keeps the finding in the queue.'
  $<HTMLTextAreaElement>('note-text').value = finding.note
  $('note-error').textContent = ''
  refreshNote('note', editingNote)
  $<HTMLDialogElement>('note-dialog').showModal()
  $<HTMLTextAreaElement>('note-text').focus()
}
function refreshNote(prefix: 'note' | 'inline-note', editor: NoteEditor): void {
  const finding = state.findings.find(item => item.id === editor.id)
  const event = finding && recentResolution(finding, editor.afterSequence)
  const notice = $(`${prefix}-conflict`)
  if (editor.shownResolution !== event?.sequence || notice.hidden === !!event) {
    editor.shownResolution = event?.sequence
    notice.hidden = !event
    notice.replaceChildren()
    if (event && event.actor.kind === 'agent') {
      const who = document.createElement('strong')
      who.className = 'agent-tag'
      who.textContent = `◆ ${event.actor.agent.name}`
      const when = document.createElement('time')
      when.dateTime = event.at
      when.textContent = new Date(event.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      notice.append(who, ' marked this Resolved at ', when, ' while you were editing. Agents cannot change your note.')
      if (event.reply || event.link) {
        const reply = document.createElement('div')
        reply.className = 'agent-conflict-reply'
        reply.append('Agent reply: ')
        agents.replyContent(reply, event.reply, event.link)
        notice.append(reply)
      }
    }
  }
  for (const control of $(`${prefix}-form`).querySelectorAll<HTMLButtonElement>('button[type=submit]')) {
    control.hidden = control.value === 'save' ? !!event : !event
    control.disabled = !!editor.saving
  }
}
function saveNote(event: SubmitEvent, prefix: 'note' | 'inline-note'): void {
  event.preventDefault()
  const editor = prefix === 'note' ? editingNote : inlineNote
  if (!editor || editor.saving) return
  const resolution = editor.shownResolution
  const action = (event.submitter as HTMLButtonElement | null)?.value
  if (resolution !== undefined && action !== 'keep' && action !== 'reopen') return
  const choice: NoteConflictChoice = { sequence: resolution ?? editor.afterSequence, action: action === 'reopen' ? 'reopen' : 'keep' }
  const field = $<HTMLTextAreaElement>(`${prefix}-text`)
  const note = field.value
  const isCurrent = () => editor === (prefix === 'note' ? editingNote : inlineNote)
  editor.saving = true
  $(`${prefix}-error`).textContent = ''
  refreshNote(prefix, editor)
  act(async () => {
    try {
      applyState(await api.editFinding(editor.id, note, 'scope' in editor ? editor.scope : undefined, choice))
      if (isCurrent() && field.value === note) {
        if (prefix === 'note') {
          $<HTMLDialogElement>('note-dialog').close()
        } else closeInlineNote()
      }
      status(choice.action === 'reopen' ? 'Note saved and finding reopened.' : 'Note saved.')
    } catch (error) {
      if (isCurrent()) {
        $(`${prefix}-error`).textContent = error instanceof Error ? error.message : 'Could not save the note.'
        refreshNote(prefix, editor)
      }
      throw error
    } finally {
      editor.saving = false
      if (isCurrent()) refreshNote(prefix, editor)
    }
  })
}
function closeInlineNote(): void {
  const view = inlineNote ? views.get(inlineNote.paneId) : undefined
  inlineNote = null
  if ($('inline-note').matches(':popover-open')) $('inline-note').hidePopover()
  if (view?.webview.isConnected) {
    void view.webview.send('picker:clear').catch(() => {}) // The guest may be navigating away.
    if (!view.element.inert) view.pick.focus({ preventScroll: true })
  }
}
function positionInlineNote(): void {
  if (!inlineNote) return
  const view = views.get(inlineNote.paneId)
  if (!view || view.element.inert) { closeInlineNote(); return }
  const { webview } = view
  const rect = webview.getBoundingClientRect()
  const x = rect.left + webview.clientLeft
  const y = rect.top + webview.clientTop
  const clip = view.page.getBoundingClientRect()
  const left = Math.max(clip.left, x)
  const top = Math.max(clip.top, y)
  const bounds = {
    x: left, y: top,
    width: Math.min(clip.left + view.page.clientWidth, x + webview.clientWidth) - left,
    height: Math.min(clip.top + view.page.clientHeight, y + webview.clientHeight) - top
  }
  if (bounds.width <= 12 || bounds.height <= 12) { closeInlineNote(); return }
  const overlay = $('inline-note')
  overlay.style.width = `${Math.min(320, bounds.width - 12)}px`
  overlay.style.maxHeight = `${bounds.height - 12}px`
  const { bbox } = inlineNote
  const anchor = { ...bbox, x: x + bbox.x, y: y + bbox.y }
  const position = placeInlineNote(anchor, bounds, { width: overlay.offsetWidth, height: overlay.offsetHeight })
  overlay.style.left = `${position.x}px`
  overlay.style.top = `${position.y}px`
}
function openInlineNote(finding: Finding): void {
  if (finding.kind !== 'element') return
  if (inlineNote) {
    $<HTMLTextAreaElement>('inline-note-text').focus()
    return
  }
  inlineNote = { id: finding.id, paneId: finding.paneId, bbox: finding.bbox, afterSequence: state.activityCursor ?? 0 }
  const overlay = $('inline-note')
  overlay.dataset.findingId = finding.id
  overlay.dataset.paneId = finding.paneId
  $('inline-note-heading').textContent = `${findingLabel(finding)} · ${finding.tag}`
  $('inline-note-error').textContent = ''
  $<HTMLTextAreaElement>('inline-note-text').value = finding.note
  refreshNote('inline-note', inlineNote)
  if (!overlay.matches(':popover-open')) overlay.showPopover()
  positionInlineNote()
  $<HTMLTextAreaElement>('inline-note-text').focus({ preventScroll: true })
}
const noteResize = new ResizeObserver(positionInlineNote)
noteResize.observe($('workspace'))
noteResize.observe($('inline-note'))
document.addEventListener('scroll', positionInlineNote, true)
window.addEventListener('resize', positionInlineNote)
function renderChrome(): void {
  const { zen, topBarHidden, toolbarsHidden, keyboardShortcuts } = state.chrome
  const current = state.workspaces.find(item => item.id === state.activeWorkspaceId)!
  $('workspace-location').textContent = current.folderId ? `${folderPath(state.folders, current.folderId)} / ` : ''
  $('workspace-name').textContent = current.name
  $('workspace-info-indicator').hidden = !current.info
  if (current.info) $('workspace-switcher-button').setAttribute('aria-description', 'Has workspace info')
  else $('workspace-switcher-button').removeAttribute('aria-description')
  $('workspace-switcher-button').title = `${$('workspace-location').textContent}${current.name}`
  if (document.body.classList.contains('zen') !== zen || topBarHidden || toolbarsHidden) closeMenus()
  if (!zen) zenFindingsOpen = false
  document.body.classList.toggle('zen', zen)
  document.body.classList.toggle('toolbars-hidden', toolbarsHidden)
  $('app-header').hidden = zen || topBarHidden
  $('restore-topbar').hidden = zen || !topBarHidden
  $('zen-findings').hidden = !zen
  renderFindingsChrome()
  $('toggle-keyboard-shortcuts').setAttribute('aria-pressed', String(keyboardShortcuts))
  $('keyboard-shortcut-state').textContent = keyboardShortcuts ? 'On' : 'Off'
  $('toggle-workspace-shortcuts').setAttribute('aria-pressed', String(state.chrome.workspaceShortcuts))
  $('workspace-shortcut-state').textContent = state.chrome.workspaceShortcuts ? 'On' : 'Off'
  $('change-workspace-chord').querySelector('kbd')!.textContent = formatChord(state.chrome.workspaceChord)
  $('toggle-letter-picker').setAttribute('aria-pressed', String(state.chrome.pickByLetter))
  $('letter-picker-state').textContent = state.chrome.pickByLetter ? 'On' : 'Off'
  renderWorkspaceMode()
  for (const [id, chord] of [
    ['toggle-toolbars', 'B'], ['toggle-findings', 'F'], ['toggle-topbar', 'T'],
    ['restore-topbar', 'T'], ['toggle-zen', 'Enter'], ['exit-zen', 'Enter']
  ]) {
    if (keyboardShortcuts) $(id).title = `Cmd/Ctrl+Shift+${chord}`
    else $(id).removeAttribute('title')
  }
  for (const [id, key, label] of [
    ['toggle-findings', 'sidebarHidden', 'findings'],
    ['toggle-topbar', 'topBarHidden', 'top bar'],
    ['toggle-toolbars', 'toolbarsHidden', 'pane toolbars']
  ] as const) {
    const action = `${state.chrome[key] ? 'Show' : 'Hide'} ${label}`
    if (id === 'toggle-topbar') $(id).textContent = action
    $(id).setAttribute('aria-label', action)
    $(id).setAttribute('aria-pressed', String(!state.chrome[key]))
  }
}
function renderFindingsChrome(): void {
  const { zen, sidebarHidden } = state.chrome
  $('findings-sidebar').hidden = zen ? !zenFindingsOpen : sidebarHidden
  $('findings-collapsed').hidden = zen || !sidebarHidden
  $('zen-open-findings').setAttribute('aria-expanded', String(zenFindingsOpen))
  $('collapse-findings').setAttribute('aria-label', zen ? 'Close findings' : 'Collapse findings')
  $('collapse-findings').title = zen ? 'Close findings' : 'Collapse findings'
}
function showZenFindings(open: boolean): void {
  zenFindingsOpen = open
  renderFindingsChrome()
  $(open ? 'filter-search' : 'zen-open-findings').focus()
}
function toggleChrome(key: Exclude<keyof ChromeState, 'workspaceChord'>): void {
  act(async () => { applyState(await api.saveChrome({ ...state.chrome, [key]: !state.chrome[key] })) })
}
function createPane(pane: Pane): PaneView {
  const element = document.createElement('article')
  element.className = 'pane'
  element.dataset.paneId = pane.id
  const toolbar = document.createElement('form')
  toolbar.className = 'pane-toolbar zen-pill'
  const dot = document.createElement('span')
  dot.className = 'role-dot'
  dot.setAttribute('aria-hidden', 'true')
  const label = document.createElement('h2')
  label.className = 'pane-label'
  const context = document.createElement('p')
  context.className = 'pane-context'
  const menu = document.createElement('div')
  menu.className = 'popup-menu pane-menu'
  menu.popover = 'auto'
  menu.id = `pane-menu-${pane.id}`
  const menuContext = document.createElement('p')
  menuContext.className = 'menu-context'
  const menuTags = document.createElement('div')
  menuTags.className = 'menu-tags'
  const tags = document.createElement('span')
  tags.className = 'pane-tags'
  const webview = document.createElement('webview') as Electron.WebviewTag
  let pageGeneration = 0
  const resetPicker = (): void => {
    pick.setAttribute('aria-pressed', 'false')
    pick.textContent = 'Pick'
    pick.setAttribute('aria-label', 'Pick element')
  }
  const pick = button('Pick', () => void run(async () => {
    if (letterPickPane) endLetterPick()
    if (inlineNote) { $<HTMLTextAreaElement>('inline-note-text').focus(); status('Save or dismiss the current note before picking again.'); return }
    const active = pick.getAttribute('aria-pressed') !== 'true'
    webview.send('picker:set', active, state.sensitivePaths)
    pick.setAttribute('aria-pressed', String(active))
    pick.textContent = active ? 'Cancel' : 'Pick'
    pick.setAttribute('aria-label', active ? 'Cancel picking' : 'Pick element')
    status(active ? `Picking in ${label.textContent} · click an element · Escape cancels. Page clicks are blocked while picking.` : 'Pick mode off.')
  }), 'Pick element')
  pick.className = 'pick'
  pick.setAttribute('aria-pressed', 'false')
  pick.disabled = true
  const width = document.createElement('select')
  width.setAttribute('aria-label', 'Viewport width')
  width.title = 'Viewport width'
  for (const [value, text] of [['fill', 'Fill'], ['390', '390'], ['768', '768'], ['1280', '1280'], ['custom', 'Custom…']]) {
    width.add(new Option(text, value))
    if (value === 'custom') width.options[width.options.length - 1].disabled = true
  }
  width.addEventListener('change', () => {
    if (width.value !== 'custom') updatePane(pane.id, { width: width.value === 'fill' ? 'fill' : Number(width.value) })
  })
  const url = document.createElement('input')
  url.className = 'page-url'
  url.type = 'url'
  url.required = true
  url.setAttribute('aria-label', 'Page URL')
  url.value = pane.wakeUrl ?? pane.startUrl
  const back = button('←', () => void run(async () => { if (webview.canGoBack()) webview.goBack() }), 'Back')
  const forward = button('→', () => void run(async () => { if (webview.canGoForward()) webview.goForward() }), 'Forward')
  const reload = button('↻', () => void run(async () => { webview.reload() }), 'Reload')
  back.className = reload.className = 'nav-icon'
  forward.className = 'nav-icon pane-forward'
  const menuBack = button('Back', () => {
    menu.hidePopover()
    void run(async () => { if (webview.canGoBack()) webview.goBack() })
  })
  const menuReload = button('Reload', () => {
    menu.hidePopover()
    void run(async () => { webview.reload() })
  })
  menuBack.className = menuReload.className = 'menu-small-navigation'
  const menuForward = button('Forward', () => {
    menu.hidePopover()
    void run(async () => { if (webview.canGoForward()) webview.goForward() })
  })
  menuForward.className = 'menu-forward'
  const menuToggle = button('⋯', () => {
    positionMenu(menu, menuToggle)
    // Native popover activation preserves Escape dismissal and return focus.
  }, `Pane menu for ${pane.label}`)
  menuToggle.className = 'pane-menu-toggle'
  menuToggle.setAttribute('aria-controls', menu.id)
  menuToggle.setAttribute('popovertarget', menu.id)
  menuToggle.setAttribute('aria-expanded', 'false')
  menu.addEventListener('toggle', () => menuToggle.setAttribute('aria-expanded', String(menu.matches(':popover-open'))))
  const command = (name: string, action: () => void): HTMLButtonElement => button(name, () => { menu.hidePopover(); action() })
  const sessionMenu = document.createElement('div')
  sessionMenu.className = 'pane-session-options'
  sessionMenu.id = `copy-session-${pane.id}`
  sessionMenu.hidden = true
  const copyInSession = button('Open copy in session ▸', () => {
    sessionMenu.hidden = !sessionMenu.hidden
    copyInSession.setAttribute('aria-expanded', String(!sessionMenu.hidden))
    if (sessionMenu.hidden) return
    sessionMenu.replaceChildren(...activeWorkspace().sessions.filter(item => item.id !== pane.session).map(item => {
      const choose = command(item.name, () => openInSession(pane.id, null, item.id))
      const swatch = document.createElement('span')
      swatch.className = 'role-dot'
      swatch.setAttribute('aria-hidden', 'true')
      swatch.style.setProperty('--role-colour', item.colour)
      choose.prepend(swatch, ' ')
      return choose
    }), command('New session…', () => showNewLinkSession(pane.id, null)))
    sessionMenu.firstElementChild?.scrollIntoView({ block: 'nearest' })
  })
  copyInSession.setAttribute('aria-controls', sessionMenu.id)
  copyInSession.setAttribute('aria-expanded', 'false')
  menu.addEventListener('beforetoggle', event => {
    if ((event as ToggleEvent).newState === 'closed') {
      sessionMenu.hidden = true
      copyInSession.setAttribute('aria-expanded', 'false')
    }
  })
  const letterPick = command('Pick by letter', () => {
    changeTiles(tiling => goToPane(tiling, pane.id), () => {
      void run(async () => {
        if (!workspaceMode) await api.setWorkspaceMode(true)
        startLetterPick()
      })
    })
  })
  menu.append(menuContext, menuTags, menuBack, menuForward, menuReload,
    command('Split right', () => openSplit(pane.id, 'right')),
    command('Split below', () => openSplit(pane.id, 'below')),
    ...directions.map(([direction, name]) => command(`Move ${name.toLowerCase()}`, () => movePane(pane.id, direction))),
    command('Swap with…', () => openPaneChoice('swap', pane.id)),
    command('Maximise / restore', () => changeTiles(tiling => maximise(tiling, pane.id))),
    command('Park', () => changeTiles(tiling => parkPane(tiling, pane.id))),
    command('Open URL…', () => openUrl(pane.id)),
    copyInSession, sessionMenu,
    command('Next viewport width', () => cycleWidth(pane.id)),
    command('Note on this pane', () => openGeneralNote(pane.id)),
    command('Tags…', () => tagUI.openPicker({ kind: 'pane', id: pane.id }, menuToggle, knownPanes.get(pane.id)?.pane.label ?? pane.label)),
    letterPick,
    command('Edit', () => openPane(state.panes.find(item => item.id === pane.id))),
    command('Remove', () => removePane(pane.id)))
  toolbar.append(dot, label, context, tags, back, forward, reload, url, width, pick, menuToggle)
  toolbar.addEventListener('pointerdown', event => startPaneDrag(event, pane.id, toolbar))
  element.addEventListener('focusin', () => setCurrent(pane.id))
  webview.addEventListener('focus', () => setCurrent(pane.id))
  toolbar.addEventListener('submit', event => {
    event.preventDefault()
    void run(() => navigatePane(pane.id, pageUrl(url.value)))
  })
  webview.setAttribute('partition', `persist:${pane.session}`)
  webview.setAttribute('preload', guestPreload)
  webview.setAttribute('webpreferences', 'contextIsolation=yes,sandbox=yes,nodeIntegration=no')
  webview.setAttribute('allowpopups', '')
  webview.setAttribute('src', pane.wakeUrl ?? pane.startUrl)
  webview.addEventListener('dom-ready', () => void run(async () => {
    view.ready = false
    pick.disabled = true
    resetPicker()
    await api.associateGuest(pane.id, webview.getWebContentsId())
    view.ready = true
    pick.disabled = false
    if (locating?.finding.paneId === pane.id) locateWhenReady(locating, view)
  }))
  webview.addEventListener('did-start-navigation', event => {
    if (event.isMainFrame) {
      pageGeneration++
      if (locating?.finding.paneId === pane.id) {
        if (locating.phase === 'opening' && sameLocatePage(event.url, locating.finding.url)) locating.navigationStarted = true
        if (locating.phase === 'matching') {
          locateStatus(locating, 'result', 'The page changed before Locate finished. Try again.')
        }
      }
      if (letterPickPane === pane.id) endLetterPick()
      if (inlineNote?.paneId === pane.id) closeInlineNote()
    }
    if (event.isMainFrame && !event.isInPlace) { view.ready = false; pick.disabled = true; resetPicker() }
  })
  const navigated = (): void => {
    url.value = webview.getURL()
    back.disabled = menuBack.disabled = !webview.canGoBack()
    forward.disabled = menuForward.disabled = !webview.canGoForward()
    resetPicker()
  }
  webview.addEventListener('did-navigate', navigated)
  webview.addEventListener('did-navigate-in-page', event => {
    if (!event.isMainFrame) return
    webview.send('picker:clear')
    navigated()
    if (locating?.finding.paneId === pane.id) locateWhenReady(locating, view)
  })
  webview.addEventListener('did-stop-loading', () => {
    if (locating?.finding.paneId === pane.id) locateWhenReady(locating, view)
  })
  webview.addEventListener('did-fail-load', event => {
    if (event.errorCode === -3 || !event.isMainFrame || !state.panes.some(item => item.id === pane.id)) return
    status(`Could not load ${label.textContent}: ${event.errorDescription}`, true)
    if (locating?.finding.paneId === pane.id && ['page', 'opening'].includes(locating.phase)) {
      locateStatus(locating, 'result', 'Could not load the page.')
    }
  })
  webview.addEventListener('ipc-message', event => {
    if (!state.panes.some(item => item.id === pane.id)) return
    if (event.channel === 'picker:located') {
      const result = locateResultSchema.safeParse(event.args[0])
      if (!result.success || locating?.phase !== 'matching' ||
          locating.finding.paneId !== pane.id || locating.id !== result.data.id) return
      const { match, sensitive } = result.data
      if (match === 'wrong-page') {
        locateStatus(locating, 'prompt', 'This pane is on a different page.')
        return
      }
      const messages = {
        exact: 'Located exactly.',
        'text-changed': 'Likely match (text changed).',
        likely: 'Likely match.',
        'not-found': 'Not found on this page.',
        busy: 'Finish or cancel Pick before locating.'
      }
      const detail = sensitive && match !== 'busy' ? ' Text matching skipped on this sensitive path.' : ''
      locateStatus(locating, 'result', messages[match] + detail)
      return
    }
    if (event.channel === 'picker:hints-ended' && letterPickPane === pane.id) {
      endLetterPick(false)
      status('No element hints available. Press f to try again, or p to pick with the mouse.')
      return
    }
    if (event.channel === 'picker:cancel') { resetPicker(); status('Pick mode cancelled.'); return }
    if (event.channel === 'picker:error') {
      if (letterPickPane === pane.id) endLetterPick(false)
      resetPicker()
      status('Could not capture this element.', true)
      return
    }
    if (event.channel === 'picker:anchor') {
      const [id, x, y, width, height] = event.args
      if (!inlineNote || inlineNote.paneId !== pane.id || inlineNote.id !== id ||
          ![x, y, width, height].every(Number.isFinite) || width < 0 || height < 0) return
      inlineNote.bbox = { x, y, width, height }
      positionInlineNote()
      return
    }
    if (event.channel !== 'picker:selection') return
    if (letterPickPane === pane.id) endLetterPick(false)
    pick.disabled = true
    const capturedPage = pageGeneration
    act(async () => {
      if (!state.panes.some(item => item.id === pane.id)) return
      let noteId: string | undefined
      try {
        const previousIds = new Set(state.findings.map(finding => finding.id))
        const next = await api.capture(pane.id, webview.getWebContentsId(), event.args[0] as Selection)
        applyState(next)
        const finding = next.findings.find(item => !previousIds.has(item.id) && item.paneId === pane.id)
        if (finding && capturedPage === pageGeneration) {
          openInlineNote(finding)
          if (inlineNote?.id === finding.id) noteId = finding.id
        }
        status(noteId ? 'Finding captured. Add a note beside the element, or keep it without a note.' : 'Finding captured.')
      } finally {
        if (views.has(pane.id)) {
          webview.send('picker:clear', noteId)
          resetPicker()
          pick.disabled = !view.ready
        }
      }
    })
  })
  const page = document.createElement('div')
  page.className = 'pane-page'
  page.append(webview)
  element.append(toolbar, menu, page)
  const view = { element, page, webview, label, context, menuContext, menuTags, tags, menu, menuToggle, url, width, pick, back, forward, reload, ready: false,
    letterPick, lastBox: { x: 0, y: 0, width: 390, height: 500 } }
  views.set(pane.id, view)
  // The article and its live guest stay attached at this DOM position for their lifetime.
  workspace.append(element)
  noteResize.observe(webview)
  return view
}
function workspaceBounds(): Box {
  return { x: 0, y: 0, width: workspace.clientWidth, height: workspace.clientHeight }
}

function placeBox(element: HTMLElement, box: Box): void {
  element.style.left = `${box.x}px`
  element.style.top = `${box.y}px`
  element.style.width = `${box.width}px`
  element.style.height = `${box.height}px`
}

function changeTiles(change: (tiling: Tiling, bounds: Box) => Tiling, after?: () => void): void {
  act(async () => {
    const tiling = change(state.tiling, workspaceBounds())
    if (tiling !== state.tiling) {
      applyState(await api.saveTiling(tiling, state.revision))
      if (!$('split-error').hidden) {
        $('split-error').hidden = true
        status('Layout updated.')
      }
    }
    after?.()
  })
}

function setCurrent(id: string): void {
  if (!state || id === state.tiling.current || views.get(id)?.element.inert) return
  changeTiles(tiling => tileIds(tiling.root).includes(id) && tiling.current !== id
    ? { ...tiling, current: id, maximised: tiling.maximised ? id : null } : tiling)
}

function goTo(id: string, replaceParked = false, after?: () => void): void {
  changeTiles((tiling, bounds) => {
    if (!state.panes.some(pane => pane.id === id)) return tiling
    if (replaceParked) {
      const current = tiling.current
      if (!tiling.maximised && current && current !== id && !projectTiles(tiling, bounds).tiles.has(id)) {
        const swapped = swapPanes(tiling, current, id)
        if (swapped !== tiling) return { ...swapped, current: id }
      }
      return goToPane(tiling, id)
    }
    if (!tileIds(tiling.root).includes(id)) {
      const added = addTile(tiling, bounds, id)
      if (added !== tiling) return { ...added, current: id }
    }
    return goToPane(tiling, id)
  }, () => {
    const view = views.get(id)
    if (view && !workspaceMode && !view.element.inert) view.webview.focus()
    after?.()
  })
}

function usePreset(layout: LayoutPreset): void {
  changeTiles(tiling => {
    const ids = tileIds(tiling.root)
    return preset(layout, state.panes.filter(pane => ids.includes(pane.id)).map(pane => pane.id), tiling.current)
  })
}

function movePane(id: string, direction: Direction): void {
  changeTiles((tiling, bounds) => {
    const other = neighbour(projectTiles(tiling, bounds).tiles, id, direction)
    return other ? swapPanes(tiling, id, other) : tiling
  })
}

function openInSession(paneId: string, url: string | null, sessionId: string): void {
  if (livePanes() >= LIVE_PANE_LIMIT) { library.showBudget(); return }
  act(async () => { applyState(await api.openLink(paneId, url, 'pane', { sessionId })) })
}

function showNewLinkSession(paneId: string, url: string | null): void {
  if (livePanes() >= LIVE_PANE_LIMIT) { library.showBudget(); return }
  const source = state.panes.find(item => item.id === paneId)
  if (!source || linkSessionDialog.open || httpAuth.open) return
  pendingLinkSession = { paneId, url }
  linkSessionName.value = source.label
  $('new-link-session-error').hidden = true
  linkSessionDialog.showModal()
  linkSessionName.select()
}

$('new-link-session-form').addEventListener('submit', event => {
  event.preventDefault()
  const pending = pendingLinkSession
  if (!pending) return
  const name = linkSessionName.value.trim()
  const error = $('new-link-session-error')
  const submit = linkSessionDialog.querySelector<HTMLButtonElement>('button.primary')!
  if (submit.disabled) return
  submit.disabled = true
  error.hidden = true
  act(async () => {
    try {
      applyState(await api.openLink(pending.paneId, pending.url, 'pane', { newSession: name }))
      linkSessionDialog.close()
    } catch (cause) {
      error.textContent = cause instanceof Error ? cause.message : 'Could not open the pane.'
      error.hidden = false
    } finally { submit.disabled = false }
  })
})

function removePane(id: string): void {
  act(async () => {
    const pane = state.panes.find(item => item.id === id)
    if (!pane || !confirm(`Remove the ${pane.label} pane? Existing findings and its saved session are kept.`)) return
    applyState(await api.savePanes(state.panes.filter(item => item.id !== id), state.revision))
  })
}

function splitError(id: string): void {
  const label = state.panes.find(pane => pane.id === id)?.label ?? 'this pane'
  const message = `Can’t split ${label}.`
  status(`${message} ${SPLIT_REFUSAL}`, true)
  const toast = $('split-error')
  toast.querySelector('strong')!.textContent = message
  toast.querySelector('div')!.textContent = SPLIT_REFUSAL
  const box = views.get(id)?.lastBox
  toast.style.left = `${Math.max(8, Math.min((box?.x ?? 0) + 10, workspace.clientWidth - 312))}px`
  toast.style.top = `${Math.min((box?.y ?? 0) + 108, workspace.clientHeight - 100)}px`
  toast.hidden = false
  clearTimeout(splitErrorTimer)
  splitErrorTimer = setTimeout(() => { toast.hidden = true }, 8000)
}

function showChoice(heading: string, options: ChoiceOption[], footprint?: Box): void {
  closeMenus()
  const dialog = $<HTMLDialogElement>('tile-choice')
  dialog.classList.toggle('split-choice', !!footprint)
  $('tile-choice-heading').textContent = heading
  $('tile-options').replaceChildren(...options.map(([label, action, key]) => {
    const item = button(label, () => { dialog.close(); action() })
    if (key && workspaceMode) {
      const cap = document.createElement('kbd')
      cap.textContent = key
      item.dataset.choiceKey = key
      item.prepend(cap, ' ')
      item.setAttribute('aria-label', label)
    }
    return item
  }))
  dialog.showModal()
  if (footprint) {
    const area = workspace.getBoundingClientRect()
    const left = area.left + footprint.x + (footprint.width - dialog.offsetWidth) / 2
    const top = area.top + footprint.y + (footprint.height - dialog.offsetHeight) / 2
    dialog.style.left = `${Math.max(8, Math.min(left, innerWidth - dialog.offsetWidth - 8))}px`
    dialog.style.top = `${Math.max(8, Math.min(top, innerHeight - dialog.offsetHeight - 8))}px`
  } else {
    dialog.style.removeProperty('left')
    dialog.style.removeProperty('top')
  }
}

function openPaneChoice(kind: 'go' | 'swap', id?: string): void {
  const visible = projectTiles(state.tiling, workspaceBounds()).tiles
  const options: [string, () => void][] = []
  for (const pane of state.panes) {
    if (kind === 'swap' && (pane.id === id || !visible.has(pane.id))) continue
    options.push([`${pane.label}${visible.has(pane.id) ? '' : ' · parked'}`, () => {
      if (kind === 'swap' && id) changeTiles(tiling => swapPanes(tiling, id, pane.id))
      else goTo(pane.id)
    }])
  }
  showChoice(kind === 'go' ? 'Go to pane' : 'Swap with…', options)
}

const paneJump = $<HTMLDialogElement>('pane-jump')
function openPaneJump(kind: 'go' | 'swap'): void {
  if (!state.panes.length) { status('Add a pane first.'); return }
  closeMenus()
  const current = state.tiling.current
  const visible = projectTiles(state.tiling, workspaceBounds()).tiles
  const options = state.panes.flatMap((pane, index) => {
    if (kind === 'swap' && pane.id === current) return []
    const letter = paneLetters[index]
    const parked = !visible.has(pane.id)
    if (!parked) views.get(pane.id)!.element.dataset.jumpLetter = letter
    const item = button(`${pane.label}${parked ? ' · parked' : ''}`, () => {
      paneJump.close()
      if (kind === 'swap' && current && !parked) changeTiles(tiling => swapPanes(tiling, current, pane.id))
      else goTo(pane.id, true)
    })
    item.setAttribute('aria-label', `${pane.label}${parked ? ' · parked' : ''}`)
    item.dataset.choiceKey = letter
    item.classList.toggle('parked', parked)
    item.style.setProperty('--role-colour', knownPanes.get(pane.id)!.session.colour)
    const cap = document.createElement('kbd')
    cap.textContent = letter
    const dot = document.createElement('span')
    dot.className = 'role-dot'
    dot.setAttribute('aria-hidden', 'true')
    item.prepend(cap, dot)
    return [item]
  })
  if (!options.length) { status('Add another pane to swap.'); return }
  $('pane-jump-title').textContent = kind === 'go' ? 'Go to pane · press a letter' : 'Swap panes · press a letter'
  $('pane-jump-options').replaceChildren(...options)
  paneJump.showModal()
}
paneJump.addEventListener('close', () => {
  for (const view of views.values()) delete view.element.dataset.jumpLetter
})

function goToPrevious(): void {
  if (previousPane && state.panes.some(pane => pane.id === previousPane)) goTo(previousPane, true)
  else status('No previous pane.')
}

function checkedSplit(tiling: Tiling, bounds: Box, id: string, target: string, direction: Direction): Tiling {
  const next = splitPane(tiling, bounds, target, id, direction)
  if (!next) { splitError(target); throw new Error(`Can’t split ${state.panes.find(pane => pane.id === target)?.label ?? 'this pane'}. ${SPLIT_REFUSAL}`) }
  return next
}

function openSplit(id: string, direction: Direction): void {
  const bounds = workspaceBounds()
  const preview = splitPane(state.tiling, bounds, id, ':preview', direction)
  if (!preview) { splitError(id); return }
  const source = state.panes.find(pane => pane.id === id)!
  const options: ChoiceOption[] = []
  if (livePanes() < LIVE_PANE_LIMIT) {
    options.push(['New pane · choose session', () => openPane(undefined, { id, direction }), 'a'])
    options.push([`Copy of ${source.label} · shares session`, () => act(async () => {
      const current = state.panes.find(pane => pane.id === id)
      if (!current) throw new Error('This pane has been removed.')
      const pane = copyPane(current, state.panes, crypto.randomUUID(), current.startUrl)
      const panes = [...state.panes]
      panes.splice(panes.findIndex(item => item.id === id) + 1, 0, pane)
      const tiling = checkedSplit(state.tiling, workspaceBounds(), pane.id, id, direction)
      applyState(await api.savePanes(panes, state.revision, tiling))
    }), 'c'])
  }
  const tiled = projectTiles(state.tiling, bounds, true).tiles
  let index = 0
  for (const pane of state.panes.filter(pane => !tiled.has(pane.id))) {
    options.push([`${pane.label} · parked`, () =>
      changeTiles((tiling, bounds) => checkedSplit(tiling, bounds, pane.id, id, direction)), '123456789defghjk'[index++]])
  }
  if (!options.length) { library.showBudget(); return }
  const outline = $('split-preview')
  const footprint = projectTiles(preview, bounds).tiles.get(':preview')!
  placeBox(outline, footprint)
  outline.hidden = false
  showChoice(`Split ${direction} with…`, options, footprint)
}

function paintTiles(tiles: ReadonlyMap<string, Box>): void {
  for (const [id, view] of views) {
    if (letterPickPane === id && !tiles.has(id)) endLetterPick()
    const tile = tiles.get(id)
    if (tile) view.lastBox = tile
    placeBox(view.element, view.lastBox)
    view.element.classList.toggle('minimized', !tile)
    view.element.classList.toggle('current', !!tile && id === state.tiling.current)
    if (!tile && view.menu.matches(':popover-open')) view.menu.hidePopover()
    view.element.inert = !tile
    if (tile) view.element.removeAttribute('aria-hidden')
    else view.element.setAttribute('aria-hidden', 'true')
  }
  positionInlineNote()
}

function renderPanes(): void {
  const liveIds = new Set(state.liveWorkspaceIds)
  const ids = new Set(state.workspaces.filter(item => liveIds.has(item.id)).flatMap(item => item.panes.map(pane => pane.id)))
  for (const [id, view] of views) {
    if (!ids.has(id)) { noteResize.unobserve(view.webview); view.element.remove(); views.delete(id) }
  }
  const strip = $('focus-strip')
  // Outside zen the strip takes layout space, so settle it before measuring the workspace.
  strip.hidden = !$('app-header').hidden || !state.panes.length
  const bounds = workspaceBounds()
  const { tiles, dividers } = projectTiles(state.tiling, bounds)
  // Zen fixes the strip over the workspace, so its tile-dependent visibility cannot change the bounds.
  if (state.chrome.zen && tiles.size === state.panes.length) strip.hidden = true
  $('empty').hidden = tiles.size > 0
  $('empty-heading').textContent = state.panes.length ? 'All panes are parked' : 'Compare your roles side by side'
  $('empty-copy').hidden = state.panes.length > 0
  $('first-pane').textContent = state.panes.length ? 'Go to pane' : 'Add your first pane'
  $('add-pane').title = ids.size >= LIVE_PANE_LIMIT ? 'Live pane limit reached. Choose a workspace to put to sleep.' : ''
  const focusedChip = (document.activeElement as HTMLElement | null)?.dataset.paneChip
  strip.replaceChildren()
  const chips = $('pane-chips')
  chips.replaceChildren()
  const paneChips = strip.hidden ? chips : strip
  let index = 0
  for (const pane of state.panes) {
    const view = views.get(pane.id) ?? createPane(pane)
    view.element.dataset.workspaceId = state.activeWorkspaceId
    const parked = !tiles.has(pane.id)
    view.label.textContent = pane.label
    const session = knownPanes.get(pane.id)!.session
    view.label.title = `${pane.label} · Session: ${session.name}`
    view.element.style.setProperty('--role-colour', session.colour)
    view.letterPick.hidden = !state.chrome.workspaceShortcuts || !state.chrome.pickByLetter
    view.element.style.setProperty('--viewport-width', pane.width === 'fill' ? '100%' : `${pane.width}px`)
    view.menuToggle.setAttribute('aria-label', `Pane menu for ${pane.label}`)
    view.menuContext.textContent = pane.context || 'No pane context.'
    view.context.title = pane.context
    view.context.textContent = pane.context
    view.context.hidden = !pane.context
    view.tags.replaceChildren(tagUI.chips(pane.tags, 2))
    view.tags.hidden = !pane.tags?.length
    view.menuTags.replaceChildren(tagUI.chips(pane.tags))
    view.menuTags.hidden = !pane.tags?.length
    const custom = typeof pane.width === 'number' && ![390, 768, 1280].includes(pane.width)
    view.width.options[4].textContent = custom ? `${pane.width} · Custom` : 'Custom…'
    view.width.value = custom ? 'custom' : String(pane.width)
    const chip = button('', () => goTo(pane.id), parked ? `Restore ${pane.label}` : `Focus ${pane.label}`)
    chip.className = `pane-chip${parked ? ' is-hidden' : ''}`
    chip.dataset.paneChip = pane.id
    if (pane.id === state.tiling.current) chip.setAttribute('aria-current', 'true')
    chip.style.setProperty('--role-colour', session.colour)
    chip.title = `${pane.label}${parked ? ' · parked (click to restore)' : ''}${pane.context ? ` · ${pane.context}` : ''}`
    const marker = document.createElement('span')
    marker.className = parked ? 'parked-icon' : 'role-dot'
    marker.setAttribute('aria-hidden', 'true')
    const chipLabel = document.createElement('span')
    chipLabel.className = 'chip-label'
    chipLabel.textContent = pane.label
    chip.append(marker, chipLabel)
    if (++index < 10) {
      const key = document.createElement('kbd')
      key.textContent = String(index)
      key.className = 'chip-key'
      key.setAttribute('aria-hidden', 'true')
      chip.prepend(key)
    }
    paneChips.append(chip)
    if (pane.id === focusedChip) chip.focus({ preventScroll: true })
  }
  paintTiles(tiles)
  renderDividers(dividers)
  renderMiniMap(bounds)
}

function renderMiniMap(bounds: Box): void {
  const control = $('restore-layout')
  control.hidden = !state.tiling.maximised
  if (control.hidden) return
  const layoutMenu = $(state.chrome.zen ? 'zen-layout' : 'layout-menu-toggle')
  if (layoutMenu.previousElementSibling !== control) layoutMenu.before(control)
  const map = control.querySelector('.restore-layout-map')!
  const { tiles } = projectTiles(state.tiling, bounds, true)
  map.replaceChildren(...[...tiles].map(([id, tile]) => {
    const element = document.createElement('span')
    element.style.left = `${tile.x / bounds.width * 100}%`
    element.style.top = `${tile.y / bounds.height * 100}%`
    element.style.width = `${tile.width / bounds.width * 100}%`
    element.style.height = `${tile.height / bounds.height * 100}%`
    element.style.setProperty('--role-colour', knownPanes.get(id)!.session.colour)
    element.classList.toggle('current', id === state.tiling.current)
    return element
  }))
}

function commitResize(divider: Divider, delta: number): void {
  changeTiles((tiling, bounds) => {
    const current = projectTiles(tiling, bounds).dividers.find(item =>
      item.firstId === divider.firstId && item.secondId === divider.secondId)
    if (!current) return tiling
    const root = resizeTile(tiling.root, current, delta)
    return root === tiling.root ? tiling : { ...tiling, root }
  }, renderPanes)
}

function renderDividers(dividers: Divider[]): void {
  const focused = (document.activeElement as HTMLElement | null)?.dataset.gapId
  const chrome = $('tile-chrome')
  chrome.replaceChildren()
  for (const divider of dividers) {
    const gap = document.createElement('div')
    gap.className = 'pane-gap'
    gap.tabIndex = 0
    gap.dataset.gapId = divider.path
    placeBox(gap, divider.box)
    const x = divider.axis === 'x'
    gap.setAttribute('role', 'separator')
    gap.setAttribute('aria-orientation', x ? 'vertical' : 'horizontal')
    gap.setAttribute('aria-label', x ? 'Resize tiles horizontally' : 'Resize tiles vertically')
    for (const [key, value] of [['min', divider.min], ['max', divider.max], ['now', divider.size]]) gap.setAttribute(`aria-value${key}`, String(value))
    gap.setAttribute('aria-disabled', String(divider.min === divider.max))
    gap.addEventListener('keydown', event => {
      const sign = event.key === (x ? 'ArrowRight' : 'ArrowDown') ? 1 : event.key === (x ? 'ArrowLeft' : 'ArrowUp') ? -1 : 0
      if (!sign) return
      event.preventDefault()
      commitResize(divider, sign * (event.shiftKey ? 50 : 10))
    })
    gap.addEventListener('pointerdown', event => {
      if (event.button !== 0 || divider.min === divider.max) return
      event.preventDefault()
      gap.setPointerCapture(event.pointerId)
      document.body.classList.add('resizing')
      document.body.style.cursor = x ? 'col-resize' : 'row-resize'
      const tiling = state.tiling
      const start = x ? event.clientX : event.clientY
      let delta = 0
      const move = (next: PointerEvent): void => {
        delta = (x ? next.clientX : next.clientY) - start
        const root = resizeTile(tiling.root, divider, delta)
        const preview = projectTiles({ ...tiling, root }, workspaceBounds())
        paintTiles(preview.tiles)
        const rendered = preview.dividers.find(item => item.path === divider.path)
        if (rendered) placeBox(gap, rendered.box)
      }
      const finish = (next: PointerEvent): void => {
        gap.removeEventListener('pointermove', move)
        gap.removeEventListener('lostpointercapture', finish)
        gap.removeEventListener('pointerup', finish)
        document.body.classList.remove('resizing')
        document.body.style.removeProperty('cursor')
        if (next.type === 'pointerup') commitResize(divider, delta)
        else renderPanes()
      }
      gap.addEventListener('pointermove', move)
      gap.addEventListener('lostpointercapture', finish)
      gap.addEventListener('pointerup', finish)
    })
    chrome.append(gap)
    if (gap.dataset.gapId === focused) gap.focus({ preventScroll: true })
  }
}

function startPaneDrag(event: PointerEvent, id: string, toolbar: HTMLElement): void {
  if (event.button !== 0 || (event.target as Element).closest('button, input, select')) return
  event.preventDefault()
  let dragging = false
  let drop: { id: string; edge: Direction | 'swap' } | undefined
  const zones = $('drop-zones')
  toolbar.setPointerCapture(event.pointerId)
  // Cover guest surfaces before the pointer can cross into one.
  document.body.classList.add('dragging-pane')
  const move = (next: PointerEvent): void => {
    if (!dragging && Math.hypot(next.clientX - event.clientX, next.clientY - event.clientY) < 6) return
    if (!dragging) { dragging = true; closeMenus() }
    const area = workspace.getBoundingClientRect()
    const x = next.clientX - area.left, y = next.clientY - area.top
    const target = [...projectTiles(state.tiling, workspaceBounds()).tiles].find(([paneId, box]) =>
      paneId !== id && x >= box.x && y >= box.y && x < box.x + box.width && y < box.y + box.height)
    zones.hidden = !target
    if (!target) { drop = undefined; return }
    const [targetId, box] = target
    const fx = (x - box.x) / box.width, fy = (y - box.y) / box.height
    const edge = fx < .15 ? 'left' : fx > .85 ? 'right' : fy < .15 ? 'above' : fy > .85 ? 'below' : 'swap'
    if (drop?.id === targetId && drop.edge === edge) return
    drop = { id: targetId, edge }
    placeBox(zones, box)
    const label = state.panes.find(pane => pane.id === targetId)!.label
    zones.replaceChildren(...(['left', 'right', 'above', 'below', 'swap'] as const).map(value => {
      const zone = document.createElement('span')
      zone.style.gridArea = value
      zone.textContent = value === 'swap' ? `Swap with ${label}` : `Split ${value}`
      zone.classList.toggle('active', value === edge)
      return zone
    }))
  }
  const finish = (next: PointerEvent): void => {
    toolbar.removeEventListener('pointermove', move)
    toolbar.removeEventListener('lostpointercapture', finish)
    toolbar.removeEventListener('pointerup', finish)
    document.body.classList.remove('dragging-pane')
    zones.hidden = true
    if (next.type !== 'pointerup' || !drop) return
    const { id: target, edge } = drop
    changeTiles((tiling, bounds) => edge === 'swap' ? swapPanes(tiling, id, target) : checkedSplit(tiling, bounds, id, target, edge))
  }
  toolbar.addEventListener('pointermove', move)
  toolbar.addEventListener('pointerup', finish)
  toolbar.addEventListener('lostpointercapture', finish)
}

const workspaceResize = new ResizeObserver(() => {
  if (!state) return
  const { width, height } = workspaceBounds()
  void run(async () => api.workspaceSize(width, height))
  renderPanes()
})
workspaceResize.observe(workspace)
function filter(): FindingFilter {
  return {
    paneId: $<HTMLSelectElement>('filter-pane').value || undefined,
    archive: $<HTMLSelectElement>('filter-archive').value as FindingFilter['archive'],
    status: 'all',
    kind: $<HTMLSelectElement>('filter-kind').value as FindingFilter['kind'],
    query: $<HTMLInputElement>('filter-search').value
  }
}
function scopeValue(value: FindingScope): string {
  return 'id' in value ? `${value.kind}:${value.id}` : value.kind
}
function resetScopeSelection(): void {
  selected.clear()
  $<HTMLSelectElement>('filter-pane').value = ''
}
function scopeOptions(): FindingScope[] {
  return [
    ...state.workspaces.map(({ id }): FindingScope => ({ kind: 'workspace', id })),
    ...state.folders.map(({ id }): FindingScope => ({ kind: 'folder', id })),
    { kind: 'all' },
    { kind: 'unfiled' }
  ]
}
function scopeLabel(value: FindingScope): string {
  const label = findingScopeLabel(state, value)
  return value.kind === 'workspace' ? `Workspace: ${label}` : value.kind === 'folder' ? `Folder: ${label}` : label
}
function updateScopedFindings(): void {
  const control = $<HTMLSelectElement>('filter-scope')
  const options = scopeOptions()
  if (!options.some(option => scopeValue(option) === scopeValue(scope))) {
    scope = { kind: 'workspace', id: state.activeWorkspaceId }
    resetScopeSelection()
  }
  control.replaceChildren(...options.map(option => new Option(scopeLabel(option), scopeValue(option))))
  control.value = scopeValue(scope)
  control.title = control.selectedOptions[0].text
  scopedFindings = inScope(state, scope)
}
function setFindingScope(next: FindingScope, open = false): void {
  if (scopeValue(next) !== scopeValue(scope)) resetScopeSelection()
  scope = next
  updateScopedFindings()
  renderPaneFilter()
  renderQueue()
  if (!open) return
  if (state.chrome.zen) showZenFindings(true)
  else if (state.chrome.sidebarHidden) {
    act(async () => {
      applyState(await api.saveChrome({ ...state.chrome, sidebarHidden: false }))
      $('filter-scope').focus()
    })
  } else $('filter-scope').focus()
}
function openActivityFinding(finding: Finding): void {
  $<HTMLInputElement>('filter-search').value = ''
  $<HTMLSelectElement>('filter-status').value = 'all'
  $<HTMLSelectElement>('filter-kind').value = 'all'
  $<HTMLSelectElement>('filter-pane').value = ''
  $<HTMLSelectElement>('filter-archive').value = finding.archivedAt ? 'archived' : 'active'
  $<HTMLInputElement>('filter-needs-answer').checked = false
  tagFilter = []
  renderTagControls()
  setFindingScope(finding.workspaceId ? { kind: 'workspace', id: finding.workspaceId } : { kind: 'unfiled' }, true)
  void actions.then(() => {
    const card = $('queue').querySelector<HTMLElement>(`article[data-finding-id="${CSS.escape(finding.id)}"]`)
    if (card) {
      card.tabIndex = -1
      card.focus()
    }
  })
}
$('filter-scope').addEventListener('change', () => {
  const next = scopeOptions().find(option => scopeValue(option) === $<HTMLSelectElement>('filter-scope').value)
  if (next) setFindingScope(next)
})
function shownFindings(): Finding[] {
  const current = filter()
  const status = $<HTMLSelectElement>('filter-status').value as Parameters<typeof matchesStage>[1]
  const waiting = $<HTMLInputElement>('filter-needs-answer').checked
  return scopedFindings.filter(finding => matchesStage(finding, status) && matchesFinding(finding, current) &&
    (!waiting || needsMyAnswer(finding)) && matchesTags(state.tagRegistry, finding.tags, tagFilter))
}
function renderTagControls(): void {
  const registry = state.tagRegistry
  tagFilter = tagFilter.filter(condition => conditionExists(registry, condition))
  const filterButton = $('filter-tags')
  filterButton.textContent = tagFilter.length ? `Filter by tag (${tagFilter.length})` : 'Filter by tag'
  const chips = $('tag-filter-chips')
  chips.replaceChildren(...tagUI.conditionChips(tagFilter, setTagFilter))
  chips.hidden = !tagFilter.length
  const sort = $<HTMLSelectElement>('filter-sort')
  const previous = sort.value
  sort.replaceChildren(new Option('Newest first', ''), ...registry.namespaces.map(namespace => new Option(`Sort by ${namespace.name}`, namespace.id)))
  sort.value = registry.namespaces.some(namespace => namespace.id === previous) ? previous : ''
}
function setTagFilter(next: TagCondition[]): void {
  tagFilter = next
  renderTagControls()
  renderQueue()
}
function renderPaneFilter(): void {
  const select = $<HTMLSelectElement>('filter-pane')
  const previous = select.value
  const workspaceId = scope.kind === 'workspace' ? scope.id : undefined
  const workspacePanes = workspaceId ? state.workspaces.find(item => item.id === workspaceId)?.panes ?? [] : []
  const labels = new Map(workspacePanes.map(pane => [pane.id, pane.label]))
  for (const finding of scopedFindings) {
    if (!finding.paneId || labels.has(finding.paneId)) continue
    const pane = knownPanes.get(finding.paneId)?.pane
    labels.set(finding.paneId, pane?.label ?? `${findingLabel(finding)} (removed)`)
  }
  select.replaceChildren(new Option('All panes', ''))
  for (const [id, label] of labels) select.add(new Option(label, id))
  select.value = labels.has(previous) ? previous : ''
}
function renderBulk(): void {
  const unsent = findingsToSend(scopedFindings).length
  for (const id of ['count', 'count-collapsed', 'findings-toggle-count', 'zen-count']) $(id).textContent = String(unsent)
  let waiting = 0
  for (const finding of scopedFindings) if (needsMyAnswer(finding)) waiting++
  const badge = $('findings-waiting-count')
  badge.hidden = waiting === 0
  badge.textContent = `${waiting} waiting on you`
  $('selection-count').textContent = `${selected.size} selected`
  $('selection-count').title = 'Selection includes findings hidden by filters.'
  const sendCount = selected.size || unsent
  const scopeLabel = $('filter-scope').title
  const hint = `${selected.size ? 'Send selected findings, including selected archived findings.' : 'Send all unsent active findings, including those hidden by filters. Archived findings need explicit selection.'} Scope: ${scopeLabel}. Includes workspace info for the findings sent. Writes Markdown and screenshots locally; does not contact an agent.`
  for (const [id, label] of [['copy-agent', 'Copy for agent'], ['copy-agent-collapsed', 'Copy for agent'], ['zen-copy', 'Copy for agent'], ['export', 'Export']]) {
    const control = $<HTMLButtonElement>(id)
    const name = `${label} (${sendCount})`
    if (id !== 'copy-agent-collapsed') control.textContent = name
    control.setAttribute('aria-label', name)
    control.title = hint
    control.disabled = sending || sendCount === 0
  }
  $<HTMLButtonElement>('clear-selection').disabled = selected.size === 0
  $<HTMLButtonElement>('select-shown').disabled = shownFindings().length === 0
  const archivable = scopedFindings.filter(finding => !finding.archivedAt && selected.has(finding.id)).length
  $<HTMLButtonElement>('archive-selection').disabled = archivable === 0
  $('archive-selection').textContent = 'Archive'
  $('archive-selection').title = `Archive selected active findings (${archivable})`
  $<HTMLButtonElement>('archive-all-sent').disabled = !scopedFindings.some(finding => findingStage(finding) !== 'unsent' && !finding.archivedAt)
}
function renderQueue(): void {
  const statusFilter = $<HTMLSelectElement>('filter-status')
  const hasAgentStages = scopedFindings.some(finding => finding.takenBy || finding.resolution)
  for (const option of statusFilter.options) {
    if (option.value === 'taken' || option.value === 'resolved') option.hidden = !hasAgentStages && option.value !== statusFilter.value
  }
  renderBulk()
  const queue = $('queue')
  const restoreThreadFocus = rememberThreadFocus(queue)
  railThreads.reset()
  const focused = document.activeElement?.closest<HTMLElement>('article[data-finding-id]')
  const focusedId = focused && queue.contains(focused) ? focused.dataset.findingId : undefined
  const focusedControl = focusedId ? document.activeElement?.textContent : undefined
  agents.rememberHistory(queue)
  queue.replaceChildren()
  agents.renderRail(scopedFindings, $<HTMLSelectElement>('filter-archive').value === 'active')
  const cardScope = scope
  const groups = new Map<string | null, { host: HTMLElement; count: HTMLElement; total: number }>()
  const shown = shownFindings()
  if (!shown.length) {
    const empty = document.createElement('p')
    empty.className = 'hint'
    empty.textContent = scopedFindings.length ? 'No findings match these filters.' : 'No findings in this scope.'
    $('queue').append(empty)
  }
  const sortBy = $<HTMLSelectElement>('filter-sort').value
  const newestFirst = [...shown].reverse()
  for (const finding of sortBy ? sortByNamespace(state.tagRegistry, newestFirst, sortBy) : newestFirst) {
    const card = document.createElement('article')
    card.className = 'finding'
    card.classList.toggle('selected', selected.has(finding.id))
    card.dataset.findingId = finding.id
    const heading = document.createElement('div')
    heading.className = 'finding-heading'
    const checkbox = document.createElement('input')
    checkbox.type = 'checkbox'
    checkbox.checked = selected.has(finding.id)
    checkbox.setAttribute('aria-label', `Select ${findingLabel(finding)} ${finding.kind === 'general' ? 'general note' : finding.tag} finding`)
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) selected.add(finding.id)
      else selected.delete(finding.id)
      card.classList.toggle('selected', checkbox.checked)
      renderBulk()
    })
    const dot = document.createElement('span')
    dot.className = 'role-dot'
    dot.setAttribute('aria-hidden', 'true')
    dot.style.setProperty('--role-colour', (finding.paneId && knownPanes.get(finding.paneId)?.session.colour) || '#8493a8')
    const title = document.createElement('h3')
    title.textContent = findingLabel(finding)
    title.title = findingLabel(finding)
    const tag = document.createElement('span')
    tag.className = 'finding-tag'
    tag.textContent = finding.kind === 'general' ? 'note' : finding.tag
    const meta = document.createElement('span')
    meta.className = 'finding-status'
    agents.decorateStatus(meta, finding)
    heading.append(checkbox, dot, title, tag, meta)
    const note = document.createElement('p')
    note.textContent = finding.note || 'No note yet'
    card.append(heading, note)
    const waiting = waitingBadge(finding)
    if (waiting) card.append(waiting)
    if (finding.kind === 'element') {
      const context = document.createElement('p')
      context.className = 'context'
      context.textContent = `${finding.url} · ${finding.selector}`
      context.title = `${finding.url}\n${finding.selector}`
      card.append(context)
      if (finding.screenshot.startsWith('skipped:')) {
        const skipped = document.createElement('p')
        skipped.className = 'hint'
        skipped.textContent = 'Screenshot skipped: sensitive path.'
        card.append(skipped)
      } else {
        const src = `review-capture://capture/${finding.screenshot}`
        const thumbnail = button('', () => showScreenshot(src), `View screenshot for ${findingLabel(finding)} ${finding.tag}`)
        thumbnail.className = 'thumbnail'
        const image = document.createElement('img')
        image.src = src
        image.alt = 'Captured pane with selected element outlined'
        image.loading = 'lazy'
        image.addEventListener('error', () => {
          image.alt = 'Screenshot unavailable'
          status('Could not load a captured screenshot. The finding is still saved.', true)
        })
        thumbnail.append(image)
        card.append(thumbnail)
      }
    }
    if (finding.kind === 'general') {
      const context = document.createElement('p')
      context.className = 'context'
      context.textContent = 'No page or element'
      card.append(context)
    }
    card.append(tagUI.chips(finding.tags))
    const links = linkUI.row(finding)
    if (links) card.append(links)
    card.append(railThreads.render(finding))
    const controls = findingControls(finding, cardScope)
    agents.decorateCard(card, finding, controls)
    card.append(controls)
    if (finding.kind === 'element') {
      const message = document.createElement('p')
      message.className = 'locate-message hint'
      message.setAttribute('role', 'status')
      const prompt = document.createElement('div')
      prompt.className = 'finding-actions locate-prompt'
      prompt.append(button('Open finding URL in this pane', () => openLocateUrl(finding)),
        button('Cancel', () => cancelLocate(true)))
      card.append(message, prompt)
      renderLocate(card, locating?.finding.id === finding.id ? locating : undefined)
    }
    if (scope.kind === 'folder' || scope.kind === 'all') {
      let group = groups.get(finding.workspaceId)
      if (!group) {
        const item = state.workspaces.find(item => item.id === finding.workspaceId)
        const label = item ? `${item.folderId ? `${folderPath(state.folders, item.folderId)} / ` : ''}${item.name}` : 'Unfiled notes'
        const host = document.createElement('section')
        host.setAttribute('aria-label', label)
        const heading = document.createElement('h3')
        heading.className = 'finding-group-heading'
        const count = document.createElement('span')
        heading.append(label, count)
        host.append(heading)
        $('queue').append(host)
        group = { host, count, total: 0 }
        groups.set(finding.workspaceId, group)
      }
      group.count.textContent = String(++group.total)
      group.host.append(card)
    } else $('queue').append(card)
    if (!restoreThreadFocus && finding.id === focusedId && focusedControl !== undefined) {
      const target = Array.from(card.querySelectorAll<HTMLElement>('button, summary, input')).find(item => item.textContent === focusedControl)
      target?.focus({ preventScroll: true })
    }
  }
  restoreThreadFocus?.(queue)
  $('export-result').hidden = !state.lastExport
  $('export-path').textContent = state.lastExport
  $('export-path').title = state.lastExport ?? ''
}
function showScreenshot(src: string): void {
  $<HTMLImageElement>('screenshot-full').src = src
  $<HTMLDialogElement>('screenshot-dialog').showModal()
}
// A finding card's actions, shared by the findings rail and the Navigator's detail card.
function findingControls(finding: Finding, actionScope: FindingScope, locate: (finding: ElementFinding) => void = startLocate): HTMLElement {
  const controls = document.createElement('div')
  controls.className = 'finding-actions'
  if (finding.kind === 'element') {
    const control = button('Locate', () => locate(finding))
    control.className = 'locate-button'
    const reason = locateUnavailable(finding)
    if (reason) {
      control.disabled = true
      control.setAttribute('aria-description', reason)
      const tooltip = document.createElement('span')
      tooltip.title = reason
      tooltip.append(control)
      controls.append(tooltip)
    } else controls.append(control)
  }
  controls.append(button('Copy', () => act(async () => { await api.copyFinding(finding.id, actionScope); status('Finding copied. Its sent status is unchanged.') })))
  const tagsButton = button('Tags…', () => tagUI.openPicker({ kind: 'finding', id: finding.id }, tagsButton, findingLabel(finding)), `Tags for ${findingLabel(finding)}`)
  tagsButton.setAttribute('aria-haspopup', 'dialog')
  controls.append(tagsButton)
  const addLink = button('Add link…', () => linkUI.openAdd(finding), `Add link to ${findingLabel(finding)}`)
  addLink.setAttribute('aria-haspopup', 'dialog')
  controls.append(addLink)
  if (!finding.archivedAt) controls.append(button('Archive', () => archive([finding.id], actionScope)))
  if (finding.archivedAt) controls.append(
    button('Delete permanently', () => act(async () => {
      if (!confirm('Permanently delete this finding and its capture PNG, if any? Existing export folders will be kept.')) return
      try {
        applyState(await api.deleteArchivedFindings([finding.id], actionScope))
        status('Finding permanently deleted. Export folders were kept.')
      } catch (error) {
        applyState((await api.load()).state)
        throw error
      }
    })))
  if (!finding.archivedAt) {
    const edit = button('Edit note', () => openNote(finding, actionScope))
    edit.dataset.editNote = ''
    controls.append(edit)
  }
  if (findingStage(finding) === 'unsent' && !finding.archivedAt) controls.append(
    button('Delete', () => act(async () => { applyState(await api.deleteFinding(finding.id, actionScope)); status('Finding deleted.') })))
  return controls
}
function archive(ids?: string[], actionScope = scope): void {
  act(async () => {
    const next = ids ? await api.archiveFindings(ids, actionScope) : await api.archiveAllSent(actionScope)
    selected.clear()
    applyState(next)
    status('Findings archived. Screenshots and export folders were kept.')
  })
}
function send(kind: 'copy' | 'export'): void {
  if (sending) return
  const ids = selected.size ? [...selected] : undefined
  const actionScope = scope
  const scopeLabel = $('filter-scope').title
  sending = true
  renderBulk()
  act(async () => {
    try {
      const next = kind === 'copy' ? await api.copyForAgent(ids, actionScope) : await api.exportBatch(ids, actionScope)
      selected.clear()
      applyState(next)
      status(kind === 'copy'
        ? `Copied for agent · ${scopeLabel}. Markdown and screenshots are saved in the export folder; findings marked sent.`
        : `Batch exported · ${scopeLabel}. Markdown, JSON and PNGs are saved; findings marked sent.`)
    } finally { sending = false; renderBulk() }
  })
}
for (const id of ['workspace-switcher-button', 'zen-workspaces', 'workspace-switcher-hint']) {
  $(id).addEventListener('click', openSwitcher)
}
$('add-pane').addEventListener('click', openAddPane)
$('first-pane').addEventListener('click', () => state.panes.length ? openPaneChoice('go') : openAddPane())
const layoutMenu = $('layout-menu')
const withCurrent = (action: (id: string) => void): void => { if (state.tiling.current) action(state.tiling.current) }
const layoutAction = (label: string, action: () => void): HTMLButtonElement => button(label, () => { closeMenus(); action() })
layoutMenu.append(
  ...(['columns', 'grid', 'focus'] as const).map(layout => layoutAction(layout[0].toUpperCase() + layout.slice(1), () => usePreset(layout))),
  layoutAction('Split right', () => withCurrent(id => openSplit(id, 'right'))),
  layoutAction('Split below', () => withCurrent(id => openSplit(id, 'below'))),
  layoutAction('Equal sizes', () => changeTiles(tiling => ({ ...tiling, root: equalise(tiling.root) }))),
  ...directions.map(([direction, label]) => layoutAction(`Move ${label.toLowerCase()}`, () => withCurrent(id => movePane(id, direction)))),
  layoutAction('Swap with…', () => workspaceMode ? openPaneJump('swap') : withCurrent(id => openPaneChoice('swap', id))),
  layoutAction('Maximise / restore', () => withCurrent(id => changeTiles(tiling => maximise(tiling, id)))),
  layoutAction('Park', () => withCurrent(id => changeTiles(tiling => parkPane(tiling, id)))),
  layoutAction('Go to pane…', () => workspaceMode ? openPaneJump('go') : openPaneChoice('go')),
  layoutAction('Previous pane', goToPrevious)
)
for (const id of ['layout-menu-toggle', 'zen-layout']) {
  $(id).addEventListener('click', () => positionMenu(layoutMenu, $(id)))
  layoutMenu.addEventListener('toggle', () => $(id).setAttribute('aria-expanded', String(layoutMenu.matches(':popover-open'))))
}
$('restore-layout').addEventListener('click', () => withCurrent(id => changeTiles(tiling => maximise(tiling, id))))
$('tile-choice').addEventListener('close', () => { $('split-preview').hidden = true })
for (const close of document.querySelectorAll<HTMLButtonElement>('[data-close]')) {
  close.addEventListener('click', () => $<HTMLDialogElement>(close.dataset.close!).close())
}
$('toggle-findings').addEventListener('click', () => toggleChrome('sidebarHidden'))
$('toggle-topbar').addEventListener('click', () => toggleChrome('topBarHidden'))
$('toggle-toolbars').addEventListener('click', () => toggleChrome('toolbarsHidden'))
$('restore-topbar').addEventListener('click', () => toggleChrome('topBarHidden'))
$('collapse-findings').addEventListener('click', () => {
  if (state.chrome.zen) showZenFindings(false)
  else toggleChrome('sidebarHidden')
})
for (const id of ['toggle-zen', 'exit-zen']) $(id).addEventListener('click', () => { closeMenus(); toggleChrome('zen') })
$('toggle-keyboard-shortcuts').addEventListener('click', () => toggleChrome('keyboardShortcuts'))
$('toggle-workspace-shortcuts').addEventListener('click', () => { closeMenus(); toggleChrome('workspaceShortcuts') })
$('toggle-letter-picker').addEventListener('click', () => { closeMenus(); toggleChrome('pickByLetter') })
for (const id of ['workspace-badge', 'floating-badge']) {
  $(id).addEventListener('click', () => {
    if (workspaceMode) leaveWorkspace(state.tiling.current)
    else void run(async () => api.setWorkspaceMode(true))
  })
}
$('workspace-go').addEventListener('click', () => openPaneJump('go'))
$('workspace-help').addEventListener('click', openWorkspaceGuide)
$('workspace-type').addEventListener('click', () => leaveWorkspace(state.tiling.current))
$('workspace-letter-pick').addEventListener('click', startLetterPick)
$('letter-picker-mouse').addEventListener('click', switchToMousePicker)
$('letter-picker-cancel').addEventListener('click', () => endLetterPick())

const chordDialog = $<HTMLDialogElement>('workspace-chord-dialog')
const chordInput = $<HTMLInputElement>('workspace-chord-input')
const chordSave = $<HTMLButtonElement>('save-workspace-chord')
let chordDraft = ''
$('change-workspace-chord').addEventListener('click', () => act(async () => {
  closeMenus()
  chordDraft = state.chrome.workspaceChord
  chordInput.value = formatChord(chordDraft)
  $('workspace-chord-help').textContent = `Supported: ${workspaceChords.map(formatChord).join(', ')}. F6 is always a second way in.`
  $('workspace-chord-error').textContent = ''
  chordSave.disabled = false
  await api.recordWorkspaceChord(true)
  chordDialog.showModal()
  chordInput.focus()
}))
chordInput.addEventListener('keydown', event => {
  if (event.repeat || event.isComposing || ['Alt', 'Shift', 'Control', 'Meta', 'Tab', 'Escape'].includes(event.key)) return
  event.preventDefault()
  event.stopPropagation()
  const primary = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
  const chord = `${event.shiftKey ? 'Shift+' : ''}${event.key.toUpperCase()}`
  const accepted = primary && !event.altKey && validWorkspaceChord(chord)
  $('workspace-chord-error').textContent = accepted ? '' : 'This shortcut is reserved or unsupported. Try one of the chords listed above.'
  chordSave.disabled = !accepted
  if (accepted) { chordDraft = chord; chordInput.value = formatChord(chord) }
})
chordSave.addEventListener('click', () => act(async () => {
  applyState(await api.saveChrome({ ...state.chrome, workspaceChord: chordDraft }))
  chordDialog.close()
}))
chordDialog.addEventListener('close', () => void run(async () => api.recordWorkspaceChord(false)))
$('zen-open-findings').addEventListener('click', () => showZenFindings(!zenFindingsOpen))
$('expand-findings').addEventListener('click', () => toggleChrome('sidebarHidden'))
$('app-menu').addEventListener('beforetoggle', event => {
  if ((event as ToggleEvent).newState === 'open') positionMenu($('app-menu'), $('app-more'))
})
$('app-menu').addEventListener('toggle', () => $('app-more').setAttribute('aria-expanded', String($('app-menu').matches(':popover-open'))))
window.addEventListener('resize', closeMenus)
$('inline-note-keep').addEventListener('click', closeInlineNote)
$<HTMLFormElement>('inline-note-form').addEventListener('submit', event => saveNote(event, 'inline-note'))
$('inline-note').addEventListener('keydown', event => {
  if (event.isComposing) return
  if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeInlineNote() }
  else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey) {
    event.preventDefault()
    if (inlineNote?.shownResolution === undefined) $<HTMLFormElement>('inline-note-form').requestSubmit()
  }
})
function renderWorkspaceMode(): void {
  document.body.classList.toggle('workspace-mode', workspaceMode)
  $('workspace-hints').hidden = !workspaceMode || !!letterPickPane
  $('workspace-letter-pick').hidden = !state.chrome.pickByLetter
  $('letter-picker-hints').hidden = !workspaceMode || !letterPickPane
  const headerHidden = $('app-header').hidden
  for (const [id, hidden] of [['workspace-badge', headerHidden], ['floating-badge', !headerHidden]] as const) {
    const badge = $(id)
    badge.hidden = !state.chrome.workspaceShortcuts || hidden
    badge.querySelector('span')!.textContent = workspaceMode ? 'WORKSPACE' : 'PAGE'
    badge.querySelector('kbd')!.textContent = workspaceMode ? 'Esc' : formatChord(state.chrome.workspaceChord)
    badge.setAttribute('aria-label', workspaceMode ? 'Workspace mode: return to page' : 'Page mode: enter workspace mode')
    badge.setAttribute('aria-pressed', String(workspaceMode))
  }
}

function receiveWorkspaceMode(active: boolean, paneId?: string): void {
  if (active && !workspaceMode) modeOrigin = paneId ?? state.tiling.current
  if (!active && workspaceMode) {
    endLetterPick()
    for (const id of ['workspace-guide', 'pane-jump', 'tile-choice', 'workspace-url']) $<HTMLDialogElement>(id).close()
  }
  workspaceMode = active
  if (paneId) setCurrent(paneId)
  if (active) {
    closeMenus()
    if (!document.querySelector('dialog[open]')) workspace.focus({ preventScroll: true })
  }
  renderWorkspaceMode()
}

function leaveWorkspace(id: string | null): void {
  void run(async () => {
    await api.setWorkspaceMode(false)
    const target = id && state.panes.some(pane => pane.id === id) ? id : state.tiling.current
    if (target) goTo(target)
  })
}

const workspaceGuide = $<HTMLDialogElement>('workspace-guide')
function openWorkspaceGuide(): void {
  const chord = formatChord(state.chrome.workspaceChord)
  type GuideGroup = readonly [string, readonly (readonly [readonly string[], string])[]]
  const modes: GuideGroup = ['Modes', [
    [[chord, 'F6'], 'Enter workspace mode'], [[chord], 'Leave and send the chord to the page'],
    [['Enter', 'i'], 'Type in the current pane'], [['Esc'], 'Return to the page you left']
  ]]
  $('workspace-guide-sections').replaceChildren(...[...workspaceKeyGroups, modes].map(([heading, groupRows]) => {
    const rows: GuideGroup[1] = heading === 'Review' && state.chrome.pickByLetter
      ? [...groupRows, [['f', 'letter'], 'Pick an element by letter']]
      : groupRows
    const group = document.createElement('section')
    const title = document.createElement('h3')
    title.textContent = heading
    const list = document.createElement('dl')
    for (const [keys, description] of rows) {
      const term = document.createElement('dt')
      for (const key of keys) {
        const cap = document.createElement('kbd')
        cap.textContent = key
        term.append(cap)
      }
      const definition = document.createElement('dd')
      definition.textContent = description
      list.append(term, definition)
    }
    group.append(title, list)
    return group
  }))
  $('workspace-guide-footer').textContent = `Single keys act on panes only in workspace mode. Change ${chord} in More app options.`
  workspaceGuide.showModal()
}

function cycleWidth(id: string): void {
  const pane = state.panes.find(item => item.id === id)
  if (!pane) return
  const widths: Pane['width'][] = ['fill', 390, 768, 1280]
  updatePane(id, { width: widths[(widths.indexOf(pane.width) + 1) % widths.length] })
}

const urlDialog = $<HTMLDialogElement>('workspace-url')
const urlInput = $<HTMLInputElement>('workspace-url-input')
function openUrl(id: string): void {
  const view = views.get(id)
  if (!view) return
  urlPane = id
  urlInput.value = view.url.value
  urlDialog.showModal()
  urlInput.select()
}
$('workspace-url-form').addEventListener('submit', event => {
  event.preventDefault()
  const id = urlPane
  if (!id) { urlDialog.close(); return }
  void run(async () => {
    const url = pageUrl(urlInput.value)
    urlDialog.close()
    await navigatePane(id, url)
  })
})

function resizeCurrent(id: string, key: string): void {
  changeTiles((tiling, bounds) => {
    const { tiles, dividers } = projectTiles(tiling, bounds)
    const tile = tiles.get(id)
    if (!tile) return tiling
    const horizontal = key === '<' || key === '>'
    const axis = horizontal ? 'x' : 'y', size = horizontal ? 'width' : 'height'
    const cross = horizontal ? 'y' : 'x', span = horizontal ? 'height' : 'width'
    const candidates = dividers.filter(item =>
      item.axis === axis && item.min < item.max && item.box[cross] < tile[cross] + tile[span] && tile[cross] < item.box[cross] + item.box[span])
    const after = candidates.find(item => item.box[axis] === tile[axis] + tile[size])
    const divider = after ?? candidates.find(item => item.box[axis] + item.box[size] === tile[axis])
    if (!divider) return tiling
    const root = resizeTile(tiling.root, divider, (key === '>' || key === '+' ? 32 : -32) * (after ? 1 : -1))
    return root === tiling.root ? tiling : { ...tiling, root }
  })
}

function startLetterPick(): void {
  if (!workspaceMode || !state.chrome.pickByLetter) return
  if (inlineNote) { status('Save or dismiss the current note before picking again.'); return }
  const id = state.tiling.current
  const view = id ? views.get(id) : undefined
  if (!id || !view || view.pick.disabled || view.element.inert) { status('Focus a loaded pane first.'); return }
  if (letterPickPane) endLetterPick()
  if (view.pick.getAttribute('aria-pressed') === 'true') view.pick.click()
  letterPickPane = id
  workspace.focus({ preventScroll: true })
  renderWorkspaceMode()
  void run(() => view.webview.send('picker:hints', true, state.sensitivePaths))
}

function endLetterPick(notifyGuest = true): void {
  if (!letterPickPane) return
  const view = views.get(letterPickPane)
  letterPickPane = null
  if (notifyGuest && view) void run(() => view.webview.send('picker:hints', false))
  renderWorkspaceMode()
}

function switchToMousePicker(): void {
  const view = letterPickPane ? views.get(letterPickPane) : undefined
  endLetterPick()
  view?.pick.click()
}

function workspaceCommand(key: string): boolean {
  if (letterPickPane) {
    if (key === 'Escape') { endLetterPick(); return true }
    if (key === 'p') { switchToMousePicker(); return true }
    if (/^[a-z]$/.test(key)) {
      const view = views.get(letterPickPane)
      if (view) void run(() => view.webview.send('picker:hint-letter', key))
      return true
    }
    return false
  }
  const choice = paneJump.open ? paneJump : $<HTMLDialogElement>('tile-choice')
  if (choice.open) {
    const match = [...choice.querySelectorAll<HTMLButtonElement>('[data-choice-key]')].find(item => item.dataset.choiceKey === key)
    match?.click()
    return !!match
  }
  if (workspaceGuide.open && key === '?') { workspaceGuide.close(); return true }
  if (library.isOpen() || document.querySelector('dialog[open], .popup-menu:popover-open') || inlineNote) return false
  const id = state.tiling.current
  const view = id ? views.get(id) : undefined
  const directionKey = ['h', 'j', 'k', 'l'].indexOf(key.toLowerCase())
  const arrow = ['ArrowLeft', 'ArrowDown', 'ArrowUp', 'ArrowRight'].indexOf(key)
  if (directionKey >= 0 || arrow >= 0) {
    if (id) {
      const [direction] = directions[arrow >= 0 ? arrow : directionKey]
      if (directionKey >= 0 && key === key.toUpperCase()) movePane(id, direction)
      else changeTiles((tiling, bounds) => {
        const next = neighbour(projectTiles(tiling, bounds).tiles, tiling.current ?? id, direction)
        return next ? goToPane(tiling, next) : tiling
      })
    }
    return true
  }
  switch (key) {
    case 'Escape': leaveWorkspace(modeOrigin); break
    case 'i': case 'Enter': leaveWorkspace(id); break
    case ' ': openSwitcher(); break
    case 'g': openPaneJump('go'); break
    case 'x': if (id) openPaneJump('swap'); break
    case '`': goToPrevious(); break
    case 'v': case 's': if (id) openSplit(id, key === 'v' ? 'right' : 'below'); break
    case '<': case '>': case '-': case '+': if (id) resizeCurrent(id, key); break
    case '=': changeTiles(tiling => ({ ...tiling, root: equalise(tiling.root) })); break
    case 'z': if (id) changeTiles(tiling => maximise(tiling, id)); break
    case 'C': case 'G': case 'F': usePreset(key === 'C' ? 'columns' : key === 'G' ? 'grid' : 'focus'); break
    case 'a': openAddPane(); break
    case 'd': if (id) changeTiles(tiling => parkPane(tiling, id)); break
    case 'D': if (id) removePane(id); break
    case 'o': if (id) openUrl(id); break
    case 'r': view?.reload.click(); break
    case '[': view?.back.click(); break
    case ']': view?.forward.click(); break
    case 'w': if (id) cycleWidth(id); break
    case 'p': view?.pick.click(); break
    case 'f': startLetterPick(); break
    case 'n': openGeneralNote(id ?? undefined); break
    case 'e': if (state.chrome.zen) showZenFindings(!zenFindingsOpen); else toggleChrome('sidebarHidden'); break
    case 't': toggleChrome('toolbarsHidden'); break
    case 'Z': toggleChrome('zen'); break
    case '?': openWorkspaceGuide(); break
    default:
      if (!/^[1-9]$/.test(key)) return false
      if (state.panes[Number(key) - 1]) goTo(state.panes[Number(key) - 1].id, true)
  }
  return true
}

document.addEventListener('keydown', event => {
  // Main intercepts native shortcuts (including guest focus) and prevents their
  // keydown. This handles shell-only dispatch without handling that event twice.
  if (!state || httpAuth.open || event.defaultPrevented || event.repeat || event.isComposing) return
  if (event.key === 'Escape') {
    if (locating?.phase === 'prompt') { event.preventDefault(); cancelLocate(true); return }
    if (locating?.phase === 'matching') cancelLocate()
    else clearLocatedElement()
  }
  const editable = (event.target as Element).closest('input, textarea, select, [contenteditable=true]')
  if (workspaceMode && !event.altKey && !event.metaKey && !event.ctrlKey && !editable && workspaceCommand(event.key)) {
    event.preventDefault()
    return
  }
  if (event.key === 'Escape' && state.chrome.zen && !document.querySelector('dialog[open], .popup-menu:popover-open')) {
    event.preventDefault()
    if (inlineNote) closeInlineNote()
    else if (zenFindingsOpen) showZenFindings(false)
    else toggleChrome('zen')
    return
  }
  if (!state.chrome.keyboardShortcuts || !(event.metaKey || event.ctrlKey) || !event.shiftKey || event.altKey) return
  const key = chromeShortcuts[event.key.toLowerCase()]
  if (!key) return
  event.preventDefault()
  toggleChrome(key)
})
$('pane-form').addEventListener('submit', event => {
  event.preventDefault()
  const id = editingPane || crypto.randomUUID()
  const wasEditing = editingPane !== null
  const split = splitRequest
  const label = $<HTMLInputElement>('pane-label').value.trim()
  const url = $<HTMLInputElement>('pane-url').value
  const context = $<HTMLTextAreaElement>('pane-context').value
  const session = paneSession.value || null
  const sessionName = session ? undefined : paneSessionName.value.trim() || label || 'Unlabelled'
  const dialog = $<HTMLDialogElement>('pane-dialog')
  const submit = dialog.querySelector<HTMLButtonElement>('button.primary')!
  if (submit.disabled) return
  submit.disabled = true
  const error = $('pane-error')
  error.hidden = true
  act(async () => {
    const previous = state.panes.find(item => item.id === id)
    let startUrl: string
    try {
      startUrl = pageUrl(url)
      if (wasEditing && !previous) throw new Error('This pane has been removed.')
      const pane = { id, width: 'fill' as const, ...previous, session, label, startUrl, context }
      if (previous && previous.startUrl !== startUrl) delete pane.wakeUrl
      const bounds = workspaceBounds()
      const tiling = previous ? state.tiling : split
        ? checkedSplit(state.tiling, bounds, id, split.id, split.direction)
        : addTile(state.tiling, bounds, id)
      applyState(await api.savePanes(previous ? state.panes.map(item => item.id === id ? pane : item) : [...state.panes, pane],
        state.revision, tiling, sessionName))
    } catch (cause) {
      error.textContent = cause instanceof Error ? cause.message : 'Could not save the pane.'
      error.hidden = false
      return
    } finally { submit.disabled = false }
    dialog.close()
    status('Pane saved.')
    if (previous && previous.startUrl !== startUrl) await navigatePane(id, startUrl)
  })
})
$<HTMLFormElement>('note-form').addEventListener('submit', event => saveNote(event, 'note'))
$<HTMLDialogElement>('note-dialog').addEventListener('close', event => {
  if ((event.currentTarget as HTMLDialogElement).open) return
  const id = editingNote?.id
  editingNote = null
  if (id && document.activeElement === document.body) {
    const card = $('queue').querySelector<HTMLElement>(`article[data-finding-id="${CSS.escape(id)}"]`)
    card?.querySelector<HTMLElement>('[data-edit-note]')?.focus({ preventScroll: true })
  }
})
function openGeneralNote(id?: string): void {
  const pane = $<HTMLSelectElement>('general-pane')
  pane.replaceChildren(new Option('No pane', ''))
  for (const item of state.panes) pane.add(new Option(item.label, item.id))
  pane.value = id ?? ''
  $('general-heading').textContent = `General note · ${state.workspaces.find(item => item.id === state.activeWorkspaceId)!.name}`
  $<HTMLTextAreaElement>('general-text').value = ''
  $<HTMLDialogElement>('general-dialog').showModal()
  $<HTMLTextAreaElement>('general-text').focus()
}
$('general-note').addEventListener('click', () => openGeneralNote())
$('general-note-collapsed').addEventListener('click', () => openGeneralNote())
$('general-form').addEventListener('submit', event => {
  event.preventDefault()
  const note = $<HTMLTextAreaElement>('general-text').value
  const paneId = $<HTMLSelectElement>('general-pane').value || undefined
  act(async () => {
    applyState(await api.addGeneralNote(note, paneId))
    $<HTMLDialogElement>('general-dialog').close()
    status('General note saved to the current workspace.')
  })
})
$('sensitive').addEventListener('click', () => {
  closeMenus()
  $<HTMLTextAreaElement>('sensitive-paths').value = state.sensitivePaths.join('\n')
  $<HTMLDialogElement>('sensitive-dialog').showModal()
})
$('sensitive-form').addEventListener('submit', event => {
  event.preventDefault()
  const paths = $<HTMLTextAreaElement>('sensitive-paths').value.split('\n')
  act(async () => {
    applyState(await api.saveSensitivePaths(paths))
    $<HTMLDialogElement>('sensitive-dialog').close()
    status('Sensitive paths saved.')
  })
})
$('filter-tags').addEventListener('click', () => tagUI.openFilter($('filter-tags'), 'Filter findings by tag', () => tagFilter, setTagFilter))
$('manage-tags').addEventListener('click', () => tagUI.openManager())
for (const id of ['filter-pane', 'filter-archive', 'filter-status', 'filter-kind', 'filter-search', 'filter-sort', 'filter-needs-answer']) {
  $(id).addEventListener(id === 'filter-search' ? 'input' : 'change', renderQueue)
}
$('select-shown').addEventListener('click', () => { for (const finding of shownFindings()) selected.add(finding.id); renderQueue() })
$('clear-selection').addEventListener('click', () => { selected.clear(); renderQueue() })
$('archive-selection').addEventListener('click', () => archive([...selected]))
$('archive-all-sent').addEventListener('click', () => archive())
$('export').addEventListener('click', () => send('export'))
$('copy-agent').addEventListener('click', () => send('copy'))
$('copy-agent-collapsed').addEventListener('click', () => send('copy'))
$('zen-copy').addEventListener('click', () => send('copy'))
$('copy-path').addEventListener('click', () => act(async () => { await api.copyExportPath(); status('Export path copied.') }))
$('screenshot-full').addEventListener('error', () => status('Could not load the full-size screenshot.', true))
void run(async () => {
  const loaded = await api.load()
  guestPreload = loaded.guestPreload
  // Subscribe before mounting any guests; their start URLs can challenge immediately.
  let receivedAgentStatus = false
  const unsubscribe = api.onEvent(event => {
    if (event.kind === 'state') applyState(event.state)
    else if (event.kind === 'notice') status(event.message, true)
    else if (event.kind === 'toggleChrome') toggleChrome(event.key)
    else if (event.kind === 'workspaceMode') receiveWorkspaceMode(event.active, event.paneId)
    else if (event.kind === 'agents') { receivedAgentStatus = true; agents.receive(event.status) }
    else if (event.kind === 'httpAuth') showHttpAuth(event.challenge)
    else if (event.kind === 'httpAuthDismissed') { if (authId === event.id) finishHttpAuth(false, false) }
    else if (event.kind === 'newLinkSession') showNewLinkSession(event.paneId, event.url)
    else if (!httpAuth.open && workspaceMode) {
      if (event.key === 'Escape') clearLocatedElement()
      workspaceCommand(event.key)
    }
  })
  applyState(loaded.state)
  const { width, height } = workspaceBounds()
  await api.workspaceSize(width, height)
  window.addEventListener('beforeunload', unsubscribe, { once: true })
  status('Ready. Sign in inside each pane. HTTP authentication goes straight to Chromium and is not saved by Lookover.')
  document.body.setAttribute('aria-busy', 'false')
  void run(async () => {
    const agentStatus = await api.agentStatus()
    if (!receivedAgentStatus) agents.receive(agentStatus)
  })
})
