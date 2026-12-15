import { _electron, type ElectronApplication, type Locator, type Page } from 'playwright'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { Finding } from '../src/shared/model'
import { tileIds } from '../src/shared/tiling'
import { assertGuestIsolation, assertLocalRequests, listenForGuestPreferences, proofFixture, withSelfSignedFixture } from './e2e-boundaries'
import { assertReviewRelaunch, proveReview } from './e2e-review-proofs'
import { proveWorkspaces } from './e2e-workspaces'
import { proveWorkspaceFiles } from './e2e-workspace-files'
import { proveAgents } from './e2e-agents'
import { proveSessions } from './e2e-sessions'
import { proveLocate, relocateFixture, type RelocateVariant } from './e2e-relocate'
import { proveTags } from './e2e-tags'
import { proveLinks } from './e2e-links'
import { proveNavigator } from './e2e-navigator'
import { proveThreads } from './e2e-threads'

const userData = await mkdtemp(join(tmpdir(), 'review-e2e-'))
const authUser = 'reviewer'
const authPassword = 'synthetic-http-auth-password'
const wrongAuthPassword = 'synthetic-http-auth-rejected'
const authRealm = 'Review, <sample> & QA'
const authToken = Buffer.from(`${authUser}:${authPassword}`).toString('base64')
const authSecrets = [authPassword, wrongAuthPassword, authToken, Buffer.from(`${authUser}:${wrongAuthPassword}`).toString('base64')]
  .flatMap(value => [Buffer.from(value), Buffer.from(value, 'utf16le')])
let authChallenges = 0
let slowNavigationRequests = 0
let relocateVariant: RelocateVariant = 'initial'
const server = createServer((request, response) => {
  const url = new URL(request.url || '/', 'http://app.example.test')
  if (url.pathname === '/waiting') { slowNavigationRequests++; return }
  const isProtected = url.pathname === '/protected'
  if (isProtected && request.headers.authorization !== `Basic ${authToken}`) {
    authChallenges++
    response.writeHead(401, {
      'WWW-Authenticate': `Basic realm="${authRealm}"`, 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store'
    })
    response.end('<!doctype html><h1 id="role">auth-required</h1>'); return
  }
  const role = /(?:^|; )role=(admin|viewer)(?:;|$)/.exec(request.headers.cookie || '')?.[1] || 'anonymous'
  const loginRole = url.searchParams.get('as')
  if (url.pathname === '/login' && (loginRole === 'admin' || loginRole === 'viewer')) {
    response.writeHead(302, { 'Set-Cookie': `role=${loginRole}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400`, Location: '/' })
    response.end(); return
  }
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
  response.end(`<!doctype html><html><head><title>Role fixture</title>
    ${url.searchParams.has('inline-layout') ? '<style>@media (min-width: 360px) and (max-width: 420px) { #action { position: relative; top: 48px } }</style>' : ''}
    </head><body>
    <h1 id="role">${isProtected ? 'protected' : role}</h1>
    ${url.pathname === '/login' ? '<h2 id="login-title" aria-label="SYNTHETIC-ATTRIBUTE-SECRET">Login screen <code>SYNTHETIC-RECOVERY-CODE</code></h2>' : '<button id="action" style="margin:30px;padding:20px">Review action</button>'}
    <button id="edge-action" style="position:fixed;right:2px;bottom:2px">Edge action</button>
    <a id="new-pane" href="${isProtected ? '/protected' : '/linked'}" target="_blank">Open linked page</a>
    <output id="clicks">0</output>
    <script>window.clicks=0;document.querySelector('#action')?.addEventListener('click',()=>{document.querySelector('#clicks').textContent=String(++window.clicks)})</script>
    ${url.pathname.startsWith('/proof') ? proofFixture : ''}
    ${url.pathname === '/relocate' ? relocateFixture(relocateVariant) : ''}
    <div style="height:1800px" aria-hidden="true"></div>
    </body></html>`)
})
const listening = Promise.withResolvers<void>()
server.once('error', listening.reject)
server.listen(0, '127.0.0.1', listening.resolve)
await listening.promise
const address = server.address()
assert(address && typeof address !== 'string')
const { port } = address
const base = `http://app.example.test:${port}`
let application: ElectronApplication | undefined
let page!: Page
async function launch(data = userData, networkLog?: string): Promise<void> {
  application = await _electron.launch({
    args: [resolve('out/main/index.js'), '--host-resolver-rules=MAP app.example.test 127.0.0.1, MAP missing.example.invalid ~NOTFOUND', '--no-proxy-server',
      ...(networkLog ? [`--log-net-log=${networkLog}`] : [])],
    // The Playwright Electron loader disables Chromium background networking.
    // Use the stock binary directly for the launch whose requests we audit.
    ...(networkLog ? { executablePath: createRequire(import.meta.url)('electron') as string } : {}),
    env: { ...process.env, REVIEW_USER_DATA: data, ELECTRON_RENDERER_URL: '' },
    timeout: 20000
  })
  page = await application.firstWindow()
  await application.evaluate(({ BrowserWindow, screen }) => {
    const window = BrowserWindow.getAllWindows()[0]
    const display = screen.getDisplayMatching(window.getBounds())
    if (process.platform === 'darwin' && display.workAreaSize.height < 900) window.setSimpleFullScreen(true)
    window.setContentSize(1440, 900)
  })
  page.setDefaultTimeout(10000)
  await page.waitForFunction(() => innerWidth === 1440 && innerHeight === 900)
  try {
    await page.waitForFunction(() => document.body.getAttribute('aria-busy') === 'false')
  } catch (error) {
    throw new Error(`Shell initialization failed: ${await page.locator('#status').textContent()}`, { cause: error })
  }
}
async function addPaneAt(label: string, url: string): Promise<void> {
  const count = await page.locator('webview').count()
  await page.locator('#add-pane').click()
  await page.locator('#pane-label').fill(label)
  await page.locator('#pane-url').fill(url)
  await page.getByRole('button', { name: 'Save pane', exact: true }).click()
  await page.waitForFunction(expected => document.querySelectorAll('webview').length === expected, count + 1)
}
const addPane = (label: string, role: string) => addPaneAt(label, `${base}/login?as=${role}`)
async function guestIds(): Promise<number[]> {
  return page.locator('webview').evaluateAll(elements => elements.map(element => (element as Electron.WebviewTag).getWebContentsId()))
}
async function guestValue(id: number, script: string): Promise<unknown> {
  return application!.evaluate(({ webContents }, data) => webContents.fromId(data.id)!.executeJavaScript(data.script), { id, script })
}
async function waitRole(id: number, role: string): Promise<void> {
  const deadline = Date.now() + 10000
  while (Date.now() < deadline) {
    if (await guestValue(id, 'document.querySelector("#role")?.textContent').catch(() => null) === role) return
    await delay(50)
  }
  throw new Error(`Guest did not display ${role}`)
}
async function pointAtElement(index: number, selector: string, button?: 'left' | 'right'): Promise<void> {
  const id = (await guestIds())[index]
  const point = await guestValue(id, `(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)} })()`)
  assert(point && typeof point === 'object' && 'x' in point && 'y' in point)
  await application!.evaluate(({ webContents }, data) => {
    const guest = webContents.fromId(data.id)!
    guest.sendInputEvent({ type: 'mouseMove', x: data.x, y: data.y })
    if (data.button) {
      guest.sendInputEvent({ type: 'mouseDown', x: data.x, y: data.y, button: data.button, clickCount: 1 })
      guest.sendInputEvent({ type: 'mouseUp', x: data.x, y: data.y, button: data.button, clickCount: 1 })
    }
  }, { id, x: Number(point.x), y: Number(point.y), button })
}
const clickElement = (index: number, selector: string) => pointAtElement(index, selector, 'left')
async function pickElement(index: number, selector: string): Promise<void> {
  await page.locator('.pane').nth(index).getByRole('button', { name: 'Pick element', exact: true }).click()
  await clickElement(index, selector)
}
async function annotate(index: number, selector: string, note: string): Promise<void> {
  await pickElement(index, selector)
  await page.locator('#inline-note').waitFor({ state: 'visible' })
  await page.locator('#inline-note-text').fill(note)
  await page.locator('#inline-note-form').getByRole('button', { name: 'Save note', exact: true }).click()
  await page.locator('#inline-note').waitFor({ state: 'hidden' })
}

async function paneMenu(index: number, action: string): Promise<void> {
  const pane = page.locator('.pane').nth(index)
  await pane.locator('.pane-menu-toggle').click()
  await pane.getByRole('button', { name: action, exact: true }).click()
}

async function layoutMenu(action: string): Promise<void> {
  await page.locator('#layout-menu-toggle').click()
  await page.locator('#layout-menu').getByRole('button', { name: action, exact: true }).click()
}

const stateNow = () => page.evaluate(async () => (await window.review.load()).state)
const onScreen = () => page.locator('.pane:not(.minimized)')

async function assertParkedChip(chip: Locator, label: string): Promise<void> {
  await chip.waitFor()
  assert(await chip.locator('.parked-icon[aria-hidden="true"]').isVisible())
  assert.equal(await chip.innerText(), label)
  assert((await chip.getAttribute('title'))?.startsWith(`${label} · parked (click to restore)`))
  assert.equal(await chip.evaluate(element => getComputedStyle(element).borderStyle), 'dashed')
}

async function tilingScreenshot(name: string): Promise<void> {
  await page.screenshot({ path: join('/tmp/lookover-tiling', `${name}.png`), mask: [page.locator('#export-path')], maskColor: '#141d29' })
}

async function dragPane(source: number, target: number, x: number, y: number, screenshot?: string): Promise<void> {
  const handle = await page.locator('.pane').nth(source).locator('.pane-label').boundingBox()
  const tile = await page.locator('.pane').nth(target).boundingBox()
  assert(handle && tile)
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2)
  await page.mouse.down()
  await page.mouse.move(tile.x + tile.width * x, tile.y + tile.height * y, { steps: 6 })
  try {
    await page.locator('#drop-zones').waitFor({ state: 'visible', timeout: 2000 })
  } catch (error) {
    const dragging = await page.locator('body').evaluate(body => body.classList.contains('dragging-pane'))
    throw new Error(`No drop zones dragging pane ${source} onto pane ${target}; shell drag active: ${dragging}.`, { cause: error })
  }
  if (screenshot) await tilingScreenshot(screenshot)
  await page.mouse.up()
  await page.locator('#drop-zones').waitFor({ state: 'hidden' })
}

async function splitWith(index: number, direction: 'right' | 'below', parked: string, screenshot?: string): Promise<void> {
  await paneMenu(index, `Split ${direction}`)
  if (screenshot) await tilingScreenshot(screenshot)
  await page.locator('#tile-choice').getByRole('button', { name: `${parked} · parked`, exact: true }).click()
  await page.getByRole('button', { name: `Focus ${parked}`, exact: true }).waitFor()
}

async function guestAreaRatio(): Promise<number> {
  return page.locator('webview').evaluateAll(elements => {
    const area = elements.reduce((sum, element) => {
      const rect = element.getBoundingClientRect()
      if (rect.left < 0 || rect.top < 0 || rect.right > innerWidth || rect.bottom > innerHeight)
        throw new Error(`Guest outside content viewport: ${JSON.stringify(rect.toJSON())}`)
      return sum + rect.width * rect.height
    }, 0)
    return area / (innerWidth * innerHeight)
  })
}

async function guestChromeChord(id: number, key: string): Promise<void> {
  await application!.evaluate(({ webContents }, data) => {
    const guest = webContents.fromId(data.id)!
    guest.focus()
    const modifiers: ('meta' | 'control' | 'shift')[] = [data.mac ? 'meta' : 'control', 'shift']
    guest.sendInputEvent({ type: 'keyDown', keyCode: data.key, modifiers })
    guest.sendInputEvent({ type: 'keyUp', keyCode: data.key, modifiers })
  }, { id, key, mac: process.platform === 'darwin' })
}

const primaryModifier = process.platform === 'darwin' ? 'meta' : 'control'
async function nativeKey(key: string, modifiers: Electron.KeyboardInputEvent['modifiers'] = [], id?: number): Promise<void> {
  await application!.evaluate(({ webContents, BrowserWindow }, data) => {
    const contents = data.id === undefined ? BrowserWindow.getAllWindows()[0].webContents : webContents.fromId(data.id)!
    contents.sendInputEvent({ type: 'keyDown', keyCode: data.key, modifiers: data.modifiers })
    contents.sendInputEvent({ type: 'keyUp', keyCode: data.key, modifiers: data.modifiers })
  }, { id, key, modifiers })
}
const workspaceVisible = (active: boolean) => page.locator('#workspace-hints').waitFor({ state: active ? 'visible' : 'hidden' })
const waitCurrent = (id: string) => page.waitForFunction(id => window.review.load().then(({ state }) => state.tiling.current === id), id)
async function workspaceScreenshot(name: string): Promise<void> {
  await page.screenshot({ path: join('/tmp/lookover-tiling-2', `${name}.png`), mask: [page.locator('#export-path')], maskColor: '#141d29' })
}

async function fixtureScreenshot(name: string): Promise<void> {
  await page.screenshot({
    path: join('/tmp/lookover-slice5', `${name}.png`),
    mask: [page.locator('#export-path')],
    maskColor: '#141d29'
  })
}

async function setKeyboardShortcuts(enabled: boolean): Promise<void> {
  await page.locator('#app-more').click()
  await page.locator('#toggle-keyboard-shortcuts').click()
  await page.waitForFunction(value => document.getElementById('toggle-keyboard-shortcuts')?.getAttribute('aria-pressed') === String(value), enabled)
  if (await page.locator('#app-menu').isVisible()) await page.locator('#app-more').click()
}

async function exerciseShortcuts(id: number, focus: 'shell' | 'guest'): Promise<void> {
  const modifier = process.platform === 'darwin' ? 'Meta' : 'Control'
  const originalIds = await guestIds()
  await guestValue(originalIds[0], 'window.markerForChrome = "admin-still-here"')
  for (const [key, field] of [['F', 'sidebarHidden'], ['T', 'topBarHidden'], ['B', 'toolbarsHidden']] as const) {
    for (const hidden of [true, false]) {
      if (focus === 'shell') {
        await page.locator(field === 'topBarHidden' && !hidden ? '#restore-topbar' : '#add-pane').focus()
        await page.keyboard.press(`${modifier}+Shift+${key}`)
      } else await guestChromeChord(id, key)
      await page.waitForFunction(({ field, hidden }) => window.review.load().then(({ state }) => state.chrome[field] === hidden), { field, hidden })
      assert.deepEqual(await guestIds(), originalIds)
      assert.equal(await guestValue(originalIds[0], 'window.markerForChrome'), 'admin-still-here')
      assert.equal(await guestValue(id, 'window.markerForHide'), 'still-here')
    }
  }
}

async function proveExistingFixture(): Promise<void> {
  const proofData = join(userData, 'proofs')
  const networkLog = join(userData, 'requests.json')
  const proofOrigin = `http://127.0.0.1:${port}`
  await launch(proofData, networkLog)
  await listenForGuestPreferences(application!)
  await addPaneAt('Boundary fixture', `${proofOrigin}/proof`)
  const [proofGuest] = await guestIds()
  await waitRole(proofGuest, 'anonymous')
  await assertGuestIsolation(application!, page, await guestValue(proofGuest, 'window.fixtureReady'))
  await proveReview({
    app: application!, page, origin: proofOrigin, data: proofData,
    guest: script => guestValue(proofGuest, script),
    pointer: (selector, button) => pointAtElement(0, selector, button),
    annotate: (selector, note) => annotate(0, selector, note),
    menu: action => paneMenu(0, action)
  })
  await application!.close(); application = undefined
  await assertLocalRequests(networkLog, proofOrigin, proofData)
  await launch(proofData)
  await assertReviewRelaunch(page, proofOrigin)
  await withSelfSignedFixture(proofData, async url => {
    const input = page.getByRole('textbox', { name: 'Page URL' })
    await input.fill(url)
    await input.press('Enter')
    await page.waitForFunction(() => document.getElementById('status')?.textContent?.includes('ERR_CERT_AUTHORITY_INVALID'))
  })
  await application!.close(); application = undefined

  await launch()
  await addPane('Admin', 'admin')
  await addPane('Viewer', 'viewer')
  let ids = await guestIds()
  await waitRole(ids[0], 'admin'); await waitRole(ids[1], 'viewer')
  assert.equal(await page.evaluate(async ({ admin, viewer }) => {
    const pane = (await window.review.load()).state.panes[0]
    try { await window.review.associateGuest(pane.id, viewer); return false } catch (error) {
      if (!(error instanceof Error) || !error.message.includes('Guest does not belong to this pane')) return false
      await window.review.associateGuest(pane.id, admin)
      return true
    }
  }, { admin: ids[0], viewer: ids[1] }), true)
  console.log('PASS shell cannot associate a guest from a different pane partition')
  assert.deepEqual((await stateNow()).workspaces[0].sessions.map(session => session.colour), ['#82bdff', '#ffb37a'])
  const openRatio = await guestAreaRatio()
  assert(await page.locator('.selection-actions').evaluate(element => {
    const row = element.getBoundingClientRect()
    const controls = [...element.children].map(child => child.getBoundingClientRect())
    const center = controls[0].top + controls[0].height / 2
    return controls.every(control => control.left >= row.left && control.right <= row.right && Math.abs(control.top + control.height / 2 - center) < 1)
  }), 'Selection and archive actions must fit on one line')
  await page.locator('#collapse-findings').click()
  await page.locator('#findings-collapsed').waitFor({ state: 'visible' })
  const collapsedRatio = await guestAreaRatio()
  console.log(`Guest area ratios: open=${openRatio.toFixed(4)} collapsed=${collapsedRatio.toFixed(4)}`)
  assert(openRatio >= 0.68 && collapsedRatio >= 0.83)
  await page.locator('#expand-findings').click()
  await page.locator('#findings-sidebar').waitFor({ state: 'visible' })
  console.log('PASS two isolated panes logged in as admin and viewer')
  const pick = page.locator('.pane').first().getByRole('button', { name: 'Pick element', exact: true })
  const cancel = page.locator('.pane').first().getByRole('button', { name: 'Cancel picking', exact: true })
  await pick.click()
  await cancel.waitFor()
  await pointAtElement(0, '#action')
  await page.waitForFunction(async () => await (document.querySelector('webview') as Electron.WebviewTag)
    .executeJavaScript(`[...document.documentElement.children].some(node =>
      getComputedStyle(node).borderTopColor === 'rgb(237, 75, 22)' &&
      node.getBoundingClientRect().width === document.querySelector('#action').getBoundingClientRect().width)`))
  console.log('PASS Pick hover outlines the element under the pointer in orange')
  await cancel.click()
  await pick.waitFor()
  await clickElement(0, '#action')
  assert.equal(await guestValue(ids[0], 'window.clicks'), 1)
  await pick.click()
  await cancel.waitFor()
  await nativeKey('Escape', [], ids[0])
  await pick.waitFor()
  await clickElement(0, '#action')
  assert.equal(await guestValue(ids[0], 'window.clicks'), 2)
  assert.equal((await stateNow()).findings.length, 0)
  assert(!await page.locator('#inline-note').isVisible())
  await guestValue(ids[0], 'window.clicks = 0')
  console.log('PASS Cancel and guest Escape leave Pick mode without recording a finding')
  await annotate(0, '#action', 'Admin action needs clearer copy')
  await annotate(1, '#action', 'Viewer should not have this action')
  assert.equal(await guestValue(ids[0], 'window.clicks'), 0)
  assert.equal(await guestValue(ids[1], 'window.clicks'), 0)
  console.log('PASS pick-mode clicks annotate without triggering page handlers')
  await addPane('Approver', 'admin')
  const approverId = (await guestIds())[2]
  await waitRole(approverId, 'admin')
  assert.equal((await stateNow()).workspaces[0].sessions[2].colour, '#c9b3ff')
  await page.locator('.pane').nth(2).getByLabel('Viewport width').selectOption('390')
  await page.waitForFunction(async () => await (document.querySelectorAll('webview')[2] as Electron.WebviewTag).executeJavaScript('window.innerWidth') === 390)
  for (const label of await page.locator('.pane-label').all()) assert(await label.isVisible(), 'Each unfocused pane toolbar keeps its role label')
  await mkdir('/tmp/rg-slice4', { recursive: true })
  await page.screenshot({ path: '/tmp/rg-slice4/rail-open.png' })
  await page.locator('#collapse-findings').click()
  await page.locator('#findings-collapsed').waitFor({ state: 'visible' })
  await page.screenshot({ path: '/tmp/rg-slice4/rail-collapsed.png' })
  await page.locator('#expand-findings').click()
  await page.locator('#findings-sidebar').waitFor({ state: 'visible' })
  const removedPane = (await stateNow()).panes[2]
  await guestValue(approverId, 'localStorage.setItem("fixture-marker", "stored-before-removal")')
  await paneMenu(2, 'Note on this pane')
  await page.locator('#general-text').fill('Finding retained after pane removal')
  await page.getByRole('button', { name: 'Save general note', exact: true }).click()
  await page.locator('#general-dialog').waitFor({ state: 'hidden' })
  const retainedFinding = (await stateNow()).findings.at(-1)!
  assert.equal(retainedFinding.paneId, removedPane.id)
  page.once('dialog', dialog => dialog.accept())
  await paneMenu(2, 'Remove')
  await page.waitForFunction(() => document.querySelectorAll('webview').length === 2)
  assert.deepEqual(await guestIds(), ids)
  assert(!(await stateNow()).panes.some(pane => pane.id === removedPane.id))
  assert.deepEqual((await stateNow()).findings.find(finding => finding.id === retainedFinding.id), retainedFinding)
  assert.equal(await application!.evaluate(async ({ BrowserWindow }, { partition, url }) => {
    // Reopen the actual Chromium partition, which no remaining pane uses.
    const probe = new BrowserWindow({ show: false, webPreferences: { partition, sandbox: true } })
    try {
      await probe.loadURL(url)
      return await probe.webContents.executeJavaScript('localStorage.getItem("fixture-marker")')
    } finally { probe.destroy() }
  }, { partition: `persist:${removedPane.session}`, url: base }), 'stored-before-removal')
  const retainedCard = page.locator(`.finding[data-finding-id="${retainedFinding.id}"]`)
  await retainedCard.getByRole('button', { name: 'Delete', exact: true }).click()
  await retainedCard.waitFor({ state: 'hidden' })
  console.log('PASS removing a pane preserves its saved finding and Chromium site data')

  const beforeFailure = await page.evaluate(async () => (await window.review.load()).state)
  const storedBeforeFailure = await readFile(join(userData, 'state.json'), 'utf8')
  await mkdir(join(userData, 'state.json.tmp'))
  const failedWrites = await page.evaluate(async () => {
    const before = (await window.review.load()).state
    const operations = [
      () => window.review.savePanes([...before.panes, { id: 'failed-pane', label: 'Failed pane', startUrl: before.panes[0].startUrl,
        session: null, width: 'fill', context: '' }], before.revision, undefined, 'Failed session'),
      () => window.review.saveSensitivePaths([...before.sensitivePaths, '/injected-sensitive']),
      () => window.review.editFinding(before.findings[0].id, 'Injected failed note'),
      () => window.review.deleteFinding(before.findings[0].id),
      () => window.review.saveTiling(before.tiling, before.revision),
      () => window.review.copyForAgent(),
      () => window.review.exportBatch()
    ]
    const rejected: boolean[] = []
    for (const operation of operations) {
      try { await operation(); rejected.push(false) } catch { rejected.push(true) }
    }
    return { rejected, state: (await window.review.load()).state }
  })
  assert(failedWrites.rejected.every(Boolean) && failedWrites.rejected.length === 7)
  assert.deepEqual(failedWrites.state, beforeFailure)
  assert.equal(await readFile(join(userData, 'state.json'), 'utf8'), storedBeforeFailure)
  assert((await application!.evaluate(({ clipboard }) => clipboard.readText())).includes('Admin action needs clearer copy'))
  console.log('PASS failed copy state write leaves clipboard populated and findings unsent')
  await pickElement(0, '#action')
  await page.waitForFunction(() => document.getElementById('status')?.textContent?.includes('EISDIR'))
  assert.deepEqual(await page.evaluate(async () => (await window.review.load()).state), beforeFailure)
  assert.equal(await readFile(join(userData, 'state.json'), 'utf8'), storedBeforeFailure)
  await rm(join(userData, 'state.json.tmp'), { recursive: true })
  console.log('PASS injected state-write failures preserve memory, disk and pending exports for every mutation')

  await application!.evaluate(({ webContents }, id) => {
    const guest = webContents.fromId(id)!
    const originalCapture = guest.capturePage.bind(guest)
    guest.capturePage = async (...args: Parameters<typeof guest.capturePage>) => {
      guest.capturePage = originalCapture
      const blocked = await guest.executeJavaScript(`['wheel', 'touchmove'].every(type =>
        !window.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }))) &&
        !window.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageDown', bubbles: true, cancelable: true }))`)
      if (!blocked) throw new Error('Capture must block scroll input')
      const image = await originalCapture(...args)
      await guest.executeJavaScript('window.scrollBy(0, 80)')
      return image
    }
  }, ids[0])
  await pickElement(0, '#action')
  await page.waitForFunction(() => document.getElementById('status')?.textContent?.includes('Page layout changed during capture'))
  assert.deepEqual(await page.evaluate(async () => (await window.review.load()).state), beforeFailure)
  await guestValue(ids[0], 'window.scrollTo(0, 0)')
  console.log('PASS capture blocks wheel/touch/keyboard scrolling and rejects programmatic geometry changes')

  await page.locator('.pane').nth(0).getByRole('button', { name: 'Pick element', exact: true }).click()
  await guestValue(ids[0], 'history.pushState(null, "", "#navigation-check")')
  await page.locator('.pane').nth(0).getByRole('button', { name: 'Pick element', exact: true }).waitFor()
  await clickElement(0, '#action')
  assert.equal(await guestValue(ids[0], 'window.clicks'), 1)
  assert.equal(await page.locator('#count').textContent(), '2')
  assert.equal(await page.locator('#inline-note').isVisible(), false)
  console.log('PASS in-page navigation clears guest pick mode as well as the shell button')
  await application!.close(); application = undefined
  await launch()
  ids = await guestIds()
  await waitRole(ids[0], 'admin'); await waitRole(ids[1], 'viewer')
  assert.equal(await page.locator('#count').textContent(), '2')
  console.log('PASS both role sessions, panes and pending findings survive relaunch')
  const firstPane = page.locator('.pane').nth(0)
  await firstPane.getByRole('textbox', { name: 'Page URL' }).fill(`${base}/login?reset_token=SYNTHETIC-RESET-TOKEN#SYNTHETIC-FRAGMENT`)
  await firstPane.getByRole('textbox', { name: 'Page URL' }).press('Enter')
  await page.waitForFunction(() => new URL((document.querySelector('webview') as Electron.WebviewTag).getURL()).pathname === '/login')
  await annotate(0, '#login-title', 'Sensitive login finding')
  await page.locator('#export').click()
  await page.waitForFunction(() => document.getElementById('count')?.textContent === '0')
  const folder = await page.locator('#export-path').textContent()
  assert(folder && folder.startsWith(join(userData, 'exports')))
  const exported = JSON.parse(await readFile(join(folder, 'findings.json'), 'utf8')) as { findings: Finding[] }
  assert.equal(exported.findings.length, 3)
  assert.deepEqual(exported.findings.map(finding => finding.role), ['Admin', 'Viewer', 'Admin'])
  assert(exported.findings.every(finding => finding.kind === 'element'))
  const elements = exported.findings.filter(finding => finding.kind === 'element')
  assert.deepEqual(elements.slice(0, 2).map(finding => finding.selector), ['#action', '#action'])
  assert(elements.every(finding => finding.exportedAt && finding.note && finding.url.startsWith(base)))
  for (const finding of elements.slice(0, 2)) {
    const png: Buffer = await readFile(join(folder, finding.screenshot))
    assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
    assert(png.length > 100)
    const outlined = await application!.evaluate(({ nativeImage }, data) => {
      const image = nativeImage.createFromPath(data.path)
      const { width, height } = image.getSize()
      const bitmap = image.toBitmap()
      const x = Math.floor((data.bbox.x + data.bbox.width / 2) * width / data.viewport.width)
      const y = Math.floor((data.bbox.y + 1) * height / data.viewport.height)
      const offset = (y * width + x) * 4
      return bitmap[offset] === 22 && bitmap[offset + 1] === 75 && bitmap[offset + 2] === 237
    }, { path: join(folder, finding.screenshot), bbox: finding.bbox, viewport: finding.viewport })
    assert(outlined, 'Screenshot outline must match the stored element bbox')
  }
  assert.equal(elements[2].screenshot, 'skipped: sensitive path')
  assert.equal(elements[2].url, `${base}/login`)
  assert.equal(Object.hasOwn(elements[2], 'text'), false)
  assert.equal(Object.hasOwn(elements[2], 'attrs'), false)
  assert.equal((await readdir(folder)).filter(name => name.endsWith('.png')).length, 2)
  const markdown = await readFile(join(folder, 'findings.md'), 'utf8')
  assert(markdown.includes('Admin action needs clearer copy') && markdown.includes('Viewer should not have this action') && markdown.includes('skipped: sensitive path'))
  for (const output of [await readFile(join(userData, 'state.json'), 'utf8'), JSON.stringify(exported), markdown]) {
    for (const secret of ['SYNTHETIC-RECOVERY', 'SYNTHETIC-RESET', 'SYNTHETIC-FRAGMENT', 'SYNTHETIC-ATTRIBUTE'])
      assert(!output.includes(secret), 'Sensitive metadata must not reach state or export')
  }
  await page.locator('#copy-path').click()
  assert.equal(await application!.evaluate(({ clipboard }) => clipboard.readText()), folder)
  console.log('PASS export contains role-labelled JSON/Markdown, two outlined PNGs, sensitive-path skip and working copy-path')

  // The second slice starts with a fresh pair of unsent findings.
  const context = 'Admin role, Example Org workspace'
  await paneMenu(0, 'Edit')
  await page.locator('#pane-context').fill(context)
  await page.getByRole('button', { name: 'Save pane', exact: true }).click()
  await page.waitForFunction(value => window.review.load().then(({ state }) => state.panes[0].context === value), context)
  const paneState = await page.evaluate(async value => {
    const state = (await window.review.load()).state
    const next = await window.review.savePanes(state.panes.map((pane, index) => ({ ...pane, context: index === 0 ? value : 'Viewer role context' })), state.revision)
    let staleRejected = false
    try { await window.review.savePanes(state.panes, state.revision) } catch { staleRejected = true }
    if (!staleRejected) throw new Error('Stale pane writes must not overwrite newer state')
    return next
  }, context)
  await page.locator('#general-note').click()
  await page.locator('#general-text').fill('General note without page data')
  await page.getByRole('button', { name: 'Save general note', exact: true }).click()
  await page.locator('#general-dialog').waitFor({ state: 'hidden' })
  await annotate(1, '#action', 'Fresh viewer issue')
  await page.waitForFunction(() => document.getElementById('count')?.textContent === '2')
  const fresh = (await page.evaluate(async () => (await window.review.load()).state)).findings
  const general = fresh.find(item => item.note === 'General note without page data')!
  const element = fresh.find(item => item.note === 'Fresh viewer issue')!
  assert.equal(general.kind, 'general')
  for (const field of ['url', 'selector', 'screenshot']) assert.equal(Object.hasOwn(general, field), false)
  assert.equal(element.kind, 'element')
  if (element.kind !== 'element') throw new Error('Expected element finding')
  const card = page.locator('.finding').filter({ hasText: 'Fresh viewer issue' })
  await card.getByRole('button', { name: 'Edit note', exact: true }).click()
  await page.locator('#note-dialog').waitFor({ state: 'visible' })
  assert.equal(await page.locator('#note-text').inputValue(), 'Fresh viewer issue')
  await page.locator('#note-form').getByRole('button', { name: 'Save note', exact: true }).click()
  await page.locator('#note-dialog').waitFor({ state: 'hidden' })
  const thumbnail = card.locator('img')
  await thumbnail.waitFor({ state: 'visible' })
  await page.waitForFunction(() => Array.from(document.querySelectorAll('.finding img')).some(image => (image as HTMLImageElement).complete && (image as HTMLImageElement).naturalWidth > 0))
  await thumbnail.click()
  await page.locator('#screenshot-dialog').waitFor({ state: 'visible' })
  await page.waitForFunction(() => ((document.getElementById('screenshot-full') as HTMLImageElement | null)?.naturalWidth ?? 0) > 0)
  await page.getByRole('button', { name: 'Close screenshot' }).click()
  await card.getByRole('button', { name: 'Copy', exact: true }).click()
  const singleClipboard = await application!.evaluate(({ clipboard }) => clipboard.readText())
  assert(singleClipboard.includes(join(userData, 'captures', element.screenshot)))
  assert.equal((await page.evaluate(async () => (await window.review.load()).state)).findings.find(item => item.id === element.id)?.exportedAt, undefined)

  await page.locator('#filter-status').selectOption('unsent')
  await page.locator('#filter-kind').selectOption('general')
  await page.locator('#filter-search').fill('without page')
  assert.equal(await page.locator('.finding').count(), 1)
  const allPanes = await page.locator('#filter-pane option').first().getAttribute('value')
  assert.notEqual(allPanes, null)
  await page.locator('#filter-pane').selectOption(paneState.panes[1].id)
  assert.equal(await page.locator('.finding').count(), 0)
  await page.locator('#filter-pane').selectOption(allPanes!)
  await page.locator('#filter-kind').selectOption('all')
  await page.locator('#filter-search').fill('')
  assert.equal(await page.locator('#copy-agent').textContent(), 'Copy for agent (2)')
  assert.equal(await page.locator('#export').textContent(), 'Export (2)')
  assert.match((await page.locator('#copy-agent').getAttribute('title'))!, /all unsent active findings/)
  await page.locator('#select-shown').click()
  assert.equal(await page.locator('.finding input:checked').count(), 2)
  await page.locator('#clear-selection').click()
  assert.equal(await page.locator('.finding input:checked').count(), 0)
  await card.getByRole('checkbox').check()
  assert.equal(await page.locator('#copy-agent').textContent(), 'Copy for agent (1)')
  assert.equal(await page.locator('#export').textContent(), 'Export (1)')
  assert.match((await page.locator('#copy-agent').getAttribute('title'))!, /selected findings/)
  console.log('PASS both hand-off buttons show send counts and Copy explains default and selected scope')
  await page.locator('#copy-agent').click()
  await page.waitForFunction(id => window.review.load().then(({ state }) => !!state.findings.find(item => item.id === id)?.exportedAt), element.id)
  const clipboard = await application!.evaluate(({ clipboard }) => clipboard.readText())
  const afterCopy = (await page.evaluate(async () => (await window.review.load()).state))
  assert.equal(afterCopy.findings.find(item => item.id === general.id)?.exportedAt, undefined)
  assert(clipboard.includes('Fresh viewer issue') && !clipboard.includes('General note without page data'))
  assert(afterCopy.lastExport)
  const copiedExport = JSON.parse(await readFile(join(afterCopy.lastExport, 'findings.json'), 'utf8')) as { findings: Finding[] }
  assert.deepEqual(copiedExport.findings.map(item => item.id), [element.id])
  const pngPaths = (await readdir(afterCopy.lastExport)).filter(name => name.endsWith('.png'))
  assert.equal(pngPaths.length, 1)
  assert(clipboard.includes(join(afterCopy.lastExport, pngPaths[0])))
  assert.equal((await readFile(join(afterCopy.lastExport, pngPaths[0]))).subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  await page.locator('#export').click()
  await page.waitForFunction(id => window.review.load().then(({ state }) => !!state.findings.find(item => item.id === id)?.exportedAt), general.id)
  const generalExport = (await page.evaluate(async () => (await window.review.load()).state)).lastExport!
  const generalJson = JSON.parse(await readFile(join(generalExport, 'findings.json'), 'utf8')) as { findings: Finding[] }
  assert.deepEqual(generalJson.findings.map(item => item.id), [general.id])
  assert.equal(generalJson.findings[0].kind, 'general')
  await page.locator('#filter-status').selectOption('sent')
  await card.getByRole('checkbox').check()
  await page.locator('#export').click()
  await page.waitForFunction(({ id, previous }) => window.review.load().then(({ state }) =>
    state.findings.find(item => item.id === id)?.exportedAt !== previous),
  { id: element.id, previous: afterCopy.findings.find(item => item.id === element.id)!.exportedAt })
  const resent = (await page.evaluate(async () => (await window.review.load()).state))
  const resentJson = JSON.parse(await readFile(join(resent.lastExport!, 'findings.json'), 'utf8')) as { findings: Finding[] }
  assert.deepEqual(resentJson.findings.map(item => item.id), [element.id])

  // Copy an existing finding after changing its pane context: sending uses live context.
  await page.evaluate(id => window.review.copyFinding(id), paneState.findings[0].id)
  assert((await application!.evaluate(({ clipboard }) => clipboard.readText())).includes(context))
  await page.locator('.pane').nth(1).getByLabel('Viewport width').selectOption('390')
  await page.waitForFunction(() => (document.querySelectorAll('webview')[1] as Electron.WebviewTag)?.getWebContentsId() > 0)
  await page.waitForFunction(async () => (await window.review.load()).state.panes[1].width === 390)
  const viewerId = (await guestIds())[1]
  await page.waitForFunction(async () => await (document.querySelectorAll('webview')[1] as Electron.WebviewTag).executeJavaScript('window.innerWidth') === 390)
  const viewerUrlInput = page.locator('.pane').nth(1).getByLabel('Page URL')
  await viewerUrlInput.blur()
  const unfocusedWidth = (await viewerUrlInput.boundingBox())!.width
  assert(unfocusedWidth >= 120, `Unfocused URL width ${unfocusedWidth} must be at least 120px`)
  await viewerUrlInput.focus()
  const focusedWidth = (await viewerUrlInput.boundingBox())!.width
  assert(focusedWidth > unfocusedWidth, `Focused URL width ${focusedWidth} must exceed ${unfocusedWidth}`)
  assert.equal(await guestValue(viewerId, 'window.innerWidth'), 390)
  const leftBefore = (await page.locator('.pane').first().boundingBox())!.width
  const gap = await page.locator('.pane-gap').first().boundingBox()
  assert(gap)
  await page.mouse.move(gap.x + gap.width / 2, gap.y + gap.height / 2)
  await page.mouse.down()
  await page.mouse.move(gap.x + gap.width / 2 + 24, gap.y + gap.height / 2, { steps: 3 })
  await page.mouse.up()
  await page.waitForFunction(width => document.querySelector('.pane')!.getBoundingClientRect().width === width, leftBefore + 24)
  await page.waitForFunction(() => window.review.load().then(({ state }) => state.tiling.root && 'ratio' in state.tiling.root && state.tiling.root.ratio > .5))
  assert.deepEqual((await stateNow()).panes.map(pane => pane.width), ['fill', 390])
  assert.equal(await guestValue(viewerId, 'window.innerWidth'), 390)
  await guestValue(viewerId, 'window.markerForHide = "still-here"; window.scrollTo(0, 400)')
  const viewerUrl = await guestValue(viewerId, 'location.href')
  const viewerScroll = await guestValue(viewerId, 'window.scrollY')
  await paneMenu(1, 'Edit')
  await page.locator('#pane-context').fill('Viewer role context, edited')
  assert(await page.locator('#pane-session').isDisabled(), 'Edit must not offer a live session move')
  await page.getByRole('button', { name: 'Save pane', exact: true }).click()
  await page.waitForFunction(() => window.review.load().then(({ state }) => state.panes[1].context === 'Viewer role context, edited'))
  assert.equal((await guestIds())[1], viewerId)
  assert.equal(await guestValue(viewerId, 'window.markerForHide'), 'still-here')
  const adminPane = page.locator('.pane').first()
  const toolbarContext = adminPane.locator('.pane-context')
  await toolbarContext.hover()
  assert.equal(await toolbarContext.getAttribute('title'), context)
  assert(await toolbarContext.evaluate(element =>
    element.scrollWidth > element.clientWidth && getComputedStyle(element).textOverflow === 'ellipsis'))
  const divider = page.locator('.pane-gap').first()
  await divider.press('Shift+ArrowLeft')
  await divider.press('Shift+ArrowLeft')
  await toolbarContext.waitFor({ state: 'hidden' })
  await adminPane.locator('.pane-menu-toggle').click()
  const menuContext = adminPane.locator('.menu-context')
  await menuContext.waitFor()
  assert.equal(await menuContext.textContent(), context)
  await adminPane.locator('.pane-menu-toggle').click()
  await divider.press('Shift+ArrowRight')
  await divider.press('Shift+ArrowRight')
  await page.waitForFunction(width => document.querySelector('.pane')!.getBoundingClientRect().width === width, leftBefore + 24)
  console.log('PASS pane context truncates in the toolbar and is complete on hover and in the narrow menu')
  await paneMenu(1, 'Park')
  await page.getByRole('button', { name: 'Restore Viewer' }).click()
  assert.equal((await guestIds())[1], viewerId)
  assert.equal(await guestValue(viewerId, 'window.markerForHide'), 'still-here')
  assert.equal(await guestValue(viewerId, 'location.href'), viewerUrl)
  assert.equal(await guestValue(viewerId, 'window.scrollY'), viewerScroll)

  const chromeWithoutShortcuts = (await page.evaluate(async () => (await window.review.load()).state)).chrome
  assert.equal(chromeWithoutShortcuts.keyboardShortcuts, false)
  await guestValue(viewerId, `window.fixtureChords = []; document.addEventListener('keydown', event => {
    if (event.shiftKey && (event.metaKey || event.ctrlKey)) window.fixtureChords.push(event.key.toLowerCase())
  })`)
  for (const key of ['F', 'T', 'B', 'Enter']) await guestChromeChord(viewerId, key)
  await page.waitForFunction(async () => (await (document.querySelectorAll('webview')[1] as Electron.WebviewTag).executeJavaScript('window.fixtureChords.length')) === 4)
  assert.deepEqual(await guestValue(viewerId, 'window.fixtureChords'), ['f', 't', 'b', 'enter'])
  assert.deepEqual((await page.evaluate(async () => (await window.review.load()).state)).chrome, chromeWithoutShortcuts)
  await mkdir('/tmp/lookover-slice5', { recursive: true })
  await page.locator('#app-more').click()
  assert.equal(await page.locator('#toggle-zen').getAttribute('title'), null)
  assert.equal(await page.locator('#toggle-findings').getAttribute('title'), null)
  assert.equal(await page.locator('#keyboard-shortcut-state').textContent(), 'Off')
  await fixtureScreenshot('keyboard-shortcuts-off')
  await page.locator('#toggle-zen').click()
  await page.locator('#exit-zen').click()
  await page.locator('#app-header').waitFor({ state: 'visible' })
  assert.deepEqual((await page.evaluate(async () => (await window.review.load()).state)).chrome, chromeWithoutShortcuts)
  await setKeyboardShortcuts(true)
  assert.equal(await page.locator('#toggle-findings').getAttribute('title'), 'Cmd/Ctrl+Shift+F')
  await page.locator('#app-more').click()
  await fixtureScreenshot('keyboard-shortcuts-on')
  await page.locator('#app-more').click()
  console.log('PASS global chords reach the guest by default; opt-in, hints and mouse-only zen work')
  await exerciseShortcuts(viewerId, 'shell')
  await exerciseShortcuts(viewerId, 'guest')
  await page.locator('#app-more').click()
  await page.locator('#toggle-topbar').click()
  await page.locator('#restore-topbar').click()
  assert.equal((await guestIds())[1], viewerId)
  assert.equal(await guestValue(viewerId, 'window.markerForHide'), 'still-here')

  // target=_blank and the native-menu handler share role session and insert after source.
  await guestValue(viewerId, 'window.scrollTo(0, 0)')
  await clickElement(1, '#new-pane')
  await page.waitForFunction(() => document.querySelectorAll('webview').length === 3)
  let linked = (await page.evaluate(async () => (await window.review.load()).state)).panes
  assert.equal(linked[2].label, 'Viewer 2')
  assert.equal(linked[2].session, linked[1].session)
  assert.equal(linked[2].context, linked[1].context)
  await waitRole((await guestIds())[2], 'viewer')
  await page.evaluate(({ id, url }) => window.review.openLink(id, url, 'pane'), { id: linked[1].id, url: `${base}/menu` })
  linked = (await page.evaluate(async () => (await window.review.load()).state)).panes
  assert.equal(linked[2].label, 'Viewer 3')
  assert.equal(linked[2].session, linked[1].session)
  assert.equal(linked[2].context, linked[1].context)
  assert.equal(linked[3].label, 'Viewer 2')
  const rejected = await page.evaluate(async ({ id }) => {
    try { await window.review.openLink(id, 'javascript:alert(1)', 'external'); return false } catch { return true }
  }, { id: linked[1].id })
  assert(rejected)

  await paneMenu(1, 'Park')
  await page.getByRole('button', { name: 'Hide findings' }).click()
  await application!.close(); application = undefined
  await launch()
  const restored = (await page.evaluate(async () => (await window.review.load()).state))
  assert.equal(restored.panes[0].context, context)
  assert(!tileIds(restored.tiling.root).includes(restored.panes[1].id))
  assert.equal(restored.panes[1].width, 390)
  assert.equal(restored.chrome.sidebarHidden, true)
  assert(restored.findings.some(item => item.id === general.id && item.kind === 'general'))
  await page.getByRole('button', { name: 'Restore Viewer' }).click()
  await page.waitForFunction(async () => await (document.querySelectorAll('webview')[1] as Electron.WebviewTag).executeJavaScript('window.innerWidth') === 390)
  console.log('PASS slice two copy, general notes, previews, filters, viewport, chrome, linked panes and persistence')
  await page.locator('#expand-findings').click()
  for (const note of ['Selected export note', 'Unselected export note']) {
    await page.locator('#general-note').click()
    await page.locator('#general-text').fill(note)
    await page.getByRole('button', { name: 'Save general note', exact: true }).click()
    await page.locator('#general-dialog').waitFor({ state: 'hidden' })
  }
  await page.locator('#filter-status').selectOption('unsent')
  await page.locator('.finding').filter({ has: page.getByText('Selected export note', { exact: true }) }).getByRole('checkbox').check()
  await page.locator('#export').click()
  await page.waitForFunction(() => window.review.load().then(({ state }) => !!state.findings.find(item => item.note === 'Selected export note')?.exportedAt))
  const selective = (await page.evaluate(async () => (await window.review.load()).state))
  assert.equal(selective.findings.find(item => item.note === 'Unselected export note')?.exportedAt, undefined)
  const selectiveJson = JSON.parse(await readFile(join(selective.lastExport!, 'findings.json'), 'utf8')) as { findings: Finding[] }
  assert.deepEqual(selectiveJson.findings.map(item => item.note), ['Selected export note'])
  const unsentId = selective.findings.find(finding => finding.note === 'Unselected export note')!.id
  const beforeArchiveAll = await readFile(join(userData, 'state.json'), 'utf8')
  await mkdir(join(userData, 'state.json.tmp'))
  assert(await page.evaluate(async () => {
    try { await window.review.archiveAllSent(); return false } catch { return true }
  }))
  assert.deepEqual((await page.evaluate(async () => (await window.review.load()).state)), selective)
  assert.equal(await readFile(join(userData, 'state.json'), 'utf8'), beforeArchiveAll)
  await rm(join(userData, 'state.json.tmp'), { recursive: true })
  await page.locator('#archive-all-sent').click()
  await page.waitForFunction(() => (document.getElementById('archive-all-sent') as HTMLButtonElement).disabled)
  const archived = await page.evaluate(async () => (await window.review.load()).state)
  assert(archived.findings.filter(finding => finding.exportedAt).every(finding => finding.archivedAt))
  assert.equal(archived.findings.find(finding => finding.id === unsentId)?.archivedAt, undefined)
  assert.equal(await page.locator('.finding').count(), 1)
  assert.equal(await page.locator('#count').textContent(), '1')
  const capturePath = join(userData, 'captures', element.screenshot)
  const retainedCapture = await readFile(capturePath)

  const archivedStateFile = await readFile(join(userData, 'state.json'), 'utf8')
  await mkdir(join(userData, 'state.json.tmp'))
  const archiveFailures = await page.evaluate(async ({ unsentId, archivedId }) => {
    const operations = [
      () => window.review.archiveFindings([unsentId]),
      () => window.review.restoreFindings([archivedId]),
      () => window.review.deleteArchivedFindings([archivedId])
    ]
    const rejected: boolean[] = []
    for (const operation of operations) {
      try { await operation(); rejected.push(false) } catch { rejected.push(true) }
    }
    return { rejected, state: (await window.review.load()).state }
  }, { unsentId, archivedId: element.id })
  assert.deepEqual(archiveFailures.rejected, [true, true, true])
  assert.deepEqual(archiveFailures.state, archived)
  assert.equal(await readFile(join(userData, 'state.json'), 'utf8'), archivedStateFile)
  assert((await readFile(capturePath)).equals(retainedCapture))
  await rm(join(userData, 'state.json.tmp'), { recursive: true })
  const archiveValidation = await page.evaluate(async ({ activeId, archivedId }) => {
    const unknown = '00000000-0000-4000-8000-000000000000'
    const operations = [window.review.archiveFindings, window.review.restoreFindings, window.review.deleteArchivedFindings]
    const rejected: boolean[] = []
    for (const operation of operations) {
      for (const ids of [[], [unknown], [archivedId, unknown], [archivedId, archivedId], ['../../state.json']]) {
        try { await operation(ids); rejected.push(false) } catch { rejected.push(true) }
      }
    }
    try { await window.review.deleteArchivedFindings([activeId]); rejected.push(false) } catch { rejected.push(true) }
    return { rejected, state: (await window.review.load()).state }
  }, { activeId: unsentId, archivedId: element.id })
  assert(archiveValidation.rejected.every(Boolean))
  assert.deepEqual(archiveValidation.state, archived)
  console.log('PASS archive-all-sent preserves unsent notes; archive/restore/delete validate IDs and preserve state/PNGs on failed writes')

  await page.locator('#filter-archive').selectOption('archived')
  await page.locator('#filter-status').selectOption('all')
  const archivedCard = page.locator(`.finding[data-finding-id="${element.id}"]`)
  assert((await archivedCard.textContent())?.includes('Archived '))
  const originalSentAt = archived.findings.find(finding => finding.id === element.id)!.exportedAt
  await archivedCard.getByRole('checkbox').check()
  await archivedCard.getByRole('button', { name: 'Restore', exact: true }).click()
  await archivedCard.waitFor({ state: 'hidden' })
  assert.equal(await page.locator('#selection-count').textContent(), '0 selected')
  const restoredFinding = (await page.evaluate(async () => (await window.review.load()).state)).findings.find(finding => finding.id === element.id)!
  assert.equal(restoredFinding.archivedAt, undefined)
  assert.equal(restoredFinding.exportedAt, originalSentAt)
  await page.locator('#filter-archive').selectOption('active')
  await archivedCard.getByRole('button', { name: 'Archive', exact: true }).click()
  await archivedCard.waitFor({ state: 'hidden' })
  await page.locator('#general-note').click()
  await page.locator('#general-text').fill('Archived draft excluded from default sending')
  await page.getByRole('button', { name: 'Save general note', exact: true }).click()
  await page.locator('#general-dialog').waitFor({ state: 'hidden' })
  const draft = (await page.evaluate(async () => (await window.review.load()).state)).findings.find(finding => finding.note === 'Archived draft excluded from default sending')!
  const draftCard = page.locator(`.finding[data-finding-id="${draft.id}"]`)
  await draftCard.getByRole('checkbox').check()
  await page.locator('#archive-selection').click()
  await draftCard.waitFor({ state: 'hidden' })
  assert.equal(await page.locator('#selection-count').textContent(), '0 selected')
  console.log('PASS archive and restore clear the selection even when a selected card leaves the view')
  assert.equal(await page.locator('#count').textContent(), '1')
  await page.locator('#copy-agent').click()
  await page.waitForFunction(() => document.getElementById('count')?.textContent === '0')
  const defaultCopied = await page.evaluate(async () => (await window.review.load()).state)
  const defaultJson = JSON.parse(await readFile(join(defaultCopied.lastExport!, 'findings.json'), 'utf8')) as { findings: Finding[] }
  assert.deepEqual(defaultJson.findings.map(finding => finding.id), [unsentId])
  const defaultClipboard = await application!.evaluate(({ clipboard }) => clipboard.readText())
  assert(defaultClipboard.includes('Unselected export note'))
  assert(!defaultClipboard.includes(draft.note) && !defaultClipboard.includes(element.note))
  assert.equal(defaultCopied.findings.find(finding => finding.id === draft.id)?.exportedAt, undefined)
  assert(defaultCopied.findings.find(finding => finding.id === draft.id)?.archivedAt)
  await page.locator('#filter-archive').selectOption('all')
  assert.equal(await page.locator('.finding').count(), defaultCopied.findings.length)
  await page.locator('#filter-archive').selectOption('archived')
  await draftCard.getByRole('checkbox').check()
  await page.locator('#copy-agent').click()
  await page.waitForFunction(id => window.review.load().then(({ state }) => !!state.findings.find(finding => finding.id === id)?.exportedAt), draft.id)
  const explicitCopied = await page.evaluate(async () => (await window.review.load()).state)
  assert(explicitCopied.findings.find(finding => finding.id === draft.id)?.archivedAt)
  const explicitJson = JSON.parse(await readFile(join(explicitCopied.lastExport!, 'findings.json'), 'utf8')) as { findings: Finding[] }
  assert.deepEqual(explicitJson.findings.map(finding => finding.id), [draft.id])
  assert((await application!.evaluate(({ clipboard }) => clipboard.readText())).includes(draft.note))
  console.log('PASS card/selection archive, restore round-trip, all views and active-only default copy with explicit archived sends')

  const exportFolders = (await readdir(join(userData, 'exports'))).sort()
  const preservedExportJson = await readFile(join(afterCopy.lastExport!, 'findings.json'), 'utf8')
  const preservedExportPng = await readFile(join(afterCopy.lastExport!, pngPaths[0]))
  page.once('dialog', dialog => dialog.accept())
  await archivedCard.getByRole('button', { name: 'Delete permanently', exact: true }).click()
  await archivedCard.waitFor({ state: 'hidden' })
  const afterDelete = await page.evaluate(async () => (await window.review.load()).state)
  assert(!afterDelete.findings.some(finding => finding.id === element.id))
  await assert.rejects(readFile(capturePath), { code: 'ENOENT' })
  assert.deepEqual((await readdir(join(userData, 'exports'))).sort(), exportFolders)
  assert.equal(await readFile(join(afterCopy.lastExport!, 'findings.json'), 'utf8'), preservedExportJson)
  assert((await readFile(join(afterCopy.lastExport!, pngPaths[0]))).equals(preservedExportPng))
  const archivedBeforeRelaunch = afterDelete.findings.filter(finding => finding.archivedAt).map(finding => [finding.id, finding.archivedAt])
  await application!.close(); application = undefined
  await launch()
  assert.equal(await page.locator('#filter-archive').inputValue(), 'active')
  const archiveRelaunch = await page.evaluate(async () => (await window.review.load()).state)
  assert.deepEqual(archiveRelaunch.findings.filter(finding => finding.archivedAt).map(finding => [finding.id, finding.archivedAt]), archivedBeforeRelaunch)
  assert.equal(await page.locator('.finding').count(), archiveRelaunch.findings.filter(finding => !finding.archivedAt).length)
  assert(!archiveRelaunch.findings.some(finding => finding.id === element.id))
  await page.locator('#filter-archive').selectOption('archived')
  const relaunchedDraft = page.locator(`.finding[data-finding-id="${draft.id}"]`)
  await relaunchedDraft.waitFor()
  assert((await relaunchedDraft.textContent())?.includes('Archived '))
  console.log('PASS permanent delete removes capture PNG but preserves exports; archive state survives relaunch with Active as default')
  // Inline notes stay adjacent to the selected element in the clipped, live guest.
  await page.locator('#filter-archive').selectOption('active')
  await setKeyboardShortcuts(false)
  await layoutMenu('Grid')
  await page.waitForFunction(() => document.querySelectorAll('.pane:not(.minimized)').length === 4)
  for (const index of [2, 3]) await page.locator('.pane').nth(index).getByLabel('Viewport width').selectOption('fill')
  await page.waitForFunction(() => window.review.load().then(({ state }) => state.panes.slice(2).every(pane => pane.width === 'fill')))
  const proofPane = page.locator('.pane').nth(0)
  await proofPane.getByRole('textbox', { name: 'Page URL' }).fill(`${base}/?inline-layout`)
  await proofPane.getByRole('textbox', { name: 'Page URL' }).press('Enter')
  const proofIds = await guestIds()
  await waitRole(proofIds[0], 'admin')
  await page.waitForFunction(async () => await (document.querySelector('webview') as Electron.WebviewTag).executeJavaScript('location.search === "?inline-layout" && !!document.querySelector("#action")'))
  await proofPane.getByLabel('Viewport width').selectOption('fill')
  await pickElement(0, '#action')
  const inline = page.locator('#inline-note')
  await inline.waitFor({ state: 'visible' })
  const regularFinding = await inline.getAttribute('data-finding-id')
  assert(regularFinding)
  assert.equal(await inline.getAttribute('data-pane-id'), (await page.evaluate(async () => (await window.review.load()).state)).panes[0].id)
  const assertInlineAdjacent = async (selector: string): Promise<void> => {
    await page.waitForFunction(async selector => {
      const webview = document.querySelector('webview') as Electron.WebviewTag
      const container = webview.parentElement!
      const pane = webview.getBoundingClientRect()
      const clip = container.getBoundingClientRect()
      const note = document.getElementById('inline-note')!.getBoundingClientRect()
      const target = await webview.executeJavaScript(`document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect().toJSON()`)
      const x = pane.left + webview.clientLeft
      const y = pane.top + webview.clientTop
      const left = Math.max(clip.left, x)
      const top = Math.max(clip.top, y)
      const right = Math.min(clip.left + container.clientWidth, x + webview.clientWidth)
      const bottom = Math.min(clip.top + container.clientHeight, y + webview.clientHeight)
      const dx = Math.max(note.left - (x + target.right), x + target.left - note.right)
      const dy = Math.max(note.top - (y + target.bottom), y + target.top - note.bottom)
      return note.width > 0 && note.height > 0 &&
        note.left >= left - 1 && note.top >= top - 1 && note.right <= right + 1 && note.bottom <= bottom + 1 &&
        (dx >= 0 || dy >= 0) && Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) <= 16
    }, selector, { timeout: 2000 })
  }
  await assertInlineAdjacent('#action')
  const fillTargetY = await guestValue(proofIds[0], 'document.querySelector("#action").getBoundingClientRect().y')
  await fixtureScreenshot('inline-note')
  await page.locator('#inline-note-text').fill('Inline shortcut proof')
  const notePaneWidth = (await proofPane.boundingBox())!.width
  await page.locator('#collapse-findings').click()
  await page.waitForFunction(width => document.querySelector('.pane')!.getBoundingClientRect().width > width, notePaneWidth)
  assert.equal(await page.locator('#inline-note-text').inputValue(), 'Inline shortcut proof')
  await assertInlineAdjacent('#action')
  await page.locator('#expand-findings').click()
  await page.locator('#findings-sidebar').waitFor({ state: 'visible' })
  await proofPane.getByLabel('Viewport width').selectOption('390')
  await page.waitForFunction(async y => await (document.querySelector('webview') as Electron.WebviewTag).executeJavaScript(
    `innerWidth === 390 && document.querySelector('#action').getBoundingClientRect().y === ${y}`),
    Number(fillTargetY) + 48, { timeout: 2000 })
  assert.equal(await inline.getAttribute('data-finding-id'), regularFinding)
  await assertInlineAdjacent('#action')
  await fixtureScreenshot('inline-note-390')
  await proofPane.getByLabel('Viewport width').selectOption('768')
  await page.waitForFunction(async () => await (document.querySelector('webview') as Electron.WebviewTag).executeJavaScript('innerWidth === 768'))
  const panePage = proofPane.locator('.pane-page')
  assert.equal(await panePage.evaluate(box => { box.scrollLeft = 32; return box.scrollLeft }), 32)
  await assertInlineAdjacent('#action')
  await guestValue(proofIds[0], 'scrollTo(0, 60)')
  assert.equal(await guestValue(proofIds[0], 'scrollY'), 60)
  await assertInlineAdjacent('#action')
  await guestValue(proofIds[0], 'scrollTo(0, 0)')
  await panePage.evaluate(box => { box.scrollLeft = 0 })
  await proofPane.getByLabel('Viewport width').selectOption('390')
  await page.waitForFunction(async () => await (document.querySelector('webview') as Electron.WebviewTag).executeJavaScript('innerWidth === 390'))
  for (const index of [3, 2]) {
    const parked = (await stateNow()).panes[index].label
    await paneMenu(index, 'Park')
    await page.getByRole('button', { name: `Restore ${parked}`, exact: true }).waitFor()
  }
  await splitWith(0, 'below', 'Viewer 3')
  assert.deepEqual(await guestIds(), proofIds)
  assert.equal(await inline.getAttribute('data-finding-id'), regularFinding)
  await assertInlineAdjacent('#action')
  await page.getByRole('button', { name: 'Restore Viewer 2', exact: true }).click()
  await page.getByRole('button', { name: 'Focus Viewer 2', exact: true }).waitFor()
  console.log('PASS inline note stays adjacent through a live tile split')
  assert.equal(await page.locator('#inline-note-text').inputValue(), 'Inline shortcut proof')
  await page.locator('#inline-note-text').focus()
  await page.keyboard.press(`${process.platform === 'darwin' ? 'Meta' : 'Control'}+Enter`)
  await inline.waitFor({ state: 'hidden' })
  await page.waitForFunction(id => window.review.load().then(({ state }) => state.findings.find(finding => finding.id === id)?.note === 'Inline shortcut proof'), regularFinding)
  await pickElement(0, '#edge-action')
  await inline.waitFor({ state: 'visible' })
  const keptFinding = await inline.getAttribute('data-finding-id')
  assert(keptFinding && keptFinding !== regularFinding)
  await assertInlineAdjacent('#edge-action')
  await page.locator('#inline-note-keep').click()
  await inline.waitFor({ state: 'hidden' })
  assert.equal((await page.evaluate(async id => (await window.review.load()).state.findings.find(finding => finding.id === id), keptFinding))?.note, '')
  await pickElement(0, '#action')
  await inline.waitFor({ state: 'visible' })
  const escapedFinding = await inline.getAttribute('data-finding-id')
  assert(escapedFinding && escapedFinding !== keptFinding)
  await page.locator('#inline-note-text').fill('Discard this draft')
  await page.keyboard.press('Escape')
  await inline.waitFor({ state: 'hidden' })
  assert.equal((await page.evaluate(async id => (await window.review.load()).state.findings.find(finding => finding.id === id), escapedFinding))?.note, '')
  await proofPane.getByLabel('Viewport width').selectOption('fill')
  await setKeyboardShortcuts(true)

  // Zen shortcut respects the guest/shell Escape boundary and existing chrome preferences.
  const chromeBeforeZen = (await page.evaluate(async () => (await window.review.load()).state)).chrome
  await guestValue(proofIds[0], `window.escapeSeen = false; document.addEventListener('keydown', event => { if (event.key === 'Escape') window.escapeSeen = true })`)
  await guestChromeChord(proofIds[0], 'Enter')
  await page.waitForFunction(() => document.body.classList.contains('zen'))
  await page.waitForFunction(() => window.review.load().then(({ state }) => state.chrome.zen))
  for (const selector of ['.zen-pill', '#zen-count', '#zen-copy', '#zen-open-findings', '#exit-zen']) assert(await page.locator(selector).first().isVisible())
  await application!.evaluate(({ webContents }, id) => {
    const guest = webContents.fromId(id)!
    guest.focus()
    guest.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' })
    guest.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' })
  }, proofIds[0])
  await page.waitForFunction(async () => await (document.querySelector('webview') as Electron.WebviewTag).executeJavaScript('window.escapeSeen') === true)
  assert(await page.locator('body').evaluate(element => element.classList.contains('zen')))
  const zenGuestBounds = await page.locator('webview').first().boundingBox()
  await page.locator('#zen-open-findings').click()
  await page.locator('#findings-sidebar').waitFor({ state: 'visible' })
  assert.deepEqual(await page.locator('webview').first().boundingBox(), zenGuestBounds, 'Zen rail must overlay without resizing guests')
  await page.locator('#collapse-findings').click()
  await fixtureScreenshot('zen')
  await page.locator('#exit-zen').focus()
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => !document.body.classList.contains('zen'))
  await page.waitForFunction(() => window.review.load().then(({ state }) => !state.chrome.zen))
  const chromeAfterZen = (await page.evaluate(async () => (await window.review.load()).state)).chrome
  assert.deepEqual({ ...chromeAfterZen, zen: false }, { ...chromeBeforeZen, zen: false })

  console.log('PASS inline note adjacency at Fill and 390px after live reflow and scrolling; zen controls and guest Escape')

  await mkdir('/tmp/lookover-tiling', { recursive: true })
  const layoutIds = await guestIds()
  await waitRole(layoutIds[0], 'admin')
  for (const id of layoutIds.slice(1)) await waitRole(id, 'viewer')
  for (const [index, id] of layoutIds.entries()) await guestValue(id, `window.layoutMarker = ${JSON.stringify(`original-${index}`)}`)
  const assertLiveGuests = async (): Promise<void> => {
    assert.deepEqual(await guestIds(), layoutIds)
    for (const [index, id] of layoutIds.entries()) assert.equal(await guestValue(id, 'window.layoutMarker'), `original-${index}`)
  }
  const bounds = async (index: number) => (await page.locator('.pane').nth(index).boundingBox())!
  const IDs = (await stateNow()).panes.map(pane => pane.id)
  await layoutMenu('Grid')
  await page.waitForFunction(() => document.querySelectorAll('.pane:not(.minimized)').length === 4)
  assert.equal((await bounds(0)).y, (await bounds(1)).y)
  assert((await bounds(2)).y > (await bounds(0)).y)
  const viewerBox = (await page.locator('webview').nth(1).boundingBox())!
  assert.equal(viewerBox.width, 390)
  assert(viewerBox.x > (await bounds(1)).x + 5, 'The 390px guest has gutters in its wider tile')
  await tilingScreenshot('01-page-mode')
  const viewerChip = page.locator('#pane-chips').getByRole('button', { name: 'Focus Viewer 2', exact: true })
  const tiledChipWidth = (await viewerChip.boundingBox())!.width
  await layoutMenu('Columns')
  const parkedChip = page.locator('#pane-chips').getByRole('button', { name: 'Restore Viewer 2', exact: true })
  await assertParkedChip(parkedChip, 'Viewer 2')
  const parkedChipWidth = (await parkedChip.boundingBox())!.width
  assert(parkedChipWidth <= tiledChipWidth + 2, `Parked chip (${parkedChipWidth}px) should fit within 2px of the tiled chip (${tiledChipWidth}px)`)
  assert.equal(await onScreen().count(), 3)
  await layoutMenu('Grid')
  await viewerChip.waitFor()
  assert.equal(await onScreen().count(), 4)
  await layoutMenu('Focus')
  await page.locator('#restore-layout').waitFor()
  assert.equal(await onScreen().count(), 1)
  await layoutMenu('Grid')
  await page.locator('#restore-layout').waitFor({ state: 'hidden' })
  await assertLiveGuests()

  for (const index of [3, 2, 1]) {
    const label = (await stateNow()).panes[index].label
    await paneMenu(index, 'Park')
    await page.getByRole('button', { name: `Restore ${label}`, exact: true }).waitFor()
  }
  await splitWith(0, 'right', 'Viewer', '02-split-prompt')
  assert((await bounds(1)).x > (await bounds(0)).x)
  await splitWith(0, 'below', 'Viewer 3')
  assert((await bounds(2)).y > (await bounds(0)).y)
  await paneMenu(0, 'Split below')
  await page.locator('#split-error').getByText('Can’t split Admin.', { exact: true }).waitFor()
  assert(!(await page.locator('#tile-choice').isVisible()))
  assert.equal(await onScreen().count(), 3)
  await tilingScreenshot('05-refused-split')
  await paneMenu(0, 'Move down')
  await page.waitForFunction(() => document.querySelectorAll('.pane')[0].getBoundingClientRect().top > document.querySelectorAll('.pane')[2].getBoundingClientRect().top)
  const topHeight = (await bounds(2)).height
  await page.getByRole('separator', { name: 'Resize tiles vertically' }).press('ArrowDown')
  await page.waitForFunction(height => document.querySelectorAll('.pane')[2].getBoundingClientRect().height === height, topHeight + 10)
  await layoutMenu('Equal sizes')
  await page.waitForFunction(height => document.querySelectorAll('.pane')[2].getBoundingClientRect().height === height, topHeight)
  await paneMenu(0, 'Maximise / restore')
  await page.locator('#restore-layout').waitFor()
  assert.equal(await onScreen().count(), 1)
  assert(await page.locator('webview').evaluateAll(views => views.every((view, index) => {
    const box = view.getBoundingClientRect()
    return box.width > 0 && box.height > 0 && (index === 0 ? box.left >= 0 : box.right < 0)
  })), 'Parked guests keep positive dimensions offscreen')
  await tilingScreenshot('04-maximised')
  const restoreLayout = page.getByRole('button', { name: 'Restore tiled layout', exact: true })
  await page.locator('#app-header #restore-layout + #layout-menu-toggle').waitFor()
  assert.equal(await page.locator('#workspace #restore-layout').count(), 0)
  const restoreIcon = restoreLayout.locator('.restore-layout-map')
  assert.equal(await restoreIcon.locator('span').count(), 3)
  assert.equal(await restoreIcon.locator('.current').count(), 1)
  assert.equal(await restoreLayout.locator('.restore-layout-label').isVisible(), true)
  await page.screenshot({ path: '/tmp/lookover-basic-auth/restore-layout-appbar.png',
    mask: [page.locator('#export-path')], maskColor: '#141d29' })
  await application!.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1.5) })
  await restoreLayout.locator('.restore-layout-label').waitFor({ state: 'hidden' })
  assert(await restoreIcon.isVisible())
  await application!.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1) })
  await restoreLayout.locator('.restore-layout-label').waitFor({ state: 'visible' })
  await restoreLayout.click()
  await page.locator('#restore-layout').waitFor({ state: 'hidden' })
  assert.equal(await onScreen().count(), 3)
  await layoutMenu('Go to pane…')
  await page.locator('#tile-choice').getByRole('button', { name: 'Viewer 2 · parked', exact: true }).click()
  await page.getByRole('button', { name: 'Focus Viewer 2', exact: true }).waitFor()
  await paneMenu(3, 'Park')
  await page.getByRole('button', { name: 'Restore Viewer 2', exact: true }).waitFor()
  await assertLiveGuests()
  console.log('PASS mouse split, move, resize, maximise and restore, minimum refusal, and parking keep live guests')

  const priorViewer = await bounds(1)
  const priorTop = await bounds(2)
  await dragPane(1, 2, .5, .5, '06-mouse-drop-zones')
  await page.waitForFunction(x => document.querySelectorAll('.pane')[1].getBoundingClientRect().x === x, priorTop.x)
  assert.deepEqual(await bounds(2), priorViewer)
  await dragPane(2, 1, .95, .5)
  await page.waitForFunction(() => {
    const [admin, viewer, linked] = [...document.querySelectorAll('.pane')].map(pane => pane.getBoundingClientRect())
    return viewer.y === linked.y && linked.x > viewer.x && admin.y > viewer.y
  })
  await assertLiveGuests()
  console.log('PASS toolbar drag swaps at the middle and splits at the edge without replacing guests')

  await paneMenu(0, 'Maximise / restore')
  await page.locator('#restore-layout').waitFor()
  await page.locator('#app-more').click()
  await page.locator('#toggle-zen').click()
  await page.waitForFunction(() => window.review.load().then(({ state }) => state.chrome.zen))
  const custom = await stateNow()
  assert.equal(custom.tiling.maximised, IDs[0])
  assert(!tileIds(custom.tiling.root).includes(IDs[3]))
  await application!.close(); application = undefined
  await launch()
  assert.deepEqual((await stateNow()).tiling, custom.tiling)
  assert.deepEqual((await stateNow()).chrome, custom.chrome)
  assert.equal(await onScreen().count(), 1)
  const zenChip = page.locator('#focus-strip').getByRole('button', { name: 'Restore Viewer 2', exact: true })
  await assertParkedChip(zenChip, 'Viewer 2')
  console.log('PASS parked chips show a compact icon instead of text in the app bar and zen')
  const zenRestore = page.locator('#zen-findings').getByRole('button', { name: 'Restore tiled layout', exact: true })
  await zenRestore.waitFor()
  assert.equal(await page.locator('#workspace #restore-layout').count(), 0)
  await zenRestore.click()
  await page.locator('#restore-layout').waitFor({ state: 'hidden' })
  assert.equal(await onScreen().count(), 3)
  assert((await bounds(0)).y > (await bounds(1)).y && (await bounds(2)).x > (await bounds(1)).x)
  console.log('PASS tiling presets and a custom tree survive relaunch')
  console.log('PASS Restore layout stays in app and zen chrome, with an icon at narrow widths')

  const oldState = await stateNow()
  await application!.close(); application = undefined
  const oldPanes = oldState.panes.map((pane, index) => ({
    ...pane, hidden: index === 2, colour: oldState.workspaces[0].sessions.find(item => item.id === pane.session)!.colour
  }))
  const { revision, sensitivePaths, lastExport, chrome } = oldState
  const oldFindings = oldState.findings.map(({
    workspaceId: _workspaceId, sentAt: _sentAt, takenBy: _takenBy, resolution: _resolution, history: _history, ...finding
  }) => finding)
  await writeFile(join(userData, 'state.json'), JSON.stringify({
    revision, sensitivePaths, lastExport, panes: oldPanes, layout: 'focus', focusPaneId: IDs[1], chrome: { ...chrome, zen: false },
    findings: oldFindings
  }))
  await launch()
  const migrated = await stateNow()
  assert.deepEqual(migrated.panes, oldState.panes)
  assert.deepEqual(migrated.findings, oldFindings.map(finding => ({
    ...finding, workspaceId: migrated.activeWorkspaceId, ...(finding.exportedAt ? { sentAt: finding.exportedAt } : {})
  })))
  assert.deepEqual(migrated.workspaces.map(item => [item.id, item.name]), [[migrated.activeWorkspaceId, 'My workspace']])
  assert.deepEqual(tileIds(migrated.tiling.root), [IDs[0], IDs[1], IDs[3]])
  assert.equal(migrated.tiling.current, IDs[1])
  assert.equal(migrated.tiling.maximised, IDs[1])
  assert(await page.getByRole('button', { name: 'Restore Viewer 3', exact: true }).isVisible())
  await waitRole((await guestIds())[1], 'viewer')
  const migratedFile = JSON.parse(await readFile(join(userData, 'state.json'), 'utf8'))
  assert.deepEqual(migratedFile.workspaces[0].tiling, migrated.tiling)
  assert(!('layout' in migratedFile) && !('panes' in migratedFile) && !('hidden' in migratedFile.workspaces[0].panes[2]))
  console.log('PASS legacy pane order, parking, widths, focus, findings and login migrate to a stored split tree')

  await paneMenu(1, 'Split right')
  await page.locator('#tile-choice').getByRole('button', { name: 'Copy of Viewer · shares session', exact: true }).click()
  await page.getByRole('button', { name: 'Focus Viewer 4', exact: true }).waitFor()
  const copiedPane = (await stateNow()).panes[2]
  assert.equal(copiedPane.session, migrated.panes[1].session)
  assert.equal(copiedPane.width, migrated.panes[1].width)
  await waitRole((await guestIds()).at(-1)!, 'viewer')
  await paneMenu(1, 'Split below')
  await page.locator('#tile-choice').getByRole('button', { name: 'New pane · choose session', exact: true }).click()
  await page.locator('#pane-label').fill('Independent')
  await page.locator('#pane-url').fill(base)
  await page.getByRole('button', { name: 'Save pane', exact: true }).click()
  await page.getByRole('button', { name: 'Focus Independent', exact: true }).waitFor()
  const independent = (await stateNow()).panes.find(pane => pane.label === 'Independent')!
  assert.notEqual(independent.session, copiedPane.session)
  await waitRole((await guestIds()).at(-1)!, 'anonymous')
  console.log('PASS split chooser can copy a shared login or create an independent pane')

  const workspaceFixture = await stateNow()
  const [admin, viewer] = workspaceFixture.panes
  await page.evaluate(({ first, second, revision }) => window.review.saveTiling({
    root: { axis: 'x', ratio: 0.5, first: { paneId: first }, second: { paneId: second } }, current: first, maximised: null
  }, revision), { first: admin.id, second: viewer.id, revision: workspaceFixture.revision })
  await application!.close(); application = undefined
  await launch()
  await page.waitForFunction(() => document.querySelectorAll('.pane:not(.minimized)').length === 2)
  const workspaceGuests = await guestIds()
  const adminGuest = workspaceGuests[0]
  await waitRole(adminGuest, 'admin')
  await waitRole(workspaceGuests[1], 'viewer')
  await guestValue(adminGuest, `window.reviewKeys = []; window.addEventListener('keydown', event => window.reviewKeys.push(event.key))`)
  await nativeKey('J', [primaryModifier], adminGuest)
  await nativeKey('F6', [], adminGuest)
  assert.deepEqual(await guestValue(adminGuest, 'window.reviewKeys'), ['j', 'F6'])
  await workspaceVisible(false)

  await page.locator('#app-more').click()
  await page.locator('#toggle-workspace-shortcuts').click()
  await page.locator('#workspace-badge').waitFor()
  await nativeKey('J', [primaryModifier], adminGuest)
  await workspaceVisible(true)
  assert.deepEqual(await guestValue(adminGuest, 'window.reviewKeys'), ['j', 'F6'])
  await workspaceScreenshot('workspace-mode')
  await nativeKey('J', [primaryModifier])
  await workspaceVisible(false)
  await workspaceScreenshot('page-mode')
  assert.deepEqual(await guestValue(adminGuest, 'window.reviewKeys'), ['j', 'F6', 'j'])

  await nativeKey('F6', [], adminGuest)
  await workspaceVisible(true)
  await page.keyboard.press('l')
  await waitCurrent(viewer.id)
  await workspaceVisible(true)
  await page.keyboard.press('Escape')
  await workspaceVisible(false)
  await waitCurrent(admin.id)
  await nativeKey('F6')
  await workspaceVisible(true)
  await clickElement(1, '#action')
  await workspaceVisible(false)
  await waitCurrent(viewer.id)

  if (!await page.locator('#change-workspace-chord').isVisible()) await page.locator('#app-more').click()
  await page.locator('#change-workspace-chord').click()
  const primaryKey = process.platform === 'darwin' ? 'Meta' : 'Control'
  await page.locator('#workspace-chord-input').press(`${primaryKey}+Shift+F`)
  assert(await page.locator('#save-workspace-chord').isDisabled())
  await page.locator('#workspace-chord-input').press(`${primaryKey}+Shift+L`)
  assert(await page.locator('#save-workspace-chord').isEnabled())
  await workspaceScreenshot('rebind-chord')
  await page.locator('#save-workspace-chord').click()
  await page.locator('#workspace-chord-dialog').waitFor({ state: 'hidden' })
  await nativeKey('J', [primaryModifier], adminGuest)
  await workspaceVisible(false)
  assert.deepEqual(await guestValue(adminGuest, 'window.reviewKeys'), ['j', 'F6', 'j', 'j'])
  await nativeKey('L', [primaryModifier, 'shift'], adminGuest)
  await workspaceVisible(true)
  await nativeKey('L', [primaryModifier, 'shift'], adminGuest)
  await workspaceVisible(false)
  assert.deepEqual(await guestValue(adminGuest, 'window.reviewKeys'), ['j', 'F6', 'j', 'j', 'L'])
  console.log('PASS workspace mode is opt-in, sticky, rebindable, and passes the second chord through')

  await nativeKey('F6', [], adminGuest)
  await workspaceVisible(true)
  await page.keyboard.press('?')
  await page.locator('#workspace-guide').waitFor()
  await workspaceScreenshot('key-map')
  await page.keyboard.press('Escape')
  await page.locator('#workspace-guide').waitFor({ state: 'hidden' })
  await page.keyboard.press('>')
  await page.waitForFunction(() => window.review.load().then(({ state }) => state.tiling.root && 'ratio' in state.tiling.root && state.tiling.root.ratio !== 0.5))
  await page.keyboard.press('=')
  await page.waitForFunction(() => window.review.load().then(({ state }) => state.tiling.root && 'ratio' in state.tiling.root && state.tiling.root.ratio === 0.5))
  await page.keyboard.press('Shift+L')
  await page.waitForFunction(id => window.review.load().then(({ state }) => state.tiling.root && 'first' in state.tiling.root && 'paneId' in state.tiling.root.first && state.tiling.root.first.paneId === id), viewer.id)
  await page.keyboard.press('z')
  await page.locator('#restore-layout').waitFor()
  await page.keyboard.press('s')
  await page.locator('#tile-choice').waitFor()
  await page.keyboard.press('1')
  await page.locator('#tile-choice').waitFor({ state: 'hidden' })
  await page.waitForFunction(() => document.querySelectorAll('.pane:not(.minimized)').length === 2)
  await page.keyboard.press('Shift+G')
  await page.keyboard.press('Shift+Z')
  await page.locator('#floating-badge').waitFor()
  await workspaceScreenshot('zen-workspace')
  await page.keyboard.press('Shift+Z')
  await page.locator('#workspace-badge').waitFor()
  await page.keyboard.press('Enter')
  await workspaceVisible(false)
  assert.deepEqual(await guestIds(), workspaceGuests)
  assert.equal(await guestValue(adminGuest, 'window.reviewKeys[0]'), 'j')
  console.log('PASS workspace commands, key map and zen keep live guests')

  const jumpParked = independent
  const jumpParkedIndex = workspaceFixture.panes.findIndex(pane => pane.id === jumpParked.id)
  const jumpGuest = workspaceGuests[jumpParkedIndex]
  await guestValue(jumpGuest, 'window.jumpMarker = "same document"')
  await nativeKey('F6', [], adminGuest)
  await workspaceVisible(true)
  await waitCurrent(admin.id)
  const adminFootprint = await bounds(0)
  await page.keyboard.press('g')
  await page.locator('#pane-jump').waitFor()
  const parkedOption = page.locator('#pane-jump-options button.parked').filter({ hasText: jumpParked.label })
  const jumpLetter = await parkedOption.getAttribute('data-choice-key')
  assert(jumpLetter)
  await workspaceScreenshot('go-to-pane')
  await page.keyboard.press(jumpLetter)
  await waitCurrent(jumpParked.id)
  await page.locator('.pane').nth(jumpParkedIndex).locator('webview').waitFor()
  assert.deepEqual(await bounds(jumpParkedIndex), adminFootprint)
  await page.keyboard.press('`')
  await waitCurrent(admin.id)
  assert.deepEqual(await bounds(0), adminFootprint)
  await page.keyboard.press('x')
  await page.locator('#pane-jump').waitFor()
  const target = page.locator('#pane-jump-options button:not(.parked)').first()
  const targetLetter = await target.getAttribute('data-choice-key')
  assert(targetLetter)
  await page.keyboard.press(targetLetter)
  await page.waitForFunction(id => {
    const pane = [...document.querySelectorAll<HTMLElement>('.pane.current')].find(pane => pane.dataset.paneId === id)
    return !!pane && pane.style.left !== '0px'
  }, admin.id)
  await page.keyboard.press('1')
  await waitCurrent(admin.id)
  await page.keyboard.press('2')
  await waitCurrent(viewer.id)
  await page.keyboard.press('i')
  await workspaceVisible(false)
  assert.deepEqual(await guestIds(), workspaceGuests)
  assert.equal(await guestValue(jumpGuest, 'window.jumpMarker'), 'same document')
  console.log('PASS workspace letter, numbered and previous-pane jumps preserve live guests and parked placement')

  const viewerGuest = workspaceGuests[1]
  const hintsPresent = (id: number) => guestValue(id, '!!document.querySelector("[data-lookover-hints]")')
  const waitHints = async (id: number, expected: boolean) => {
    const screen = page.locator('#letter-picker-hints')
    await screen.waitFor({ state: expected ? 'visible' : 'hidden' })
    const deadline = Date.now() + 3000
    while (await hintsPresent(id) !== expected) {
      if (Date.now() >= deadline) throw new Error(`Element hints did not ${expected ? 'appear' : 'clear'}`)
      await delay(25)
    }
  }
  await nativeKey('F6', [], viewerGuest)
  await workspaceVisible(true)
  await page.keyboard.press('f')
  assert.equal((await stateNow()).chrome.pickByLetter, false)
  assert.equal(await hintsPresent(viewerGuest), false)
  await page.locator('#app-more').click()
  await page.locator('#toggle-letter-picker').click()
  await page.locator('#workspace-letter-pick').waitFor()
  await page.keyboard.press('Escape')
  await workspaceVisible(false)
  await paneMenu(1, 'Pick by letter')
  await waitHints(viewerGuest, true)
  assert.equal(await hintsPresent(adminGuest), false)
  await workspaceScreenshot('pick-by-letter')
  await page.keyboard.press('Escape')
  await waitHints(viewerGuest, false)
  await workspaceVisible(true)
  await page.keyboard.press('f')
  await waitHints(viewerGuest, true)
  await page.keyboard.press('p')
  await waitHints(viewerGuest, false)
  await page.locator('.pane').nth(1).getByRole('button', { name: 'Cancel picking', exact: true }).click()
  await page.keyboard.press('f')
  await waitHints(viewerGuest, true)
  const beforePick = (await stateNow()).findings.length
  const clicksBeforePick = await guestValue(viewerGuest, 'window.clicks')
  await page.keyboard.press('b')
  await page.locator('#inline-note').waitFor()
  const picked = (await stateNow()).findings.at(-1)!
  assert.equal((await stateNow()).findings.length, beforePick + 1)
  assert(picked.kind === 'element' && picked.selector === '#action')
  assert(picked.screenshot?.endsWith('.png'))
  assert.equal(await guestValue(viewerGuest, 'window.clicks'), clicksBeforePick)
  assert.equal(await hintsPresent(viewerGuest), false)
  await page.locator('#inline-note-keep').click()
  await page.keyboard.press('o')
  await page.locator('#workspace-url-input').fill(`${base}/login?token=SYNTHETIC-LETTER-TOKEN`)
  await page.locator('#workspace-url-input').press('Enter')
  await page.waitForFunction(() => {
    const pick = document.querySelector<HTMLButtonElement>('.pane.current .pick')
    const url = document.querySelector<HTMLInputElement>('.pane.current .page-url')
    return pick && !pick.disabled && url?.value.includes('/login?token=')
  })
  await page.keyboard.press('f')
  await waitHints(viewerGuest, true)
  await page.keyboard.press('b')
  await page.locator('#inline-note').waitFor()
  const sensitive = (await stateNow()).findings.at(-1)!
  assert(sensitive.kind === 'element' && sensitive.selector === '#login-title')
  assert.equal(sensitive.screenshot, 'skipped: sensitive path')
  assert.equal(sensitive.url, `${base}/login`)
  assert(!Object.hasOwn(sensitive, 'text') && !Object.hasOwn(sensitive, 'attrs'))
  assert(!(await readFile(join(userData, 'state.json'), 'utf8')).includes('SYNTHETIC-LETTER-TOKEN'))
  await page.locator('#inline-note-keep').click()
  const afterWorkspace = await stateNow()
  await application!.close(); application = undefined
  await launch()
  assert.equal((await stateNow()).chrome.workspaceChord, 'Shift+L')
  assert.equal((await stateNow()).chrome.workspaceShortcuts, true)
  assert.equal((await stateNow()).chrome.pickByLetter, true)
  assert.deepEqual((await stateNow()).tiling, afterWorkspace.tiling)
  await workspaceVisible(false)
  console.log('PASS opt-in letter picking shares capture and note behavior, redacts sensitive pages, and persists settings')
  const capResult = await page.evaluate(async () => {
    const state = (await window.review.load()).state
    const template = state.panes[0]
    const panes = [...state.panes]
    while (panes.length < 16) {
      const id = `cap-${panes.length}`
      panes.push({ ...template, id, label: id })
    }
    await window.review.savePanes(panes, state.revision)
    try { await window.review.openLink(template.id, template.startUrl, 'pane'); return false } catch { return true }
  })
  assert(capResult, 'Opening a link beyond the pane cap must be rejected')
  await application!.close(); application = undefined
}

function assertNoHttpAuthSecret(contents: Buffer): void {
  assert(!authSecrets.some(secret => contents.includes(secret)), 'A synthetic HTTP auth secret was retained.')
}

async function scanHttpAuthData(directory: string): Promise<number> {
  let files = 0
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) files += await scanHttpAuthData(path)
    else if (entry.isFile()) { assertNoHttpAuthSecret(await readFile(path)); files++ }
  }
  return files
}

const fixtureGuestNavigate = (id: number, url: string) => application!.evaluate(({ webContents }, input) => {
  void webContents.fromId(input.id)!.loadURL(input.url).catch(() => undefined)
}, { id, url })

async function proveHttpAuth(): Promise<void> {
  const data = join(userData, 'http-auth')
  const screenshots = '/tmp/lookover-basic-auth'
  const protectedUrl = `${base}/protected`
  const open = async () => {
    await launch(data)
    const output: Buffer[] = []
    const child = application!.process()
    child.stdout?.on('data', chunk => output.push(Buffer.from(chunk)))
    child.stderr?.on('data', chunk => output.push(Buffer.from(chunk)))
    page.on('console', message => assertNoHttpAuthSecret(Buffer.from(message.text())))
    page.on('pageerror', error => assertNoHttpAuthSecret(Buffer.from(error.message)))
    const closed = Promise.withResolvers<void>()
    child.once('close', () => closed.resolve())
    return async () => {
      await application!.close(); application = undefined
      await closed.promise
      assertNoHttpAuthSecret(Buffer.concat(output))
    }
  }
  let close = await open()
  const prompt = page.locator('#http-auth')
  const retry = page.locator('#http-auth-retry')
  const owner = page.locator('#http-auth-pane')
  const clearFields = async () => {
    assert(await page.locator('#http-auth input').evaluateAll(inputs => inputs.every(input => !(input as HTMLInputElement).value)),
      'HTTP auth fields were not cleared.')
  }
  const enterDetails = async (password: string) => {
    await prompt.getByRole('textbox', { name: 'Username' }).fill(authUser)
    await prompt.getByLabel('Password', { exact: true }).focus()
    await page.keyboard.insertText(password).catch(() => { throw new Error('Could not type the fixture password.') })
    await prompt.getByRole('button', { name: 'Sign in', exact: true }).click()
  }

  await page.locator('#app-more').click()
  await page.locator('#toggle-workspace-shortcuts').click()
  await nativeKey('F6')
  await addPaneAt('Review', protectedUrl)
  await prompt.waitFor({ state: 'visible' })
  assert.equal(await owner.textContent(), 'Review')
  assert.equal(await page.locator('#http-auth-host').textContent(), `app.example.test:${port}`)
  assert.equal(await page.locator('#http-auth-source').textContent(), 'Server')
  assert.equal(await page.locator('#http-auth-scheme').textContent(), 'Basic')
  assert.equal(await page.locator('#http-auth-realm').textContent(), authRealm)
  assert.equal(await page.locator('#http-auth-realm').locator('*').count(), 0)
  assert.equal(await prompt.locator('.role-dot').evaluate(dot => getComputedStyle(dot).backgroundColor), 'rgb(130, 189, 255)')
  assert.equal(await retry.isVisible(), false)
  await mkdir(screenshots, { recursive: true })
  await page.screenshot({ path: join(screenshots, 'prompt.png') })
  await page.locator('#http-auth-warning').screenshot({ path: join(screenshots, 'http-warning.png') })
  await prompt.getByRole('button', { name: 'Sign in', exact: true }).press('?')
  assert.equal(await page.locator('#workspace-guide').isVisible(), false)
  await enterDetails(wrongAuthPassword)
  await retry.waitFor({ state: 'visible' })
  assert.match((await retry.textContent())!, /The server rejected those details/)
  await clearFields()
  await page.screenshot({ path: join(screenshots, 'retry.png') })
  await enterDetails(authPassword)
  await prompt.waitFor({ state: 'hidden' })
  await clearFields()
  const [review] = await guestIds()
  await waitRole(review, 'protected')
  await page.locator('.pane .pick').first().waitFor()
  await annotate(0, '#action', 'Protected fixture finding')
  const findingState = await stateNow()
  assert.equal(findingState.findings.length, 1)
  assertNoHttpAuthSecret(Buffer.from(JSON.stringify(findingState.findings)))
  await page.locator('#export').click()
  await page.locator('#export-result').waitFor({ state: 'visible' })

  await clickElement(0, '#new-pane')
  await page.locator('webview').nth(1).waitFor({ state: 'attached' })
  await page.locator('.pane').nth(1).getByRole('button', { name: 'Pick element', exact: true }).waitFor()
  const [, shared] = await guestIds()
  await waitRole(shared, 'protected')
  assert.equal(await page.locator('webview').nth(0).getAttribute('partition'), await page.locator('webview').nth(1).getAttribute('partition'))
  assert.equal(await prompt.isVisible(), false)

  await addPaneAt('Independent', base)
  await addPaneAt('Other', base)
  await page.waitForFunction(() => document.querySelectorAll('.pane .pick:enabled').length === 4)
  const [, , independent, other] = await guestIds()
  await fixtureGuestNavigate(independent, protectedUrl)
  await prompt.waitFor({ state: 'visible' })
  assert.equal(await owner.textContent(), 'Independent')
  assert.notEqual(await page.locator('webview').nth(0).getAttribute('partition'), await page.locator('webview').nth(2).getAttribute('partition'))
  const beforeQueued = authChallenges
  await fixtureGuestNavigate(other, protectedUrl)
  const deadline = Date.now() + 3000
  while (authChallenges === beforeQueued && Date.now() < deadline) await delay(20)
  assert(authChallenges > beforeQueued, 'The second pane did not reach its challenge.')
  assert.equal(await owner.textContent(), 'Independent')
  await prompt.getByRole('button', { name: 'Cancel', exact: true }).click()
  await waitRole(independent, 'auth-required')
  await page.waitForFunction(() => document.querySelector('#http-auth-pane')?.textContent === 'Other')
  assert(await prompt.isVisible())
  await fixtureGuestNavigate(other, base)
  await prompt.waitFor({ state: 'hidden' })
  await waitRole(other, 'anonymous')

  await fixtureGuestNavigate(independent, protectedUrl)
  await prompt.waitFor({ state: 'visible' })
  // The shell modal disables background buttons; exercise the same removal IPC
  // to check the cancellation if a pane is removed during a pending challenge.
  await page.evaluate(async () => {
    const { state } = await window.review.load()
    await window.review.savePanes(state.panes.filter(pane => pane.label !== 'Independent'), state.revision)
  })
  await prompt.waitFor({ state: 'hidden' })
  assert(!(await application!.evaluate(({ webContents }, id) => !!webContents.fromId(id), independent)))
  await clearFields()

  await fixtureGuestNavigate(other, protectedUrl)
  await prompt.waitFor({ state: 'visible' })
  await page.evaluate(async () => {
    const { state } = await window.review.load()
    const workspaceId = state.activeWorkspaceId
    const next = await window.review.changeWorkspace({ kind: 'create', name: 'Empty fixture workspace', folderId: null }, state.revision)
    const slept = await window.review.changeWorkspace({ kind: 'sleep', id: workspaceId }, next.revision)
    await window.review.changeWorkspace({ kind: 'open', id: workspaceId }, slept.revision)
  })
  await prompt.waitFor({ state: 'hidden' })
  assert(!(await application!.evaluate(({ webContents }, id) => !!webContents.fromId(id), other)))
  console.log('PASS HTTP auth prompts, retries, queues and cancels by pane')

  await close()
  close = await open()
  await page.locator('#http-auth').waitFor({ state: 'visible' })
  assert.match((await page.locator('#http-auth-pane').textContent())!, /^Review( 2)?$/)
  assert.equal(await page.locator('#http-auth-retry').isVisible(), false)
  await close() // Quit with the challenge still outstanding.
  console.log('PASS HTTP auth cache is partition-local and cleared on restart')
  const files = await scanHttpAuthData(data)
  assert(files > 0, 'No profile files were scanned.')
  console.log('PASS HTTP auth credentials are absent from findings, user data and app output')
}

async function proveGuestLoadFailure(): Promise<void> {
  await launch(join(userData, 'load-failure'))
  const output: string[] = []
  const child = application!.process()
  child.stdout?.on('data', chunk => output.push(String(chunk)))
  child.stderr?.on('data', chunk => output.push(String(chunk)))
  page.on('console', message => { if (message.type() === 'error') output.push(message.text()) })
  page.on('pageerror', error => output.push(`Uncaught (in promise): ${error.message}`))
  await addPaneAt('Unreachable fixture', base)
  await page.waitForFunction(() => !!document.querySelector('.pane .pick:enabled'))
  const [id] = await guestIds()
  const input = page.getByRole('textbox', { name: 'Page URL', exact: true })
  const navigate = async (url: string) => {
    await input.fill(url)
    await input.press('Enter')
  }
  await navigate('http://missing.example.invalid/')
  await page.waitForFunction(() => document.querySelector('#status')?.textContent ===
    'Could not load Unreachable fixture: ERR_NAME_NOT_RESOLVED')
  const beforeSlow = slowNavigationRequests
  await navigate(`${base}/waiting`)
  const deadline = Date.now() + 3000
  while (slowNavigationRequests === beforeSlow && Date.now() < deadline) await delay(20)
  assert(slowNavigationRequests > beforeSlow, 'The superseded request did not start.')
  await navigate(base)
  await waitRole(id, 'anonymous')
  assert.doesNotMatch((await page.locator('#status').textContent())!, /ERR_ABORTED/)
  await application!.close(); application = undefined
  assert.doesNotMatch(output.join(''), /GUEST_VIEW_MANAGER_CALL|UnhandledPromiseRejection|Uncaught \(in promise\)/)
  console.log('PASS guest load failure names its pane; aborted loads and IPC logs stay quiet')
}

async function runTagProof(): Promise<void> {
  if (application) { await application.close(); application = undefined }
  const data = join(userData, 'tags')
  await launch(data)
  await proveTags({
    page: () => page, app: () => application!, base, addPaneAt, guestIds, waitRole, annotate,
    relaunch: async () => {
      await application!.close(); application = undefined
      await launch(data)
    }
  })
  await application!.close(); application = undefined
}

async function runLinkProof(): Promise<void> {
  if (application) { await application.close(); application = undefined }
  const data = join(userData, 'links')
  await launch(data)
  await proveLinks({
    page: () => page, app: () => application!, base, addPaneAt, guestIds, waitRole, annotate,
    relaunch: async () => {
      await application!.close(); application = undefined
      await launch(data)
    }
  })
  await application!.close(); application = undefined
}

async function runThreadProof(): Promise<void> {
  if (application) { await application.close(); application = undefined }
  const data = join(userData, 'threads')
  await launch(data)
  await proveThreads({
    page: () => page, app: () => application!, data, base, addPaneAt, guestIds, waitRole, annotate,
    relaunch: async () => {
      await application!.close(); application = undefined
      await launch(data)
    }
  })
  await application!.close(); application = undefined
}

async function runNavigatorProof(): Promise<void> {
  if (application) { await application.close(); application = undefined }
  const data = join(userData, 'navigator')
  await launch(data)
  await proveNavigator({
    page: () => page, app: () => application!, data, base, addPaneAt, guestIds, guestValue, waitRole, annotate, paneMenu,
    close: async () => { await application!.close(); application = undefined },
    launch: () => launch(data)
  })
  await application!.close(); application = undefined
}

async function runWorkspaceFileProof(): Promise<void> {
  if (application) { await application.close(); application = undefined }
  const data = join(userData, 'workspace-files')
  await launch(data)
  await proveWorkspaceFiles({
    page: () => page, app: () => application!, data,
    taggedData: join(userData, 'workspace-files-tagged'), freshData: join(userData, 'workspace-files-fresh'),
    base, addPaneAt, guestIds, waitRole, annotate,
    relaunch: async next => {
      await application!.close(); application = undefined
      await launch(next)
    }
  })
  await application!.close(); application = undefined
}

async function proveReviewFixtures(): Promise<void> {
  if (process.argv.includes('--tags')) return runTagProof()
  if (process.argv.includes('--links')) return runLinkProof()
  if (process.argv.includes('--navigator')) return runNavigatorProof()
  if (process.argv.includes('--threads')) return runThreadProof()
  const onlySessions = process.argv.includes('--sessions')
  const onlyWorkspaces = process.argv.includes('--workspaces')
  const onlyAgents = process.argv.includes('--agents')
  const onlyHttpAuth = process.argv.includes('--http-auth')
  const onlyLoadFailure = process.argv.includes('--load-failure')
  const onlyWorkspaceFiles = process.argv.includes('--workspace-files')
  const all = !onlySessions && !onlyWorkspaces && !onlyAgents && !onlyHttpAuth && !onlyLoadFailure && !onlyWorkspaceFiles
  if (all) await proveExistingFixture()
  if (all || onlyHttpAuth) await proveHttpAuth()
  if (all || onlyLoadFailure) await proveGuestLoadFailure()
  if (all || onlyWorkspaces) {
    const workspacesData = join(userData, 'workspace-library')
    await launch(workspacesData)
    await proveWorkspaces({
      page: () => page, app: () => application!, data: workspacesData, base,
      addPaneAt, guestIds, guestValue, waitRole, annotate, nativeKey,
      relaunch: async () => {
        await application!.close(); application = undefined
        await launch(workspacesData)
      }
    })
    await application!.close(); application = undefined
  }
  if (all || onlyAgents) {
    const agentData = join(userData, 'agent-access')
    await launch(agentData)
    await proveAgents({
      page: () => page, app: () => application!, data: agentData, base: `http://127.0.0.1:${port}`,
      addPaneAt, guestIds, guestValue, waitRole, annotate,
      relaunch: async () => {
        await application!.close(); application = undefined
        await launch(agentData)
      }
    })
  }
  if (all || onlySessions) {
    if (application) { await application.close(); application = undefined }
    const data = join(userData, 'named-sessions')
    await launch(data)
    await proveSessions({
      page: () => page, app: () => application!, data, base, guestIds, guestValue, waitRole, pointer: pointAtElement,
      close: async () => { await application!.close(); application = undefined },
      launch: () => launch(data)
    })
  }
  if (all) {
    await runTagProof()
    await runLinkProof()
    await runNavigatorProof()
    await runThreadProof()
  }
  if (all || onlyWorkspaceFiles) await runWorkspaceFileProof()
}

try {
  const flags = process.argv.slice(2)
  if (!flags.includes('--relocate')) await proveReviewFixtures()
  if (!flags.length || flags.includes('--relocate')) {
    if (application) { await application.close(); application = undefined }
    const data = join(userData, 'relocate')
    await launch(data)
    await mkdir('/tmp/lookover-relocate', { recursive: true })
    await proveLocate({
      page, data, base, addPaneAt, guestIds, guestValue, annotate, paneMenu, clickElement, stateNow,
      setVariant: variant => { relocateVariant = variant },
      nativeEscape: id => nativeKey('Escape', [], id),
      captureShell: async path => {
        const png = await application!.evaluate(async ({ BrowserWindow }) =>
          (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64'))
        await writeFile(path, Buffer.from(png, 'base64'))
      }
    })
  }
  console.log('PASS e2e complete (temporary userData only)')
} finally {
  if (application) await application.close()
  const closing = Promise.withResolvers<void>()
  server.close(error => error ? closing.reject(error) : closing.resolve())
  await closing.promise
  await rm(userData, { recursive: true, force: true })
}
