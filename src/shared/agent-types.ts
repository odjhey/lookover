import type { ThreadEntry } from './threads'

export type AgentScope = { kind: 'workspace' | 'folder'; id: string }
export type AgentPermission = 'read' | 'manage'
export interface AgentIdentity { id: string; name: string; program: string }
export interface AgentApproval extends AgentIdentity {
  permission: AgentPermission
  scope: AgentScope
}
export interface AgentConnection extends AgentApproval {
  connectedAt: string
}
export type AgentPrompt =
  | { kind: 'connect'; id: string; name: string; program: string }
  | { kind: 'archive'; id: string; agent: AgentIdentity; findingId: string; note: string }
export interface AgentLoss { id: string; agent: AgentIdentity; at: string; reason: 'lost' | 'disconnected' }
export interface AgentStatus {
  endpoint: string | null
  paused: boolean
  askBeforeArchive: boolean
  approvals: AgentApproval[]
  connections: AgentConnection[]
  prompts: AgentPrompt[]
  losses: AgentLoss[]
}
export type AgentCommand =
  | { kind: 'approve'; id: string; permission: AgentPermission; scope: AgentScope }
  | { kind: 'refuse'; id: string }
  | { kind: 'confirmArchive'; id: string }
  | { kind: 'disconnect'; id: string }
  | { kind: 'revoke'; id: string }
  | { kind: 'disconnectAll' | 'rotate' }
  | { kind: 'pause' | 'askBeforeArchive'; value: boolean }
  | { kind: 'acknowledgeLoss'; id: string; release: string[] }
  | { kind: 'markSeen'; cursor: number }
export interface AgentConfig { endpoint: string; secret: string }

export type FindingStage = 'unsent' | 'sent' | 'taken' | 'resolved'
export interface FindingState { stage: FindingStage; archived: boolean }
export type FindingActor = { kind: 'reviewer' } | { kind: 'agent'; agent: AgentIdentity }
export type ReviewerFindingAction = 'reopen' | 'takeBack' | 'restore'
export const threadActions = ['comment', 'question', 'answer', 'changeAnswer'] as const
export type ThreadAction = typeof threadActions[number]
export interface FindingResolution { agent: AgentIdentity; reply: string; link?: string; at: string }
export interface FindingEvent {
  sequence: number
  at: string
  actor: FindingActor
  action: 'read' | 'send' | 'take' | 'release' | 'resolve' | 'archive' | ReviewerFindingAction | ThreadAction
  before: FindingState
  after: FindingState
  reply?: string
  link?: string
}
export interface NoteConflictChoice { sequence: number; action: 'keep' | 'reopen' }

export type FindingChange =
  | { action: Exclude<FindingEvent['action'], 'resolve' | 'read' | ThreadAction> }
  | { action: 'read'; includeThread?: boolean }
  | { action: ThreadAction; thread: ThreadEntry[] }
  | { action: 'resolve'; reply: string; link?: string }
export interface FindingAgentFields {
  sentAt?: string
  takenBy?: AgentIdentity
  resolution?: FindingResolution
  history?: FindingEvent[]
}
