import { z } from 'zod'
import type { Finding } from './model'

export const THREAD_LIMIT = 200
export const THREAD_TEXT_LIMIT = 4000
export const questionTypes = ['single', 'multiple', 'yes-no', 'text'] as const
const text = (label: string, max: number) => z.string().trim().min(1, `${label} must not be empty.`)
  .max(max, `${label} must be at most ${max} characters.`)
const prose = text('Text', THREAD_TEXT_LIMIT)
const id = z.uuid()
const at = z.iso.datetime()
const option = z.strictObject({
  label: text('Option label', 120), explanation: text('Option explanation', 280).optional(),
  recommended: z.boolean().optional()
})
const options = z.array(option).min(2, 'Provide at least 2 options.').max(10, 'Provide at most 10 options.')
const questionShape = {
  text: text('Question', 2000), type: z.enum(questionTypes), options: options.optional()
}
function questionProblem(question: z.infer<z.ZodObject<typeof questionShape>>): string | undefined {
  const choices = question.type === 'single' || question.type === 'multiple'
  if (choices !== !!question.options) return choices ? 'Provide options for this question type.' : 'This question type does not take options.'
  if ((question.options?.filter(option => option.recommended).length ?? 0) > (question.type === 'single' ? 1 : 0))
    return 'Only a single-choice question may have one recommended option.'
}
export const commentInput = z.strictObject({ text: prose, replyTo: id.optional() })
export const questionInput = z.strictObject({ ...questionShape, replyTo: id.optional() }).superRefine((question, ctx) => {
  const problem = questionProblem(question)
  if (problem) ctx.addIssue({ code: 'custom', message: problem })
})
const answerValue = z.strictObject({
  text: prose.optional(), choices: z.array(z.number().int().min(0).max(9)).min(1).max(10).optional(), other: prose.optional()
})
export type AnswerValue = z.infer<typeof answerValue>
export const reviewerThreadCommand = z.discriminatedUnion('kind', [
  commentInput.extend({ findingId: id, kind: z.literal('comment') }),
  z.strictObject({ findingId: id, kind: z.literal('answer'), questionId: id, value: answerValue })
])
export type ReviewerThreadCommand = z.infer<typeof reviewerThreadCommand>
export type AgentThreadCommand = ({ kind: 'comment' } & z.infer<typeof commentInput>) | ({ kind: 'question' } & z.infer<typeof questionInput>)
type ThreadCommand = AgentThreadCommand | ReviewerThreadCommand

const author = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('reviewer') }),
  z.strictObject({ kind: z.literal('agent'), name: text('Agent name', 120) })
])
const base = { id, at, replyTo: id.optional() }
const entrySchema = z.discriminatedUnion('kind', [
  commentInput.extend({ ...base, kind: z.literal('comment'), author }),
  z.strictObject({ ...base, ...questionShape, kind: z.literal('question'), author: author.options[1] }),
  z.strictObject({ ...base, kind: z.literal('answer'), author: author.options[0], replyTo: id, value: answerValue,
    updatedAt: at.optional(), supersedes: id.optional(), reads: z.record(id, at).optional() })
])
export type ThreadEntry = z.infer<typeof entrySchema>
export type ThreadQuestion = Extract<ThreadEntry, { kind: 'question' }>
export type ThreadAnswer = Extract<ThreadEntry, { kind: 'answer' }>
type ThreadAuthor = z.infer<typeof author>

const yesNo = [{ label: 'Yes' }, { label: 'No' }] as const
export function questionOptions(question: ThreadQuestion): readonly z.infer<typeof option>[] {
  return question.type === 'yes-no' ? yesNo : question.options ?? []
}

function answerProblem(question: ThreadQuestion, value: AnswerValue): string | undefined {
  if (question.type === 'text') return !value.text || value.choices || value.other ? 'Enter a text answer.' : undefined
  const choices = value.choices ?? []
  if (value.text || (!choices.length && !value.other) || new Set(choices).size !== choices.length ||
      choices.some(index => index >= questionOptions(question).length)) return 'Choose an option or fill in Other.'
  if (question.type !== 'multiple' && choices.length + Number(!!value.other) !== 1) return 'Choose only one answer.'
}

// Validate persisted references in the same order they were written. A reply can only point backward.
export const storedThread = z.array(entrySchema).min(1).max(THREAD_LIMIT).superRefine((entries, ctx) => {
  const earlier = new Map<string, ThreadEntry>()
  const current = new Map<string, string>()
  entries.forEach((entry, index) => {
    let problem: string | undefined = earlier.has(entry.id) ? 'Duplicate thread entry ID.' : undefined
    if (entry.replyTo && !earlier.has(entry.replyTo)) problem = 'Reply must point to an earlier thread entry.'
    if (entry.kind === 'question') problem ??= questionProblem(entry)
    if (entry.kind === 'answer') {
      const target = earlier.get(entry.replyTo)
      problem ??= target?.kind !== 'question' || current.get(entry.replyTo) !== entry.supersedes
        ? 'Answer must point to a question and supersede only its current answer.' : answerProblem(target, entry.value)
      current.set(entry.replyTo, entry.id)
    }
    if (problem) ctx.addIssue({ code: 'custom', message: problem, path: [index] })
    earlier.set(entry.id, entry)
  })
}).optional()

export function latestAnswers(thread: readonly ThreadEntry[]): Map<string, ThreadAnswer> {
  const answers = new Map<string, ThreadAnswer>()
  for (const entry of thread) if (entry.kind === 'answer') answers.set(entry.replyTo, entry)
  return answers
}

export function hasUnansweredQuestion(finding: Finding): boolean {
  const thread = finding.thread
  if (!thread?.some(entry => entry.kind === 'question')) return false
  const answers = latestAnswers(thread)
  return thread.some(entry => entry.kind === 'question' && !answers.has(entry.id))
}

export function needsMyAnswer(finding: Finding): boolean {
  return !finding.archivedAt && hasUnansweredQuestion(finding)
}

export function hasUnreadAnswer(finding: Finding, agentId: string): boolean {
  return finding.thread?.some(entry => entry.kind === 'answer' && !entry.reads?.[agentId]) ?? false
}

export function markAnswersRead(thread: ThreadEntry[] | undefined, agentId: string, at: string): ThreadEntry[] | undefined {
  if (!thread?.some(entry => entry.kind === 'answer' && !entry.reads?.[agentId])) return thread
  return thread.map(entry => entry.kind === 'answer' && !entry.reads?.[agentId]
    ? { ...entry, reads: { ...entry.reads, [agentId]: at } } : entry)
}

export function writeThread(thread: readonly ThreadEntry[], command: ThreadCommand, author: ThreadAuthor, at: string, allocateId: () => string): {
  thread: ThreadEntry[]; entry: ThreadEntry; action: 'comment' | 'question' | 'answer' | 'changeAnswer'
} {
  let entry: ThreadEntry
  const ensureRoom = () => {
    if (thread.length >= THREAD_LIMIT) throw new Error(`This thread has reached its ${THREAD_LIMIT}-entry limit.`)
  }
  if (command.kind === 'answer') {
    if (author.kind !== 'reviewer') throw new Error('Only the reviewer can answer questions.')
    const question = thread.find(entry => entry.id === command.questionId)
    if (question?.kind !== 'question') throw new Error('That question is no longer in this thread.')
    const problem = answerProblem(question, command.value)
    if (problem) throw new Error(problem)
    const index = thread.findLastIndex(entry => entry.kind === 'answer' && entry.replyTo === question.id)
    const previous = index < 0 ? undefined : thread[index] as ThreadAnswer
    const value = command.value
    if (previous && !Object.keys(previous.reads ?? {}).length) {
      entry = { ...previous, value, updatedAt: at }
      const next = thread.slice()
      next[index] = entry
      return { thread: next, entry, action: 'changeAnswer' }
    }
    ensureRoom()
    entry = { kind: 'answer', id: allocateId(), at, author, replyTo: question.id, value,
      ...(previous ? { supersedes: previous.id } : {}) }
  } else {
    if (command.replyTo && !thread.some(entry => entry.id === command.replyTo)) throw new Error('Reply to an entry in this thread.')
    ensureRoom()
    const base = { id: allocateId(), at, text: command.text, ...(command.replyTo ? { replyTo: command.replyTo } : {}) }
    if (command.kind === 'question') {
      if (author.kind !== 'agent') throw new Error('Only agents can ask questions.')
      entry = { ...base, kind: 'question', author, type: command.type, ...(command.options ? { options: command.options } : {}) }
    } else entry = { ...base, kind: 'comment', author }
  }
  return { thread: [...thread, entry], entry, action: entry.kind }
}

export const threadAuthorName = (entry: ThreadEntry): string => entry.author.kind === 'reviewer' ? 'You' : entry.author.name
export function answerChoices(question: ThreadQuestion, value: AnswerValue): string[] {
  const options = questionOptions(question)
  return value.choices?.map(index => options[index].label) ?? []
}

type HandoffAuthor = { author: string; at: string; replyTo?: number }
export type HandoffThreadEntry = HandoffAuthor & (
  | { kind: 'comment'; text: string }
  | { kind: 'question'; text: string; type: ThreadQuestion['type']; options?: readonly z.infer<typeof option>[]; allowsOther?: true }
  | { kind: 'answer'; updatedAt?: string; supersedes?: number; superseded: boolean; text?: string; other?: string; choices?: string[] }
)

// Local IDs and read receipts are protocol/state data, not part of a human hand-off.
export function handoffThread(thread: readonly ThreadEntry[] | undefined): HandoffThreadEntry[] | undefined {
  if (!thread?.length) return undefined
  const entries = new Map(thread.map((entry, index) => [entry.id, { entry, number: index + 1 }]))
  const answers = latestAnswers(thread)
  return thread.map(entry => {
    const reference = entry.replyTo ? entries.get(entry.replyTo) : undefined
    const base = { author: threadAuthorName(entry), at: entry.at, ...(reference ? { replyTo: reference.number } : {}) }
    switch (entry.kind) {
      case 'comment': return { ...base, kind: entry.kind, text: entry.text }
      case 'question': return { ...base, kind: entry.kind, text: entry.text, type: entry.type,
        ...(entry.type !== 'text' ? { options: questionOptions(entry), allowsOther: true } : {}) }
      case 'answer': return { ...base, kind: entry.kind, updatedAt: entry.updatedAt,
        supersedes: entry.supersedes ? entries.get(entry.supersedes)?.number : undefined,
        superseded: answers.get(entry.replyTo)?.id !== entry.id,
        text: entry.value.text, other: entry.value.other,
        choices: reference?.entry.kind === 'question' && entry.value.choices ? answerChoices(reference.entry, entry.value) : undefined }
    }
  })
}
