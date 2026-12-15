import { expect, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { prepareWorkspaceFile, prepareWorkspaceImport } from '../src/main/workspace-file'
import { changeFinding } from '../src/shared/agent-findings'
import { storedState } from '../src/shared/library'
import { initialState, prepareExport } from '../src/shared/logic'
import type { Finding, GeneralFinding } from '../src/shared/model'
import { stateSchema } from '../src/shared/schema'
import { commentInput, hasUnansweredQuestion, hasUnreadAnswer, needsMyAnswer, questionInput, reviewerThreadCommand,
  THREAD_LIMIT, writeThread, type AnswerValue, type ThreadEntry } from '../src/shared/threads'

const state = initialState()
const first = '2026-12-10T09:00:00.000Z'
const second = '2026-12-10T09:10:00.000Z'
const third = '2026-12-10T09:20:00.000Z'
const reviewer = { kind: 'reviewer' } as const
const writer = { kind: 'agent', name: 'Tern fixture' } as const
const reader = { kind: 'agent', agent: { id: randomUUID(), name: 'Pipit fixture', program: 'Proof' } } as const
const finding: GeneralFinding = { id: randomUUID(), workspaceId: state.activeWorkspaceId, kind: 'general', note: 'Compare buttons', timestamp: first }
const post = (thread: ThreadEntry[] = []) => writeThread(thread, { kind: 'question', type: 'single', text: 'Which button?',
  options: [{ label: 'Save', recommended: true }, { label: 'Submit' }] }, writer, first, randomUUID)
const answer = (thread: ThreadEntry[], questionId: string, value: AnswerValue, at = first) =>
  writeThread(thread, { kind: 'answer', findingId: finding.id, questionId, value }, reviewer, at, randomUUID)

test('PASS thread validation trims text and enforces entry, question, option and answer limits', () => {
  expect(commentInput.parse({ text: ` ${'x'.repeat(4000)} ` }).text).toHaveLength(4000)
  for (const text of ['  ', 'x'.repeat(4001)]) expect(commentInput.safeParse({ text }).success).toBe(false)
  const acceptable = { type: 'single', text: ` ${'q'.repeat(2000)} `,
    options: [{ label: 'A'.repeat(120), explanation: 'x'.repeat(280), recommended: true }, { label: ' B ' }] }
  expect(questionInput.parse(acceptable).options?.[1]).toEqual({ label: 'B' })
  for (const invalid of [
    { text: ' ' }, { text: 'q'.repeat(2001) }, { options: [{ label: 'A' }] },
    { options: Array.from({ length: 11 }, (_, i) => ({ label: String(i) })) },
    { options: [{ label: ' ' }, { label: 'B' }] }, { options: [{ label: 'A'.repeat(121) }, { label: 'B' }] },
    { options: [{ label: 'A', explanation: 'x'.repeat(281) }, { label: 'B' }] },
    { options: [{ label: 'A', explanation: ' ' }, { label: 'B' }] },
    { options: [{ label: 'A', recommended: true }, { label: 'B', recommended: true }] },
    { type: 'yes-no' }, { type: 'multiple' }
  ]) expect(questionInput.safeParse({ ...acceptable, ...invalid }).success).toBe(false)
  const question = post()
  for (const field of ['text', 'other']) {
    const input = { kind: 'answer', findingId: finding.id, questionId: question.entry.id }
    expect(reviewerThreadCommand.parse({ ...input, value: { [field]: ` ${'x'.repeat(4000)} ` } }).kind).toBe('answer')
    for (const text of ['  ', 'x'.repeat(4001)])
      expect(reviewerThreadCommand.safeParse({ ...input, value: { [field]: text } }).success).toBe(false)
  }
  for (const value of [{}, { choices: [0, 1] }, { choices: [2] }, { choices: [0, 0] }, { choices: [0], other: 'Another' }])
    expect(() => answer(question.thread, question.entry.id, value)).toThrow()
  expect(() => writeThread(question.thread, { kind: 'comment', text: 'Wrong thread', replyTo: randomUUID() }, writer, first, randomUUID))
    .toThrow('Reply to an entry in this thread.')
  const original = answer(question.thread, question.entry.id, { choices: [0] })
  let full = original.thread
  while (full.length < THREAD_LIMIT) full = writeThread(full, { kind: 'comment', text: 'An observation' }, writer, first, randomUUID).thread
  expect(() => post(full)).toThrow('200-entry limit')
  expect(() => writeThread(full, { kind: 'comment', text: 'One too many' }, reviewer, first, randomUUID)).toThrow('200-entry limit')
  expect(answer(full, question.entry.id, { choices: [1] }).entry.id).toBe(original.entry.id)
  const locked = changeFinding({ ...finding, thread: full }, { action: 'read', includeThread: true }, reader, second, 1)
  expect(() => answer(locked.thread!, question.entry.id, { choices: [0] })).toThrow('200-entry limit')
})

test('PASS answer lock, supersession, unread answers per approval, and unanswered predicates', () => {
  const question = post()
  const qid = question.entry.id
  const waiting = { ...finding, thread: question.thread }
  expect(needsMyAnswer(waiting)).toBe(true)
  expect(hasUnansweredQuestion({ ...waiting, archivedAt: first })).toBe(true)
  expect(needsMyAnswer({ ...waiting, archivedAt: first })).toBe(false)
  const original = answer(question.thread, qid, { choices: [0] })
  const replied = changeFinding(waiting, original, reviewer, first, 1)
  const listed = changeFinding(replied, { action: 'read' }, reader, second, 2)
  expect(hasUnansweredQuestion(listed)).toBe(false)
  expect(hasUnreadAnswer(listed, reader.agent.id)).toBe(true)
  const edit = answer(listed.thread!, qid, { choices: [1] }, second)
  expect(edit.entry).toMatchObject({ id: original.entry.id, at: first, updatedAt: second, value: { choices: [1] } })
  expect(edit.thread).toHaveLength(2)
  const edited = changeFinding(listed, edit, reviewer, second, 3)
  const locked = changeFinding(edited, { action: 'read', includeThread: true }, reader, third, 4)
  expect(hasUnreadAnswer(locked, reader.agent.id)).toBe(false)
  expect(hasUnreadAnswer(locked, randomUUID())).toBe(true)
  expect(locked.thread?.[1]).toMatchObject({ reads: { [reader.agent.id]: third } })
  const replacement = answer(locked.thread!, qid, { other: 'Save and continue' }, third)
  expect(replacement.entry.id).not.toBe(original.entry.id)
  expect(replacement.entry).toMatchObject({ supersedes: original.entry.id, value: { other: 'Save and continue' } })
  const revised = changeFinding(locked, replacement, reviewer, third, 5)
  expect(revised.thread?.[1]).toEqual(locked.thread?.[1])
  expect(hasUnreadAnswer(revised, reader.agent.id)).toBe(true)
  expect(needsMyAnswer(revised)).toBe(false)
  expect(revised.history?.map(event => event.action)).toEqual(['answer', 'read', 'changeAnswer', 'read', 'answer'])
})

test('PASS older state loads without threads and workspace files leave threads out', () => {
  const old = stateSchema.parse(JSON.parse(JSON.stringify(storedState({ ...state, findings: [finding] }))))
  expect(old.findings[0].thread).toBeUndefined()
  expect(JSON.stringify(storedState(old))).not.toContain('"thread"')
  const question = post()
  const answered = answer(question.thread, question.entry.id, { choices: [0] })
  const saved: Finding = { ...finding, sentAt: first, thread: answered.thread }
  const local = stateSchema.parse(JSON.parse(JSON.stringify(storedState({ ...state, findings: [saved] }))))
  expect(local.findings[0].thread).toEqual(answered.thread)
  const scope = { kind: 'workspace', id: finding.workspaceId! } as const
  const { file } = prepareWorkspaceFile(local, scope, true, '0.4.0', second)
  expect(file.version).toBe(1)
  expect(file.findings?.[0]).toMatchObject({ note: finding.note })
  expect(file.findings?.[0]).not.toHaveProperty('thread')
  expect(JSON.stringify(file)).not.toContain('Which button?')
  const imported = prepareWorkspaceImport(state, { file, screenshots: new Map() }, null, randomUUID, third).next.findings[0]
  expect(imported.thread).toBeUndefined()
  expect(imported.sentAt).toBeUndefined()
})

test('sensitive hand-offs retain conversation but replace local IDs and receipts', () => {
  const question = post()
  const replied = answer(question.thread, question.entry.id, { choices: [0] })
  const item = { ...finding, kind: 'element', paneId: 'pane', role: 'Reviewer', screenshot: 'skipped: sensitive path',
    url: 'https://app.example.test/login?secret=synthetic', title: 'Sign in', tag: 'h1', selector: 'h1', text: 'removed capture text',
    attrs: {}, bbox: { x: 0, y: 0, width: 1, height: 1 }, viewport: { width: 800, height: 500 }, thread: replied.thread } as const
  const read = changeFinding(item, { action: 'read', includeThread: true }, reader, second, 1)
  const handoff = prepareExport([read], state.workspaces, state.tagRegistry).findings[0]
  expect(handoff.thread?.[0]).toMatchObject({ text: 'Which button?', author: writer.name })
  expect(handoff.thread?.[1]).toMatchObject({ author: 'You', replyTo: 1, choices: ['Save'], superseded: false })
  for (const removed of ['removed capture text', 'secret=synthetic', question.entry.id, replied.entry.id, '"reads"'])
    expect(JSON.stringify(handoff)).not.toContain(removed)
})
