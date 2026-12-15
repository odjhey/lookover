import assert from 'node:assert/strict'
import { mkdir, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { setTimeout as delay } from 'node:timers/promises'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { ElectronApplication, Locator, Page } from 'playwright'
import type { AppState, ExportFinding } from '../src/shared/model'
import type { AnswerValue, ThreadAnswer, ThreadEntry } from '../src/shared/threads'

interface Fixture {
  page(): Page
  app(): ElectronApplication
  data: string
  base: string
  addPaneAt(label: string, url: string): Promise<void>
  guestIds(): Promise<number[]>
  waitRole(id: number, role: string): Promise<void>
  annotate(index: number, selector: string, note: string): Promise<void>
  relaunch(): Promise<void>
}

const shots = '/tmp/lookover-threads'
const singleText = 'Which wording should the banner use?'
const multipleText = 'Which panels should show the new summary?'
const marks = ['<b>Literal question</b>', '<i>Literal option</i>', '<code>Literal explanation</code>', '<img src=x onerror=example> https://app.example.test/thread']
const singleOptions = [
  { label: 'Save changes', explanation: 'Names what will happen.', recommended: true },
  { label: 'Continue', explanation: 'Matches the next step.' }
]

type Read = { finding: { id: string; thread: ThreadEntry[] } }
type Listed = { findings: { id: string; thread?: ThreadEntry[] }[] }

export async function proveThreads(f: Fixture): Promise<void> {
  await mkdir(shots, { recursive: true })
  const loc = (selector: string) => f.page().locator(selector)
  const state = (): Promise<AppState> => f.page().evaluate(() => window.review.load().then(({ state }) => state))
  const get = async (id: string) => (await state()).findings.find(item => item.id === id)!
  const config = () => f.page().evaluate(() => window.review.agentConfig())
  const button = (name: string, scope: Page | Locator = f.page()) => scope.getByRole('button', { name, exact: true })
  const card = (id: string) => loc(`#queue article[data-finding-id="${id}"]`)
  const thread = (host: Locator) => host.getByRole('region', { name: 'Finding thread' })
  const shot = (name: string, target?: Locator) => {
    const options = { path: join(shots, `${name}.png`) }
    return target ? target.screenshot(options) : f.page().screenshot(options)
  }
  const clients: Client[] = []
  const approve = async (name: string, permission: 'manage' | 'read') => {
    const dialog = f.page().getByRole('dialog', { name: 'An agent wants to connect' })
    await dialog.getByText(name, { exact: true }).first().waitFor()
    await loc('#agent-approval-permission').selectOption(permission)
    await button('Allow', dialog).click()
    await dialog.waitFor({ state: 'hidden' })
  }
  const connect = async (name: string, permission: 'manage' | 'read') => {
    const { endpoint, secret } = await config()
    const client = new Client({ name, version: 'fixture' })
    clients.push(client)
    const ready = client.connect(new StreamableHTTPClientTransport(new URL(endpoint), {
      requestInit: { headers: { authorization: `Bearer ${secret}` } },
      fetch: (input, init) => fetch(input, { ...init, proxy: false, redirect: 'error' })
    }), { timeout: 15_000 })
    void ready.catch(() => {})
    await approve(name, permission)
    await ready
    return client
  }
  const call = async <T>(client: Client, name: string, args: Record<string, unknown> = {}): Promise<T> => {
    const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 12_000 })
    if (result.isError) {
      const content = Array.isArray(result.content) ? result.content : []
      throw new Error(content.find(item => item.type === 'text')?.text ?? `MCP rejected ${name}`)
    }
    return result.structuredContent as T
  }
  const note = async (note: string) => {
    await loc('#general-note').click()
    await loc('#general-text').fill(note)
    await button('Save general note').click()
    await loc('#general-dialog').waitFor({ state: 'hidden' })
    return (await state()).findings.find(item => item.note === note)!.id
  }
  const comment = async (host: Locator, text: string, reply?: Locator) => {
    if (reply) await button('Reply', reply).click()
    else await button('Add comment', host).click()
    await host.getByRole('textbox', { name: reply ? 'Your reply' : 'Your comment', exact: true }).fill(text)
    await button('Post comment', host).click()
    await thread(host).locator('.thread-prose').filter({ hasText: text }).waitFor()
  }
  const readAnswers = async (client: Client, id: string) =>
    (await call<Read>(client, 'get_finding', { id })).finding.thread.filter(entry => entry.kind === 'answer')
  const assertValue = (answer: ThreadAnswer, value: AnswerValue) => assert.deepEqual(answer.value, value)
  const selectChoice = (host: Locator, role: 'radio' | 'checkbox', name: string | RegExp) => thread(host).getByRole(role, { name }).click()
  const openNav = async (note: string) => {
    await loc('#open-navigator').click()
    const nav = loc('#navigator')
    await nav.waitFor()
    const group = nav.getByRole('treeitem', { name: 'Workspace notes', exact: true })
    if (await group.getAttribute('aria-expanded') === 'false') await group.locator(':scope > .navigator-row > .navigator-toggle').click()
    await nav.getByRole('treeitem', { name: note, exact: true }).locator(':scope > .navigator-row').click()
    return loc('#navigator-detail article')
  }
  const closeNav = () => button('Close Navigator', loc('#navigator')).click()
  const assertLiteral = async (host: Locator) => {
    const section = thread(host)
    const text = await section.textContent()
    for (const mark of marks) assert(text?.includes(mark), `Text stays literal: ${mark}`)
    assert.equal(await section.locator('b, i, code, img, a').count(), 0)
  }

  const outside = await note('A note in another workspace')
  await comment(card(outside), 'Private workspace discussion')
  await loc('#workspace-switcher-button').click()
  await button('Open Library').click()
  await button('New workspace', loc('#workspace-library')).click()
  await f.page().getByRole('textbox', { name: 'Workspace name', exact: true }).fill('Thread review')
  await button('Create workspace').click()
  await loc('#workspace-name').getByText('Thread review', { exact: true }).waitFor()
  if (await loc('#workspace-library').isVisible()) await button('Close Library', loc('#workspace-library')).click()

  const single = await note('Review banner wording')
  const multiple = await note('Review new summary panels')
  const free = await note('Supply reviewer instructions')
  const literal = await note('Check literal discussion text')
  const archived = await note('Retire the old wording')
  await f.addPaneAt('Reviewer fixture', `${f.base}/`)
  await f.waitRole((await f.guestIds())[0], 'anonymous')
  await f.annotate(0, '#action', 'Review action confirmation')
  const binary = (await state()).findings.find(item => item.note === 'Review action confirmation')!.id
  try {
    const manage = await connect('Juniper agent', 'manage')
    const ask = (id: string, text: string, type: string, options?: typeof singleOptions | { label: string; explanation?: string }[]) =>
      call<{ entry: ThreadEntry }>(manage, 'ask_about_finding', { id, text, type, ...(options ? { options } : {}) })
    const question = (await ask(single, singleText, 'single', singleOptions)).entry
    assert.equal(question.author.kind === 'agent' && question.author.name, 'Juniper agent')
    const firstComment = (await call<{ entry: ThreadEntry }>(manage, 'comment_on_finding', {
      id: single, text: 'The button label is still open.', replyTo: question.id })).entry
    assert.equal(firstComment.replyTo, question.id)
    await card(single).getByText('Waiting on you', { exact: true }).waitFor()
    assert.equal(await loc('#findings-waiting-count').textContent(), '1 waiting on you')
    await card(single).getByText('Recommended', { exact: true }).waitFor()
    await shot('01-single-choice-recommended', card(single))
    assert.match((await loc('#agent-activity-count').textContent())!, /2 agent changes since you last looked/)
    await button('Review agent activity').click()
    await loc('#agent-activity-list').getByText('Asked a question', { exact: true }).waitFor()
    await loc('#agent-activity-list').getByText('Commented', { exact: true }).waitFor()
    await loc('#agent-activity-close').click()
    await loc('#agent-activity').waitFor({ state: 'hidden' })

    // Exercise CLI writes too, with a separate approval and a reusable local session.
    const access = await config()
    const cli = async <T>(args: string[]): Promise<T> => {
      const child = Bun.spawn([process.execPath, resolve('scripts/lookover.ts'), ...args], {
        stdout: 'pipe', stderr: 'pipe', timeout: 15_000,
        env: { ...process.env, LOOKOVER_URL: access.endpoint, LOOKOVER_SECRET: access.secret,
          LOOKOVER_SESSION_FILE: join(f.data, 'threads-cli.json'), LOOKOVER_AGENT_NAME: 'Maple CLI' }
      })
      const [status, output, diagnostic] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()])
      assert.equal(status, 0, diagnostic)
      return JSON.parse(output) as T
    }
    const asking = cli<{ entry: ThreadEntry }>(['ask', multiple, '--type', 'multiple', '--text', multipleText,
      '--options', JSON.stringify([{ label: 'Overview' }, { label: 'Activity' }, { label: 'Settings' }])])
    void asking.catch(() => {})
    await approve('Maple CLI', 'manage')
    const multiQuestion = (await asking).entry
    const cliComment = await cli<{ entry: ThreadEntry }>(['comment', multiple, '--text', 'Use the dashboard terminology.', '--reply-to', multiQuestion.id])
    assert.equal(cliComment.entry.replyTo, multiQuestion.id)
    await ask(archived, 'Keep this archived question?', 'yes-no')
    await card(archived).getByText('Waiting on you', { exact: true }).waitFor()
    assert.equal(await loc('#findings-waiting-count').textContent(), '3 waiting on you')
    await button('Archive', card(archived)).click()
    await card(archived).waitFor({ state: 'hidden' })
    assert.equal(await loc('#findings-waiting-count').textContent(), '2 waiting on you')
    assert.equal((await get(archived)).thread?.[0].kind, 'question')
    const open = await call<Listed>(manage, 'list_findings', { unanswered: true })
    assert.deepEqual(new Set(open.findings.map(item => item.id)), new Set([single, multiple]))
    const includingArchived = await cli<Listed>(['list', '--unanswered', '--archive', 'all'])
    assert.deepEqual(new Set(includingArchived.findings.map(item => item.id)), new Set([single, multiple, archived]))
    const filter = f.page().getByRole('checkbox', { name: 'Needs my answer', exact: true })
    await filter.click()
    assert.deepEqual(new Set(await loc('#queue article').evaluateAll(cards => cards.map(card => (card as HTMLElement).dataset.findingId))), new Set([single, multiple]))
    await loc('#queue').evaluate(queue => { queue.scrollTop = 0 })
    await shot('06-needs-my-answer-filter')
    await filter.click()
    console.log('PASS Waiting on you marks and counts active findings; Needs my answer and activity show the right findings and events')

    const sc = card(single)
    await selectChoice(sc, 'radio', /^Save changes/)
    await button('Post answer', sc).click()
    await thread(sc).locator('[data-thread-kind="answer"]').getByText('Save changes', { exact: true }).waitFor()
    await shot('02-answered', sc)
    const initial = (await get(single)).thread!.find(entry => entry.kind === 'answer')!
    // List returns no thread and must not lock an answer, even with the unread filter.
    const listUnread = async (client: Client) => (await call<Listed>(client, 'list_findings', { answeredSinceRead: true })).findings
    const firstUnread = await listUnread(manage)
    assert.deepEqual(firstUnread.map(item => item.id), [single])
    assert(firstUnread.every(item => item.thread === undefined))
    await button('Change answer', sc).click()
    await selectChoice(sc, 'radio', /^Continue/)
    await button('Save answer', sc).click()
    await thread(sc).locator('[data-thread-kind="answer"]').getByText('Continue', { exact: true }).waitFor()
    assert.equal((await get(single)).thread!.find(entry => entry.kind === 'answer')!.id, initial.id)
    assert.equal((await get(single)).history!.at(-1)!.action, 'changeAnswer')
    const [locked] = await readAnswers(manage, single)
    assert.equal(locked.id, initial.id)
    assertValue(locked, { choices: [1] })
    assert.equal((await listUnread(manage)).length, 0)
    assert.deepEqual((await cli<Listed>(['list', '--answered-since-read'])).findings.map(item => item.id), [single])
    const cliRead = await cli<Read>(['show', single])
    assert.deepEqual(cliRead.finding.thread.find(entry => entry.kind === 'answer'), locked)
    assert.equal((await cli<Listed>(['list', '--answered-since-read'])).findings.length, 0)
    const approval = await f.page().evaluate(() => window.review.agentStatus())
    const storedAnswer = (await get(single)).thread!.find(entry => entry.kind === 'answer')!
    for (const name of ['Juniper agent', 'Maple CLI']) {
      const agent = approval.approvals.find(item => item.name === name)!
      assert(Number.isFinite(Date.parse(storedAnswer.reads?.[agent.id] ?? '')))
    }
    console.log('PASS reviewer answers a recommended single-choice question on the card; MCP and CLI read it')

    await button('Change answer', sc).click()
    await sc.getByText('An agent read your answer. Your change will be posted as a new answer.', { exact: true }).waitFor()
    await selectChoice(sc, 'radio', /^Save changes/)
    await button('Save answer', sc).click()
    await sc.getByText('Superseded', { exact: true }).waitFor()
    await shot('03-superseded', sc)
    const [unchanged, replacement] = await readAnswers(manage, single)
    assert.deepEqual(unchanged, locked)
    assert.equal(replacement.supersedes, unchanged.id)
    assertValue(replacement, { choices: [0] })
    assert.deepEqual((await get(single)).history!.filter(event => ['answer', 'changeAnswer'].includes(event.action)).map(event => event.action),
      ['answer', 'changeAnswer', 'answer'])
    console.log('PASS editing before a read replaces the answer in place; editing afterward keeps the superseded answer and history')

    await comment(sc, 'I confirmed the wording with the team.', thread(sc).locator('[data-thread-kind="answer"]').last())
    const reviewerReply = (await get(single)).thread!.at(-1)!
    assert.equal(reviewerReply.replyTo, replacement.id)
    await call(manage, 'comment_on_finding', { id: single, text: 'Thanks for confirming.', replyTo: reviewerReply.id })
    await sc.getByText('Juniper agent', { exact: true }).last().waitFor()
    await button('Show all (3 more)', sc).click()
    await thread(sc).locator('blockquote').getByText('You: I confirmed the wording with the team.', { exact: true }).waitFor()

    const mc = card(multiple)
    await selectChoice(mc, 'checkbox', 'Overview')
    await selectChoice(mc, 'checkbox', 'Activity')
    await selectChoice(mc, 'checkbox', 'Other…')
    await mc.getByRole('textbox', { name: 'Your other answer' }).fill('Billing history')
    await shot('04-multiple-choice-other', mc)
    await button('Post answer', mc).click()
    await mc.getByRole('button', { name: 'Change answer', exact: true }).waitFor()
    assertValue((await readAnswers(manage, multiple))[0], { choices: [0, 1], other: 'Billing history' })

    await ask(binary, 'Should the action ask for confirmation?', 'yes-no')
    const bc = card(binary)
    await selectChoice(bc, 'radio', 'No')
    await button('Post answer', bc).click()
    await button('Change answer', bc).waitFor()
    assertValue((await readAnswers(manage, binary))[0], { choices: [1] })
    await button('Change answer', bc).click()
    await selectChoice(bc, 'radio', 'Other…')
    await bc.getByRole('textbox', { name: 'Your other answer' }).fill('Only on the first use')
    await button('Save answer', bc).click()
    await bc.getByText('Superseded', { exact: true }).waitFor()
    assertValue((await readAnswers(manage, binary))[1], { other: 'Only on the first use' })

    await ask(free, 'What should the empty view tell the reviewer?', 'text')
    const nav = await openNav('Supply reviewer instructions')
    await nav.getByText('Waiting on you', { exact: true }).waitFor()
    await nav.getByRole('textbox', { name: 'Your answer', exact: true }).fill('Start by choosing a workspace.')
    await shot('05-navigator-answering')
    await button('Post answer', nav).click()
    await nav.getByText('Start by choosing a workspace.', { exact: true }).waitFor()
    await closeNav()
    assertValue((await readAnswers(manage, free))[0], { text: 'Start by choosing a workspace.' })
    console.log('PASS multiple choice, yes/no, free text and Other round-trip through an agent read')
    console.log('PASS the Navigator detail card answers a question by mouse')

    await ask(literal, marks[0], 'single', [{ label: marks[1], explanation: marks[2] }, { label: 'Keep it literal' }])
    await call(manage, 'comment_on_finding', { id: literal, text: marks[3] })
    const lc = card(literal)
    await thread(lc).locator('.thread-prose').filter({ hasText: marks[3] }).waitFor()
    await assertLiteral(lc)
    await shot('07-literal-markup', lc)
    const literalNav = await openNav('Check literal discussion text')
    await assertLiteral(literalNav)
    await closeNav()
    await selectChoice(lc, 'radio', /Literal option/)
    await button('Post answer', lc).click()
    await button('Change answer', lc).waitFor()

    const readOnly = await connect('Willow reader', 'read')
    assertValue((await readAnswers(readOnly, single)).at(-1)!, { choices: [0] })
    const askArgs = { id: single, text: 'May I ask?', type: 'yes-no' }
    const commentArgs = { id: single, text: 'May I comment?' }
    for (const [name, args] of [['ask_about_finding', askArgs], ['comment_on_finding', commentArgs]] as const)
      await assert.rejects(call(readOnly, name, args), /not found|unknown|read only/i)
    await loc('#agent-chip').click()
    await button('Pause changes', loc('#agent-popover')).click()
    await button('Resume changes', loc('#agent-popover')).waitFor()
    await assert.rejects(call(manage, 'ask_about_finding', askArgs), /paused agent changes/)
    await assert.rejects(call(manage, 'comment_on_finding', commentArgs), /paused agent changes/)
    await button('Resume changes', loc('#agent-popover')).click()
    await loc('#agent-chip').click()
    console.log('PASS Read only can read threads but cannot comment or ask; Pause changes refuses both writes')
    await assert.rejects(call(manage, 'get_finding', { id: outside }), /not available in this agent scope/)
    await assert.rejects(call(manage, 'comment_on_finding', { ...commentArgs, id: outside }), /not available in this agent scope/)
    await assert.rejects(call(manage, 'ask_about_finding', { ...askArgs, id: outside }), /not available in this agent scope/)
    assert(!(await call<Listed>(manage, 'list_findings')).findings.some(item => item.id === outside))
    assert.equal((await get(outside)).thread?.length, 1)
    console.log('PASS out-of-scope agents cannot see or write a finding thread')

    const waitClipboard = async (match: string) => {
      const deadline = Date.now() + 5000
      for (;;) {
        const text = await f.app().evaluate(({ clipboard }) => clipboard.readText())
        if (text.includes(match)) return text
        assert(Date.now() < deadline, `Clipboard did not contain ${match}`)
        await delay(50)
      }
    }
    await button('Copy', lc).click()
    const literalCopy = await waitClipboard(marks[0])
    for (const mark of marks) assert(literalCopy.includes(mark))
    // Card Copy, batch Copy and both export formats are driven by actual shell controls.
    await button('Copy', mc).click()
    const multipleCopy = await waitClipboard('Billing history')
    assert(multipleCopy.includes('Which panels should show the new summary?'))
    for (const id of [single, multiple, literal]) await card(id).locator('.finding-heading input[type=checkbox]').check()
    await loc('#copy-agent').click()
    await f.page().waitForFunction(() => document.querySelector('#status')?.textContent?.includes('Copied'))
    const batchCopy = await f.app().evaluate(({ clipboard }) => clipboard.readText())
    const previousExport = (await state()).lastExport
    for (const id of [single, multiple, literal]) await card(id).locator('.finding-heading input[type=checkbox]').check()
    await loc('#export').click()
    await f.page().waitForFunction(before => window.review.load().then(({ state }) => state.lastExport !== before), previousExport)
    const folder = (await state()).lastExport!
    const md = await readFile(join(folder, 'findings.md'), 'utf8')
    const json = JSON.parse(await readFile(join(folder, 'findings.json'), 'utf8')) as { findings: ExportFinding[] }
    const threadJSON = json.findings.find(item => item.id === single)?.thread
    assert(threadJSON?.some(entry => entry.kind === 'answer' && entry.superseded && entry.choices?.includes('Continue')))
    assert(threadJSON?.some(entry => entry.kind === 'answer' && !entry.superseded && entry.choices?.includes('Save changes')))
    assert(threadJSON?.some(entry => entry.kind === 'question' && entry.options?.[0].recommended))
    for (const output of [batchCopy, md, JSON.stringify(json)]) {
      for (const text of [...marks, singleText, 'Names what will happen.', 'Billing history', 'I confirmed the wording with the team.'])
        assert(output.includes(text), text)
      for (const item of (await state()).findings.flatMap(item => item.thread ?? [])) assert(!output.includes(item.id), 'Hand-offs omit local thread IDs')
    }
    console.log('PASS question, option, explanation and comment markup stays literal in both cards and hand-offs')
    console.log('PASS Copy, Copy for agent and JSON/Markdown Export include the thread, options and chosen answers')

    const before = (await get(single)).thread
    await Promise.allSettled(clients.map(client => client.close()))
    await f.relaunch()
    assert.deepEqual((await get(single)).thread, before)
    await button('Show all (3 more)', card(single)).click()
    await card(single).getByText('Superseded', { exact: true }).waitFor()
    console.log('PASS finding threads, read locks and superseded answers survive relaunch')
  } finally {
    await Promise.allSettled(clients.map(client => client.close()))
  }
}
