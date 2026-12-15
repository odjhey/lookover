import assert from 'node:assert/strict'
import { readFile, stat } from 'node:fs/promises'
import { request } from 'node:http'
import { join, resolve } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { LATEST_PROTOCOL_VERSION } from '@modelcontextprotocol/sdk/types.js'
import type { ElectronApplication, Page } from 'playwright'
import type { AgentConfig, FindingEvent, FindingState } from '../src/shared/agent-types'
import type { AppState, WorkspaceInfo } from '../src/shared/model'
import { linkDisplay } from '../src/shared/links'

interface Fixture {
  page(): Page
  app(): ElectronApplication
  data: string
  base: string
  addPaneAt(label: string, url: string): Promise<void>
  guestIds(): Promise<number[]>
  guestValue(id: number, script: string): Promise<unknown>
  waitRole(id: number, role: string): Promise<void>
  annotate(index: number, selector: string, note: string): Promise<void>
  relaunch(): Promise<void>
}

type AgentFinding = { id: string; note: string; state: FindingState; sessionName?: string }
type Activity = { events: (FindingEvent & { findingId: string })[]; cursor: number }
type FindingResult = { finding: AgentFinding }
type WorkspaceInfoResult = { workspaces: WorkspaceInfo[] }
const readTools = ['get_activity', 'get_finding', 'get_workspace_info', 'list_findings']
const tools = ['archive_finding', 'ask_about_finding', 'comment_on_finding', ...readTools, 'release_finding', 'resolve_finding', 'take_finding']
const pngHeader = '89504e470d0a1a0a'

// Use Node HTTP for boundary checks, so Host is the supplied header and there is no proxy or redirect.
function postStatus(endpoint: string, headers: Record<string, string>, method: string, params?: object): Promise<number> {
  const { promise, resolve, reject } = Promise.withResolvers<number>()
  const post = request(endpoint, {
    method: 'POST', timeout: 3000,
    headers: { accept: 'application/json, text/event-stream', 'content-type': 'application/json', ...headers }
  }, reply => { reply.resume(); resolve(reply.statusCode!) })
  post.once('error', reject)
  post.once('timeout', () => post.destroy(new Error('Local MCP boundary request timed out')))
  post.end(JSON.stringify({ jsonrpc: '2.0', id: crypto.randomUUID(), method, params }))
  return promise
}

function beginClient(config: AgentConfig, name: string) {
  const client = new Client({ name, version: 'fixture' })
  const transport = new StreamableHTTPClientTransport(new URL(config.endpoint), {
    requestInit: { headers: { authorization: `Bearer ${config.secret}` } },
    fetch: (input, init) => fetch(input, { ...init, proxy: false, redirect: 'error' })
  })
  const ready = client.connect(transport, { timeout: 15_000 })
  // Approval is opened before the reviewer can answer; don't leak a rejection on a failed UI step.
  void ready.catch(() => {})
  return { client, transport, ready }
}

async function tool<T>(client: Client, name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 12_000 })
  if (result.isError) {
    const content = Array.isArray(result.content) ? result.content : []
    throw new Error(content.find(item => item.type === 'text')?.text ?? `MCP rejected ${name}`)
  }
  assert(result.structuredContent, `Expected structured output from ${name}`)
  return { value: result.structuredContent as T, content: result.content }
}

export async function proveAgents(fixture: Fixture): Promise<void> {
  const { page, app, base, data } = fixture
  const state = () => page().evaluate(() => window.review.load().then(({ state }) => state))
  const status = () => page().evaluate(() => window.review.agentStatus())
  const config = (id?: string) => page().evaluate(id => window.review.agentConfig(id), id)
  const loc = (selector: string) => page().locator(selector)
  const button = (name: string) => page().getByRole('button', { name, exact: true })
  const dialog = (name: string) => page().getByRole('dialog', { name, exact: true })
  const card = (id: string) => loc(`.finding[data-finding-id="${id}"]`)
  const shot = (name: string) => page().screenshot({ path: join('/tmp/lookover-agents', `${name}.png`) })
  const setupShot = (name: string) => page().screenshot({ path: join('/tmp/lookover-agent-setup', `${name}.png`) })
  const findNote = async (note: string) => {
    await page().waitForFunction(note => window.review.load().then(({ state }) => state.findings.some(item => item.note === note)), note)
    return (await state()).findings.find(item => item.note === note)!
  }
  const finding = async (id: string) => (await state()).findings.find(item => item.id === id)!
  const note = async (text: string) => {
    await loc('#general-note').click()
    await loc('#general-text').fill(text)
    await button('Save general note').click()
    await loc('#general-dialog').waitFor({ state: 'hidden' })
    return findNote(text)
  }
  const saveInfo = (info: string) => page().evaluate(async info => {
    const { state } = await window.review.load()
    await window.review.changeWorkspace({ kind: 'setInfo', id: state.activeWorkspaceId, info }, state.revision)
  }, info)
  const capture = async (paneId: string, selector: string, text: string) => {
    const pane = loc(`.pane[data-pane-id="${paneId}"] webview`)
    const guest = await pane.evaluate(view => (view as Electron.WebviewTag).getWebContentsId())
    await fixture.annotate((await fixture.guestIds()).indexOf(guest), selector, text)
    return findNote(text)
  }
  const recent = async (id: string) => (await finding(id)).history!.at(-1)!
  const approve = async (name: string, choice: 'manage' | 'read' | 'refuse', scope?: string, picture?: string) => {
    const approval = dialog('An agent wants to connect')
    await approval.getByText(name, { exact: true }).first().waitFor()
    assert(!(await status()).connections.some(agent => agent.name === name), 'An approval prompt must not grant access')
    const picker = loc('#agent-approval-scope')
    assert.equal(await picker.inputValue(), `workspace:${(await state()).activeWorkspaceId}`)
    if (scope) await picker.selectOption(scope)
    const permission = loc('#agent-approval-permission')
    assert.equal(await permission.inputValue(), 'manage')
    if (choice === 'read') await permission.selectOption('read')
    if (picture) {
      await shot(picture)
      await setupShot('04-approval')
    }
    await approval.getByRole('button', { name: choice === 'refuse' ? 'Refuse' : 'Allow', exact: true }).click()
    await approval.waitFor({ state: 'hidden' })
  }

  // Give the excluded workspace a captured PNG and an audit event to exercise both scope boundaries.
  await fixture.addPaneAt('Outside reviewer', `${base}/`)
  const outsideState = await state()
  const outsideInfo = 'Out of scope: ~/code/example-catalog'
  await saveInfo(outsideInfo)
  await fixture.waitRole((await fixture.guestIds())[0], 'anonymous')
  const outside = await capture(outsideState.panes[0].id, '#action', 'Outside workspace capture')
  await loc('#copy-agent').click()
  await page().waitForFunction(id => window.review.load().then(({ state }) => !!state.findings.find(item => item.id === id)?.exportedAt), outside.id)
  const excluded = await finding(outside.id)
  assert.equal(excluded.history?.at(-1)?.action, 'send')
  await loc('#workspace-switcher-button').click()
  await button('Open Library').click()
  const library = loc('#workspace-library')
  await library.getByRole('button', { name: 'New folder', exact: true }).click()
  const folderName = library.getByRole('textbox', { name: 'Folder name', exact: true })
  await folderName.fill('Scoped fixtures')
  await folderName.press('Enter')
  await library.locator('.lo-ws-folder .lo-ws-tree-open').filter({ hasText: 'Scoped fixtures' }).click()
  const folder = (await state()).folders.find(item => item.name === 'Scoped fixtures')!
  const folderScope = `folder:${folder.id}`
  await loc('#workspace-overview').getByRole('button', { name: 'New workspace', exact: true }).click()
  await page().getByRole('textbox', { name: 'Workspace name', exact: true }).fill('Agent proof')
  await button('Create workspace').click()
  await loc('#workspace-name').filter({ hasText: 'Agent proof' }).waitFor()
  if (await library.isVisible()) await library.getByRole('button', { name: 'Close Library', exact: true }).click()
  const insideInfo = 'In scope: ~/code/example-shop\nhttps://app.example.test/'
  await saveInfo(insideInfo)

  const copied = await note('Copied before connecting any agent')
  assert.equal((await status()).connections.length, 0)
  await loc('#copy-agent').click()
  await page().waitForFunction(id => window.review.load().then(({ state }) => !!state.findings.find(item => item.id === id)?.exportedAt), copied.id)
  const clipboard = await app().evaluate(({ clipboard }) => clipboard.readText())
  assert.match(clipboard, /Copied before connecting any agent/)
  assert.doesNotMatch(clipboard, /Outside workspace capture/)
  assert.equal((await recent(copied.id)).actor.kind, 'reviewer')
  assert.equal((await recent(copied.id)).action, 'send')
  console.log('PASS non-connected Copy for agent still writes the clipboard, scoped export and reviewer send event')

  await fixture.addPaneAt('Admin fixture', `${base}/login?as=admin`)
  await fixture.addPaneAt('Viewer fixture', `${base}/login?as=viewer`)
  const review = await state()
  assert.equal(review.workspaces.find(item => item.id === review.activeWorkspaceId)?.folderId, folder.id)
  const [admin, viewer] = review.panes
  const pane = (id: string) => loc(`.pane[data-pane-id="${id}"]`)
  const guestId = (id: string) => pane(id).locator('webview').evaluate(view => (view as Electron.WebviewTag).getWebContentsId())
  const adminGuest = await guestId(admin.id)
  const viewerGuest = await guestId(viewer.id)
  await fixture.waitRole(adminGuest, 'admin')
  await fixture.waitRole(viewerGuest, 'viewer')
  const adminUrl = pane(admin.id).getByRole('textbox', { name: 'Page URL' })
  await adminUrl.fill(`${base}/proof-agent?query=SYNTHETIC-AGENT-QUERY`)
  await adminUrl.press('Enter')
  await page().waitForFunction(id => {
    const view = document.querySelector(`.pane[data-pane-id="${id}"] webview`) as Electron.WebviewTag
    return new URL(view.getURL()).pathname === '/proof-agent'
  }, admin.id)
  const inputPoint = await fixture.guestValue(adminGuest, `(() => {
    const input = document.querySelector('#fixture-input');
    input.style.background = '#53a71e';
    const bounds = input.getBoundingClientRect();
    return { x: (bounds.right - 12) / innerWidth, y: (bounds.top + bounds.height / 2) / innerHeight };
  })()`) as { x: number; y: number }
  const resolved = await capture(admin.id, '#action', 'Review button needs clearer copy')
  const taken = await note('Check the viewer empty state')
  const archived = await note('Retire the outdated banner')
  const sensitiveUrl = pane(viewer.id).getByRole('textbox', { name: 'Page URL' })
  await sensitiveUrl.fill(`${base}/login?reset_token=SYNTHETIC-AGENT-RESET#SYNTHETIC-AGENT-FRAGMENT`)
  await sensitiveUrl.press('Enter')
  await page().waitForFunction(id => {
    const view = document.querySelector(`.pane[data-pane-id="${id}"] webview`) as Electron.WebviewTag
    return new URL(view.getURL()).pathname === '/login'
  }, viewer.id)
  const sensitive = await capture(viewer.id, '#login-title', 'Sensitive screen wording')
  await sensitiveUrl.fill(`${base}/`)
  await sensitiveUrl.press('Enter')

  await loc('#agent-chip').waitFor({ state: 'hidden' })
  await loc('#app-more').click()
  await button('Agents').click()
  await dialog('Connect an agent').waitFor()
  const clientChoice = loc('#agent-client')
  const nextStep = loc('#agent-setup-next')
  const advanced = loc('#agent-advanced summary')
  const rawSetup = loc('#agent-mcp-config')
  const cliPreview = loc('#agent-cli-config')
  const clipboardText = () => app().evaluate(({ clipboard }) => clipboard.readText())
  assert.equal(await clientChoice.inputValue(), 'claude')
  await rawSetup.waitFor({ state: 'hidden' })
  await shot('02-connect-empty')
  await setupShot('01-connect')
  const copiedCredentials: AgentConfig[] = []
  for (const [index, client] of ['claude', 'claude', 'codex', 'cursor', 'other'].entries()) {
    await clientChoice.selectOption(client)
    const instruction = (await nextStep.textContent())!.replace(/^Copied\. /, '')
    assert.match(instruction, /Lookover will ask you to approve it\./)
    await button('Copy setup').click()
    await nextStep.filter({ hasText: `Copied. ${instruction}` }).waitFor()
    const text = await clipboardText()
    let url: string
    let authorization: string
    if (client === 'claude') {
      assert(!text.includes('\n'), 'Claude Code setup must be a single command')
      const argv = [...text.matchAll(/"([^"]*)"|([^\s"]+)/g)].map(match => match[1] ?? match[2])
      assert.deepEqual(argv.slice(0, 8), ['claude', 'mcp', 'add', '--transport', 'http', '--scope', 'user', 'lookover'])
      assert.equal(argv.length, 11)
      assert.equal(argv[9], '--header')
      url = argv[8]
      const prefix = 'Authorization: '
      assert(argv[10].startsWith(prefix) && text.endsWith(`"${argv[10]}"`), 'The bearer header must be a single quoted Authorization argument')
      authorization = argv[10].slice(prefix.length)
    } else if (client === 'codex') {
      assert.match(instruction, /~\/\.codex\/config\.toml/)
      const { mcp_servers: { lookover } } = Bun.TOML.parse(text) as {
        mcp_servers: { lookover: { url: string; http_headers: { Authorization: string }; bearer_token_env_var?: string } }
      }
      assert.equal(lookover.bearer_token_env_var, undefined)
      url = lookover.url
      authorization = lookover.http_headers.Authorization
    } else {
      const { mcpServers: { lookover } } = JSON.parse(text)
      assert.equal(lookover.type, client === 'other' ? 'http' : undefined)
      if (client === 'cursor') assert.match(instruction, /~\/\.cursor\/mcp\.json/)
      url = lookover.url
      authorization = lookover.headers.Authorization
    }
    assert.equal(url, (await status()).endpoint)
    assert(/^Bearer [a-f0-9]{64}$/.test(authorization), 'Config contains a valid bearer')
    const credential = { endpoint: url, secret: authorization.slice('Bearer '.length) }
    assert(!copiedCredentials.some(access => access.secret === credential.secret), 'Copy setup always mints a new credential')
    assert(!(await rawSetup.textContent())!.includes(credential.secret), 'Copy leaves the secret masked')
    copiedCredentials.push(credential)
    if (index === 0) await setupShot('02-copied')
  }
  const first = copiedCredentials.pop()!
  await advanced.click()
  await button('Rotate secret…').waitFor()
  await rawSetup.waitFor()
  await setupShot('03-advanced')
  await button('Reveal secret').click()
  await button('Hide secret').waitFor()
  assert((await rawSetup.textContent())!.includes(first.secret), 'Reveal shows the last copied setup')
  assert((await cliPreview.textContent())!.includes(first.secret), 'Reveal shows the CLI credential')
  await advanced.click()
  await rawSetup.waitFor({ state: 'hidden' })
  await advanced.click()
  await button('Reveal secret').waitFor()
  assert(!(await rawSetup.textContent())!.includes(first.secret), 'Collapsing Advanced masks the secret again')
  await button('Copy CLI command').click()
  await dialog('Connect an agent').getByText('CLI command copied.', { exact: true }).waitFor()
  const cliCommand = await clipboardText()
  assert(cliCommand.includes(`LOOKOVER_URL='${first.endpoint}'`))
  assert(cliCommand.includes(`LOOKOVER_SECRET='${first.secret}'`), 'Copied CLI command has the last setup credential')
  assert(cliCommand.endsWith('bun run lookover list'))
  console.log('PASS Copy setup emits fresh masked credentials in four client formats; Advanced copies CLI and reveals on demand')
  await loc('#agent-ask-archive').check()
  await page().waitForFunction(() => window.review.agentStatus().then(status => status.askBeforeArchive))
  await loc('#agent-settings-close').click()
  const endpoint = URL.parse(first.endpoint)!
  assert.match(first.endpoint, /^http:\/\/127\.0\.0\.1:[1-9]\d*\/mcp$/)
  const bound = await app().evaluate((_electron, port) => {
    const main = process as NodeJS.Process & { _getActiveHandles(): { address?: () => { address: string; port: number } | string | null }[] }
    return main._getActiveHandles().flatMap(handle => {
      const address = handle.address?.()
      return address && typeof address === 'object' && address.port === port ? [address.address] : []
    })
  }, Number(endpoint.port))
  assert.deepEqual(bound, ['127.0.0.1'])
  const init = { protocolVersion: LATEST_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'Synthetic boundary check', version: 'fixture' } }
  const auth = { authorization: `Bearer ${first.secret}` }
  const sessionHeaders = (sessionId: string) => ({ 'mcp-session-id': sessionId, 'mcp-protocol-version': LATEST_PROTOCOL_VERSION })
  const rejectedSession = (access: AgentConfig, sessionId: string) => postStatus(access.endpoint,
    { authorization: `Bearer ${access.secret}`, ...sessionHeaders(sessionId) }, 'tools/list')
  assert.deepEqual(await Promise.all([
    postStatus(first.endpoint, {}, 'initialize', init),
    postStatus(first.endpoint, { authorization: ['Bearer', 'invalid-synthetic-token'].join(' ') }, 'initialize', init),
    postStatus(first.endpoint, { ...auth, origin: base }, 'initialize', init),
    postStatus(first.endpoint, { ...auth, host: `unexpected.example.test:${endpoint.port}` }, 'initialize', init),
    postStatus(first.endpoint, { ...auth, 'sec-fetch-site': 'cross-site' }, 'initialize', init)
  ]), [401, 401, 403, 403, 403])
  // A no-CORS GET would resolve even for an HTTP 401 or 403. The webview must block it before HTTP.
  assert.deepEqual(await fixture.guestValue(adminGuest, `Promise.all([
    typeof window.review,
    fetch(${JSON.stringify(first.endpoint)}, { mode: 'no-cors' }).then(() => 'reached', () => 'blocked')
  ])`), ['undefined', 'blocked'])
  assert.equal((await status()).prompts.length, 0)
  console.log('PASS MCP binds only to IPv4 loopback; rejects origin, host, fetch metadata and missing/wrong bearer; guest cannot reach it')

  const clients: Client[] = []
  const begin = (newConfig: AgentConfig, name: string) => {
    const peer = beginClient(newConfig, name)
    clients.push(peer.client)
    return peer
  }
  try {
    for (const [index, access] of copiedCredentials.entries()) {
      const name = `Proof setup ${index + 1}`
      const refusal = begin(access, name)
      await approve(name, 'refuse')
      await assert.rejects(refusal.ready, { code: 403, message: /was not approved/ })
    }
    assert.equal((await status()).connections.length, 0)
    assert.equal((await status()).approvals.length, 0)

    const sessionFile = join(data, 'cli-session.json')
    const cli = (args: string[], override: Record<string, string> = {}) => {
      const cp = Bun.spawn([process.execPath, resolve('scripts/lookover.ts'), ...args], {
        stdout: 'pipe', stderr: 'pipe', timeout: 15_000,
        env: { ...process.env, LOOKOVER_URL: first.endpoint, LOOKOVER_SECRET: first.secret,
          LOOKOVER_SESSION_FILE: sessionFile, LOOKOVER_AGENT_NAME: 'Proof CLI', ...override }
      })
      return Promise.all([cp.exited, new Response(cp.stdout).text(), new Response(cp.stderr).text()])
    }
    const cliResult = async <T>(pending: Promise<[number, string, string]>) => {
      const [code, output, diagnostic] = await pending
      assert.equal(code, 0, diagnostic)
      return JSON.parse(output) as T
    }
    const invalidLimit = await cli(['list', '--limit', '101'])
    assert.equal(invalidLimit[0], 1)
    assert.equal(invalidLimit[1], '')
    assert.match(invalidLimit[2], /--limit/)
    const invalidUrl = await cli(['list'], { LOOKOVER_URL: `${first.endpoint}?not-the-endpoint=1` })
    assert.equal(invalidUrl[0], 1)
    assert.match(invalidUrl[2], /exact.*endpoint/)
    const cliList = cli(['list', '--status', 'unsent', '--query', 'clearer copy', '--limit', '1'])
    await approve('Proof CLI', 'manage', undefined, '03-approve-connection')
    console.log('PASS every copied bearer reaches first-connect approval via the real MCP endpoint')
    const cliListed = await cliResult<{ findings: AgentFinding[] }>(cliList)
    assert.deepEqual(cliListed.findings.map(item => [item.id, item.state.stage]), [[resolved.id, 'sent']])
    const expectedInfo = { workspaces: [{ id: review.activeWorkspaceId, name: 'Agent proof', info: insideInfo }] }
    assert.deepEqual(await cliResult<WorkspaceInfoResult>(cli(['workspace-info', '--workspace', review.activeWorkspaceId])), expectedInfo)
    const outsideInfoCli = await cli(['workspace-info', '--workspace', outsideState.activeWorkspaceId])
    assert.equal(outsideInfoCli[0], 1)
    assert.equal(outsideInfoCli[1], '')
    assert.match(outsideInfoCli[2], /not available in this agent scope/)
    const afterCLIList = await recent(resolved.id)
    assert.equal(afterCLIList.action, 'read')
    assert.deepEqual([afterCLIList.before.stage, afterCLIList.after.stage], ['unsent', 'sent'])
    const cliShow = await cliResult<FindingResult & { screenshot: { mimeType: string; data: string } }>(cli(['show', resolved.id, '--png']))
    assert.equal(cliShow.finding.state.stage, 'sent')
    assert.equal(cliShow.screenshot.mimeType, 'image/png')
    assert.equal(Buffer.from(cliShow.screenshot.data, 'base64').subarray(0, 8).toString('hex'), pngHeader)
    const controlPixel = await app().evaluate(({ nativeImage }, { data, point }) => {
      const image = nativeImage.createFromBuffer(Buffer.from(data, 'base64'))
      const { width, height } = image.getSize()
      const offset = (Math.floor(point.y * height) * width + Math.floor(point.x * width)) * 4
      return image.toBitmap().subarray(offset, offset + 4).toString('hex')
    }, { data: cliShow.screenshot.data, point: inputPoint })
    assert.equal(controlPixel, '1ea753ff', 'Agent PNG retains visible synthetic input pixels')
    assert(Buffer.from(cliShow.screenshot.data, 'base64').equals(await readFile(join(data, 'captures', `${resolved.id}.png`))))
    assert.doesNotMatch(JSON.stringify(cliShow.finding), /SYNTHETIC-AGENT-QUERY|synthetic-secret/)
    console.log('PASS Agent receives unchanged in-scope PNG pixels; finding fields omit query strings and input values')
    assert.equal((await stat(sessionFile)).mode & 0o777, 0o600)
    const sessionText = await readFile(sessionFile, 'utf8')
    const cached = JSON.parse(sessionText) as { endpoint: string; id: string }
    assert.equal(cached.endpoint, first.endpoint)
    assert(cached.id && !sessionText.includes(first.secret), 'Cached session must not contain a bearer secret')
    const afterCLIRead = await recent(resolved.id)
    assert.equal(afterCLIRead.action, 'read')
    assert.equal((await cliResult<FindingResult>(cli(['take', resolved.id]))).finding.state.stage, 'taken')
    assert.equal((await cliResult<FindingResult>(cli(['release', resolved.id]))).finding.state.stage, 'sent')
    const cliEvents = await cliResult<Activity>(cli(['activity', '--cursor', String(afterCLIRead.sequence), '--limit', '2']))
    assert.deepEqual(cliEvents.events.map(event => event.action), ['take', 'release'])
    assert(cliEvents.events.every(event => event.actor.kind === 'agent' && event.actor.agent.name === 'Proof CLI'))
    assert(!Object.hasOwn(await cliResult<FindingResult>(cli(['show', resolved.id])), 'screenshot'))
    assert.equal((await status()).connections.filter(agent => agent.name === 'Proof CLI').length, 1)
    console.log('PASS CLI validates inputs, reuses a private session file, returns JSON/PNG and records its own audit events')

    const readAccess = await config()
    const readonly = begin(readAccess, 'Proof read only')
    await approve('Proof read only', 'read', folderScope)
    await readonly.ready
    const readonlyTools = (await readonly.client.listTools()).tools
    assert.deepEqual(readonlyTools.map(item => item.name).sort(), readTools)
    assert.equal(readonlyTools.find(item => item.name === 'get_workspace_info')?.annotations?.readOnlyHint, true)
    const beforeInfoRead = await state()
    assert.deepEqual((await tool<WorkspaceInfoResult>(readonly.client, 'get_workspace_info')).value, expectedInfo)
    assert.deepEqual((await tool<WorkspaceInfoResult>(readonly.client, 'get_workspace_info', { limit: 1, offset: 1 })).value, { workspaces: [] })
    await assert.rejects(tool(readonly.client, 'get_workspace_info', { workspaceId: outsideState.activeWorkspaceId }), /not available in this agent scope/)
    await assert.rejects(tool(readonly.client, 'get_workspace_info', { workspaceId: review.activeWorkspaceId, info: outsideInfo }))
    assert.deepEqual(await state(), beforeInfoRead)
    const { value: listed } = await tool<{ findings: AgentFinding[] }>(readonly.client, 'list_findings')
    assert.deepEqual(new Set(listed.findings.map(item => item.id)), new Set([copied.id, resolved.id, taken.id, archived.id, sensitive.id]))
    const projected = listed.findings.find(item => item.id === resolved.id)!
    assert.equal(projected.sessionName, 'Admin fixture')
    assert(!JSON.stringify(projected).includes(admin.session), 'Agent reads must not expose the partition key')
    assert.equal(listed.findings.find(item => item.id === sensitive.id)?.sessionName, undefined)
    console.log('PASS scoped agent finding reads include session names without partition keys')
    const beforeReadOnlyAction = await finding(taken.id)
    await assert.rejects(tool(readonly.client, 'take_finding', { id: taken.id }))
    assert.deepEqual(await finding(taken.id), beforeReadOnlyAction)
    await assert.rejects(tool(readonly.client, 'get_finding', { id: outside.id }))
    const { value: safe, content } = await tool<FindingResult>(readonly.client, 'get_finding', { id: sensitive.id })
    assert.equal(safe.finding.id, sensitive.id)
    assert(Array.isArray(content) && content.every(part => part.type !== 'image'))
    const safeText = JSON.stringify({ safe, content })
    assert.doesNotMatch(safeText, /SYNTHETIC-|\/captures\/|"attrs"|"text"\s*:\s*"Login screen/)
    const { value: scopedActivity } = await tool<Activity>(readonly.client, 'get_activity')
    assert(!scopedActivity.events.some(event => event.findingId === outside.id))
    console.log('PASS refusal grants no session; read-only and folder scoping hold; sensitive capture has no PNG or page secrets')

    const manageAccess = await config()
    const manage = begin(manageAccess, 'Proof manager')
    await approve('Proof manager', 'manage')
    await manage.ready
    assert.equal(await rejectedSession(readAccess, manage.transport.sessionId!), 404, 'A different approval cannot use a live session')
    assert.deepEqual((await manage.client.listTools()).tools.map(item => item.name).sort(), tools)
    const call = <T>(name: string, args: Record<string, unknown> = {}) => tool<T>(manage.client, name, args).then(result => result.value)
    assert.deepEqual(await call<WorkspaceInfoResult>('get_workspace_info', { workspaceId: review.activeWorkspaceId }), expectedInfo)
    await assert.rejects(call('get_workspace_info', { workspaceId: outsideState.activeWorkspaceId }), /not available in this agent scope/)
    console.log('PASS MCP and CLI Workspace info reads respect approval scope and cannot edit the note')
    for (const name of ['get_finding', 'take_finding', 'archive_finding'])
      await assert.rejects(call(name, { id: outside.id }))
    assert.deepEqual(await finding(outside.id), excluded)
    const { cursor: from } = await call<Activity>('get_activity')
    await call('take_finding', { id: resolved.id })
    await call('take_finding', { id: taken.id })
    const reply = 'Updated the button copy in the fixture branch.'
    const link = `${base}/issue/proof-7`
    const fixed = await call<FindingResult>('resolve_finding', { id: resolved.id, reply, link })
    assert.deepEqual(fixed.finding.state, { stage: 'resolved', archived: false })
    assert.equal(fixed.finding.note, resolved.note)
    const archive = call<FindingResult>('archive_finding', { id: archived.id })
    void archive.catch(() => {})
    const archiveDialog = dialog('An agent wants to archive a finding')
    await archiveDialog.getByText(archived.note, { exact: true }).waitFor()
    assert.equal((await finding(archived.id)).archivedAt, undefined)
    assert(!(await call<Activity>('get_activity', { cursor: from })).events.some(event => event.action === 'archive'))
    await loc('#agent-archive-allow').click()
    assert.equal((await archive).finding.state.archived, true)
    await archiveDialog.waitFor({ state: 'hidden' })
    const firstPage = await call<Activity>('get_activity', { cursor: from, limit: 2 })
    const secondPage = await call<Activity>('get_activity', { cursor: firstPage.cursor })
    const events = [...firstPage.events, ...secondPage.events]
    assert.deepEqual(events.map(event => event.action), ['take', 'take', 'resolve', 'archive'])
    assert.equal(firstPage.cursor, events[1].sequence)
    assert.equal(secondPage.cursor, events.at(-1)!.sequence)
    assert(events.every((event, index) => event.actor.kind === 'agent' && event.actor.agent.name === 'Proof manager' &&
      Number.isFinite(Date.parse(event.at)) && (!index || event.sequence > events[index - 1].sequence)))
    assert.deepEqual([events[2].before.stage, events[2].after.stage, events[2].reply, events[2].link], ['taken', 'resolved', reply, link])
    assert.deepEqual([events[3].before.archived, events[3].after.archived], [false, true])
    assert.deepEqual(await call<Activity>('get_activity', { cursor: secondPage.cursor }), { events: [], cursor: secondPage.cursor })

    await loc('#filter-archive').selectOption('all')
    await card(resolved.id).getByText(reply, { exact: true }).scrollIntoViewIfNeeded()
    await card(resolved.id).getByText('Resolved', { exact: true }).waitFor()
    // The resolve link sits in the card's link row, marked as the agent's.
    assert.equal(await card(resolved.id).locator('.finding-links').getByRole('button', { name: `Agent: ${linkDisplay({ url: link })}`, exact: true }).getAttribute('title'), link)
    await card(taken.id).getByText(/Taken/).first().waitFor()
    await card(archived.id).getByRole('button', { name: 'Restore', exact: true }).waitFor()
    await shot('01-connected-default')
    await app().evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 800))
    await page().waitForFunction(() => innerWidth === 1280 && innerHeight === 800)
    assert(await loc('#agent-chip').isVisible())
    assert(await card(resolved.id).getByText('Resolved', { exact: true }).isVisible())
    assert(await page().evaluate(() => document.documentElement.scrollWidth === innerWidth))
    await shot('09-laptop')
    await app().evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900))
    await page().waitForFunction(() => innerWidth === 1440 && innerHeight === 900)
    console.log('PASS Agent controls and resolved cards fit 1280×800 without horizontal overflow')
    const history = card(resolved.id).locator('details.agent-history')
    await history.locator('summary').click()
    await history.getByText(/Proof manager/).first().waitFor()
    await history.getByText(/Resolved/i).first().waitFor()
    await shot('05-card-history')
    await history.locator('summary').click()

    await loc('#agent-activity-review').click()
    const activity = dialog('Agent activity')
    await activity.waitFor()
    assert.equal(await loc('#agent-activity-period').inputValue(), 'since')
    await loc('#agent-activity-scope').selectOption(folderScope)
    await loc('#agent-activity-list').getByText(/Proof manager/).first().waitFor()
    assert.doesNotMatch((await activity.textContent())!, /Outside workspace capture/)
    await shot('06-activity-many')
    for (const name of ['Reopen', 'Take back', 'Restore']) await activity.getByRole('button', { name, exact: true }).click()
    for (const [item, action] of [[resolved, 'reopen'], [taken, 'takeBack'], [archived, 'restore']] as const) {
      const event = await recent(item.id)
      assert.equal(event.actor.kind, 'reviewer')
      assert.equal(event.action, action)
      assert.deepEqual(event.after, { stage: 'sent', archived: false })
    }
    assert.equal((await state()).agentSeen ?? 0, 0)
    await loc('#agent-mark-seen').click()
    await page().waitForFunction(() => window.review.load().then(({ state }) => !!state.agentSeen && state.agentSeen === state.activityCursor))
    if (await activity.isVisible()) await loc('#agent-activity-close').click()
    console.log('PASS take/resolve/archive show state, reply/link and append-only paged audit; reviewer undo and mark-seen are persisted')

    for (const [item, outcome] of [[resolved, 'reopen'], [taken, 'keep resolved']] as const) {
      await call('take_finding', { id: item.id })
      await card(item.id).getByRole('button', { name: 'Edit note', exact: true }).click()
      const edit = loc('#note-dialog')
      const edited = `${item.note} (reviewer follow-up)`
      await loc('#note-text').fill(edited)
      await call('resolve_finding', { id: item.id, reply: 'Resolved while the note was open.' })
      const save = edit.getByRole('button', { name: `Save and ${outcome}`, exact: true })
      await save.waitFor()
      assert.equal(await loc('#note-text').inputValue(), edited)
      assert.equal((await finding(item.id)).note, item.note)
      if (outcome === 'reopen') await shot('07-conflict-while-editing')
      await save.click()
      await edit.waitFor({ state: 'hidden' })
      const saved = await finding(item.id)
      assert.equal(saved.note, edited)
      assert.equal(Boolean(saved.resolution), outcome === 'keep resolved')
      assert(saved.history?.some(event => event.reply === 'Resolved while the note was open.'))
      assert.equal(saved.history?.at(-1)?.action, outcome === 'reopen' ? 'reopen' : 'resolve')
    }
    console.log('PASS both concurrent note-save choices preserve reviewer text and retain the agent reply in audit')
    await cliResult<FindingResult>(cli(['take', copied.id]))
    const cliFixed = await cliResult<FindingResult>(cli(['resolve', copied.id, '--reply', 'Checked from the CLI.']))
    assert.equal(cliFixed.finding.state.stage, 'resolved')
    const cliArchive = cli(['archive', copied.id])
    await dialog('An agent wants to archive a finding').getByText(copied.note, { exact: true }).waitFor()
    await loc('#agent-archive-allow').click()
    assert.equal((await cliResult<FindingResult>(cliArchive)).finding.state.archived, true)
    assert.equal((await recent(copied.id)).action, 'archive')
    console.log('PASS CLI resolve and archive use the same approval, mutation and audit path')

    await loc('#agent-chip').click()
    const popover = loc('#agent-popover')
    await popover.getByText('Proof manager', { exact: true }).waitFor()
    await shot('04-agents-popover-disconnect')
    await popover.getByRole('button', { name: 'Pause changes', exact: true }).click()
    await page().waitForFunction(() => window.review.agentStatus().then(status => status.paused))
    const beforePause = await finding(resolved.id)
    await assert.rejects(call('take_finding', { id: resolved.id }), /pause/i)
    assert.deepEqual(await finding(resolved.id), beforePause)
    assert.equal((await call<FindingResult>('get_finding', { id: resolved.id })).finding.id, resolved.id)
    if (!(await popover.isVisible())) await loc('#agent-chip').click()
    await popover.getByRole('button', { name: 'Resume changes', exact: true }).click()
    await page().waitForFunction(() => window.review.agentStatus().then(status => !status.paused))
    if (!(await popover.isVisible())) await loc('#agent-chip').click()
    const readSession = readonly.transport.sessionId!
    assert(readSession)
    await popover.locator('.agent-connection').filter({ hasText: 'Proof read only' }).getByRole('button', { name: 'Disconnect now', exact: true }).click()
    assert.equal(await rejectedSession(readAccess, readSession), 404)
    assert((await status()).approvals.some(agent => agent.name === 'Proof read only'), 'Disconnect keeps the approval')
    if (await popover.isVisible()) await loc('#agent-chip').click()

    await call('take_finding', { id: resolved.id })
    await call('take_finding', { id: archived.id })
    const lostSession = manage.transport.sessionId!
    assert(lostSession)
    await manage.transport.terminateSession()
    assert.equal(await rejectedSession(manageAccess, lostSession), 404)
    const loss = dialog('An agent dropped out')
    await loss.getByText('Retire the outdated banner', { exact: true }).waitFor()
    await loss.getByText(/Review button needs clearer copy/).waitFor()
    await shot('08-error-agent-lost')
    await loc('#agent-loss-release').click()
    await loss.waitFor({ state: 'hidden' })
    for (const item of [resolved, archived]) {
      assert.equal((await finding(item.id)).takenBy, undefined)
      const event = await recent(item.id)
      assert.equal(event.actor.kind, 'reviewer')
      assert.deepEqual([event.action, event.before.stage, event.after.stage], ['takeBack', 'taken', 'sent'])
    }
    await loc('#agent-chip').click()
    await popover.getByRole('button', { name: 'Disconnect all', exact: true }).click()
    await loc('#agent-chip').waitFor({ state: 'hidden' })
    assert.equal(await rejectedSession(first, cached.id), 404)
    console.log('PASS pause blocks management; disconnect one/all ends live sessions and DELETE loss releases held findings')

    const priorAccess = await config()
    const prior = begin(priorAccess, 'Proof relaunch')
    await approve('Proof relaunch', 'read', folderScope)
    await prior.ready
    const priorId = prior.transport.sessionId!
    assert(priorId)
    const priorApproval = (await status()).approvals.find(item => item.name === 'Proof relaunch')!
    assert(priorApproval)
    const priorState = await state()
    const disk = JSON.parse(await readFile(join(data, 'state.json'), 'utf8')) as AppState
    const priorFindings = JSON.parse(JSON.stringify(priorState.findings)) as AppState['findings']
    assert.deepEqual(disk.findings, priorFindings)
    assert.equal(disk.activityCursor, priorState.activityCursor)
    assert.equal(disk.agentSeen, priorState.agentSeen)
    await fixture.relaunch()
    assert.equal((await status()).connections.length, 0)
    assert((await status()).askBeforeArchive)
    assert.deepEqual((await status()).approvals.find(item => item.id === priorApproval.id), priorApproval)
    const restoredState = await state()
    assert.deepEqual(restoredState.findings, priorFindings)
    assert.equal(restoredState.activityCursor, priorState.activityCursor)
    assert.equal(restoredState.agentSeen, priorState.agentSeen)
    const next = await config(priorApproval.id)
    assert(next.secret === priorAccess.secret, 'Approved credentials survive restart')
    assert.equal(await rejectedSession(next, priorId), 404)
    const remembered = begin(next, 'Proof client name changed')
    await remembered.ready
    const live = await status()
    assert.equal(live.prompts.length, 0)
    assert.deepEqual(live.connections.map(({ connectedAt: _at, ...approval }) => approval), [priorApproval])
    assert.deepEqual((await remembered.client.listTools()).tools.map(item => item.name).sort(), readTools)
    await assert.rejects(tool(remembered.client, 'get_finding', { id: outside.id }))
    const { value: replay } = await tool<Activity>(remembered.client, 'get_activity', { cursor: priorState.agentSeen })
    assert.equal(replay.cursor, priorState.activityCursor)
    assert(replay.events.some(event => event.action === 'takeBack' && event.findingId === resolved.id && event.actor.kind === 'reviewer'))
    console.log('PASS relaunch remembers approvals, permissions, scope, archive preference, finding history and cursors, not sessions')

    await loc('#app-more').click()
    await button('Agents').click()
    assert.equal(await loc('#agent-client').inputValue(), 'other', 'The last client is remembered across restarts')
    await loc('#agent-mcp-config').waitFor({ state: 'hidden' })
    const saved = loc(`#agent-list [data-agent-id="${priorApproval.id}"]`)
    assert.match((await saved.textContent())!, /Connected.*Read only.*Scoped fixtures/)
    await shot('10-saved-approvals')
    const rememberedSessionId = remembered.transport.sessionId!
    await saved.getByRole('button', { name: 'Disconnect Proof relaunch', exact: true }).click()
    await saved.getByText(/Approved · Read only/).waitFor()
    assert.equal(await rejectedSession(next, rememberedSessionId), 404)
    const reconnected = begin(next, 'Proof client name changed again')
    await reconnected.ready
    await saved.getByText(/Connected · Read only/).waitFor()
    page().once('dialog', confirmation => { void confirmation.accept() })
    await saved.getByRole('button', { name: 'Revoke Proof relaunch', exact: true }).click()
    await loc('#agent-settings-message').filter({ hasText: 'Agent approval revoked.' }).waitFor()
    assert(!(await status()).approvals.some(item => item.id === priorApproval.id))
    assert.equal(await rejectedSession(next, reconnected.transport.sessionId!), 401)
    assert.equal(await postStatus(next.endpoint, { authorization: `Bearer ${next.secret}` }, 'initialize', init), 401)
    const remaining = begin({ endpoint: next.endpoint, secret: manageAccess.secret }, 'Proof manager')
    await remaining.ready
    assert.deepEqual((await remaining.client.listTools()).tools.map(item => item.name).sort(), tools)
    console.log('PASS revoking one saved approval rejects its session and credential while other approvals still connect')
    await loc('#agent-advanced summary').click()
    page().once('dialog', confirmation => { void confirmation.accept() })
    await loc('#agent-rotate-secret').click()
    await loc('#agent-settings-message').filter({ hasText: /Secret rotated/ }).waitFor()
    assert.equal((await status()).connections.length, 0)
    assert.equal((await status()).approvals.length, 0)
    const rotated = await config()
    assert(rotated.secret !== manageAccess.secret, 'Rotation must replace credentials without printing them')
    assert.equal(await postStatus(rotated.endpoint, { authorization: `Bearer ${manageAccess.secret}` }, 'initialize', init), 401)
    assert.equal(await rejectedSession({ ...manageAccess, endpoint: rotated.endpoint }, remaining.transport.sessionId!), 401)
    assert.equal(await postStatus(rotated.endpoint, { authorization: `Bearer ${readAccess.secret}` }, 'initialize', init), 401)
    await loc('#agent-settings-close').click()
    console.log('PASS rotating secrets erases saved approvals and invalidates their credentials and live sessions')
  } finally {
    await Promise.all(clients.map(client => client.close()))
  }
}
