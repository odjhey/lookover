import type { FindingActor, FindingChange, FindingEvent, FindingStage, FindingState, NoteConflictChoice } from './agent-types'
import type { AppState, Finding } from './model'
import { markAnswersRead } from './threads'

export function findingStage(finding: Finding): FindingStage {
  if (finding.resolution) return 'resolved'
  if (finding.takenBy) return 'taken'
  return finding.sentAt || finding.exportedAt ? 'sent' : 'unsent'
}

export function findingState(finding: Finding): FindingState {
  return { stage: findingStage(finding), archived: !!finding.archivedAt }
}

export function recentResolution(finding: Finding, afterSequence: number): FindingEvent | undefined {
  return finding.resolution && finding.history?.findLast(event => event.sequence > afterSequence && event.action === 'resolve')
}

export function changeFinding(finding: Finding, change: FindingChange, actor: FindingActor, at: string, sequence: number): Finding {
  const before = findingState(finding)
  const agent = actor.kind === 'agent' ? actor.agent : undefined
  const owns = agent !== undefined && finding.takenBy?.id === agent.id
  const refuse = (): never => { throw new Error('This action is not available for the current finding state.') }
  const next = { ...finding }
  switch (change.action) {
    case 'read':
      if (!agent) return refuse()
      if (before.stage === 'unsent') next.sentAt = at
      if (change.includeThread && finding.thread) next.thread = markAnswersRead(finding.thread, agent.id, at)
      break
    case 'send':
      if (agent) refuse()
      next.sentAt = next.exportedAt = at
      break
    case 'take':
      if (!agent || before.archived || before.stage !== 'sent') refuse()
      next.takenBy = agent
      break
    case 'release':
      if (!owns || before.stage !== 'taken') refuse()
      delete next.takenBy
      break
    case 'resolve':
      if (!agent || !owns || before.archived || before.stage !== 'taken') return refuse()
      delete next.takenBy
      next.resolution = { agent, at, reply: change.reply, ...(change.link ? { link: change.link } : {}) }
      break
    case 'archive':
      if (before.archived || (agent && before.stage === 'taken' && !owns)) refuse()
      if (agent && before.stage === 'unsent') next.sentAt = at
      next.archivedAt = at
      break
    case 'takeBack':
      if (agent || before.stage !== 'taken') refuse()
      delete next.takenBy
      break
    case 'reopen':
      if (agent || before.archived || before.stage !== 'resolved') refuse()
      delete next.resolution
      break
    case 'restore':
      if (agent || !before.archived) refuse()
      delete next.archivedAt
      break
    case 'comment':
    case 'question':
    case 'answer':
    case 'changeAnswer':
      next.thread = change.thread
      break
  }
  const event: FindingEvent = { sequence, at, actor, action: change.action, before, after: findingState(next) }
  if (change.action === 'resolve') {
    event.reply = change.reply
    if (change.link) event.link = change.link
  }
  next.history = [...(finding.history ?? []), event]
  return next
}

export function recordFindingChanges(state: AppState, ids: Set<string>, change: FindingChange, actor: FindingActor, at: string): AppState {
  if (!ids.size) return state
  let sequence = state.activityCursor ?? 0
  const findings = state.findings.map(item => ids.has(item.id) ? changeFinding(item, change, actor, at, ++sequence) : item)
  return { ...state, findings, activityCursor: sequence }
}

// A resolution newer than the editor's snapshot must be acknowledged explicitly.
// Reopening and the note edit commit together; the agent's reply survives in history.
export function saveReviewerNote(state: AppState, finding: Finding, note: string, choice: NoteConflictChoice | undefined, at: string): AppState {
  if (finding.archivedAt) throw new Error('Restore this finding before editing its note.')
  if (choice && recentResolution(finding, choice.sequence))
    throw new Error('An agent resolved this finding while you were editing. Choose how to save your note.')
  if (choice?.action === 'reopen') {
    const event = recentResolution(finding, 0)
    if (!event || event.sequence !== choice.sequence) throw new Error('This resolution changed. Review the current finding before reopening.')
    state = recordFindingChanges(state, new Set([finding.id]), { action: 'reopen' }, { kind: 'reviewer' }, at)
  }
  return { ...state, findings: state.findings.map(item => item.id === finding.id ? { ...item, note } : item) }
}

export function findingActivity(findings: Finding[], cursor: number, limit: number): { events: (FindingEvent & { findingId: string })[]; cursor: number } {
  const events = findings.flatMap(finding => (finding.history ?? []).flatMap(event =>
    event.sequence > cursor ? [{ findingId: finding.id, ...event }] : []))
    .sort((a, b) => a.sequence - b.sequence).slice(0, limit)
  return { events, cursor: events.at(-1)?.sequence ?? cursor }
}
