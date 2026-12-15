import type { Tiling } from './tiling'
import type { AgentCommand, AgentConfig, AgentStatus, FindingAgentFields, NoteConflictChoice, ReviewerFindingAction } from './agent-types'
import type { HandoffThreadEntry, ReviewerThreadCommand, ThreadEntry } from './threads'

export const roleColours = ['#82bdff', '#ffb37a', '#c9b3ff', '#7fdcaa', '#ff9fc6', '#f2d675'] as const
export type RoleColour = typeof roleColours[number]
export interface Session { id: string; name: string; colour: RoleColour }
export type SessionTarget = { sessionId: string } | { newSession: string }

// One app-wide registry. Items store tag IDs; definition order is display and sort order.
export interface TagNamespace { id: string; name: string; exclusive: boolean; colour?: RoleColour }
export interface Tag { id: string; namespaceId: string | null; name: string; colour?: RoleColour }
export interface TagRegistry { namespaces: TagNamespace[]; tags: Tag[] }
export type TaggableKind = 'finding' | 'pane' | 'workspace'
export interface TagTarget { kind: TaggableKind; id: string }
export type TagCondition = { tagId: string } | { namespaceId: string }
export type TagCommand =
  | { kind: 'apply' | 'remove'; target: TagTarget; tagId: string }
  | { kind: 'create'; text: string; colour?: RoleColour | null; target?: TagTarget }
  | { kind: 'createNamespace'; name: string; exclusive: boolean; colour: RoleColour | null }
  | { kind: 'editNamespace'; id: string; name: string; exclusive: boolean; colour: RoleColour | null }
  | { kind: 'editTag'; id: string; name: string; colour: RoleColour | null }
  | { kind: 'deleteTag' | 'deleteNamespace'; id: string; uses: number }

// Reviewer links on findings. Stored with IDs; hand-offs and agent reads use `HandoffLink` without them.
export interface FindingLink { id: string; url: string; label?: string }
export interface HandoffLink { url: string; label?: string; shortLabel?: string }
export type LinkCommand =
  | { kind: 'add'; findingId: string; url: string; label?: string }
  | { kind: 'remove'; findingId: string; linkId: string }
export type FindingLinkAction = 'open' | 'copy'

export interface Pane {
  id: string
  label: string
  startUrl: string
  wakeUrl?: string
  session: string
  width: number | 'fill'
  context: string
  tags?: string[]
}
export interface SavedLink { id: string; label: string; url: string; session?: string }
export interface WorkspaceFolder { id: string; name: string; parentId: string | null }
export const WORKSPACE_INFO_LIMIT = 10_000
export interface Workspace {
  id: string
  name: string
  info?: string
  folderId: string | null
  panes: Pane[]
  sessions: Session[]
  tiling: Tiling
  lastOpenedAt: string | null
  links: SavedLink[]
  tags?: string[]
}
export type FindingScope = { kind: 'workspace' | 'folder'; id: string } | { kind: 'all' | 'unfiled' }
export type WorkspaceCommand =
  | { kind: 'open'; id: string; sleepIds?: string[] }
  | { kind: 'create'; name: string; folderId: string | null; fromCurrent?: boolean; includeUnsent?: boolean; useCurrentUrls?: boolean }
  | { kind: 'rename'; id: string; name: string }
  | { kind: 'setInfo'; id: string; info: string }
  | { kind: 'duplicate'; id: string; name: string }
  | { kind: 'move'; id: string; folderId: string | null }
  | { kind: 'folder'; name: string; parentId: string | null }
  | { kind: 'duplicateFolder'; id: string; name: string }
  | { kind: 'sleep'; id: string }
  | { kind: 'delete'; id: string; keepNotes: boolean }
  | { kind: 'saveLink'; label: string; url: string }
  | { kind: 'setLinkSession'; workspaceId: string; id: string; session: string | null }
  | { kind: 'deleteLink'; id: string }
  | { kind: 'editSession'; workspaceId: string; id: string; name: string; colour: RoleColour }
  | { kind: 'removeSession'; workspaceId: string; id: string; clearData: boolean }
export interface Box { x: number; y: number; width: number; height: number }
export interface Selection {
  url: string
  title: string
  selector: string
  tag: string
  text?: string
  attrs?: Record<string, string>
  bbox: Box
  viewport: { width: number; height: number }
  timestamp: string
}
export interface PaneSnapshot { id: string; label: string; context: string; sessionName?: string }
export interface ExportPane extends PaneSnapshot { findingIds: string[]; tags?: string[] }
export interface WorkspaceInfo { id: string; name: string; info: string; tags?: string[] }
export interface FindingFilter {
  paneId?: string
  archive: 'active' | 'archived' | 'all'
  status: 'unsent' | 'sent' | 'all'
  kind: 'element' | 'general' | 'all'
  query: string
}
interface FindingBase extends FindingAgentFields {
  id: string
  workspaceId: string | null
  note: string
  timestamp: string
  exportedAt?: string
  archivedAt?: string
  paneSnapshot?: PaneSnapshot
  tags?: string[]
  // Omitted when empty, like `tags`.
  links?: FindingLink[]
  thread?: ThreadEntry[]
}
export interface ElementFinding extends Selection, FindingBase {
  kind: 'element'
  paneId: string
  role: string
  screenshot: string
}
export interface GeneralFinding extends FindingBase {
  kind: 'general'
  paneId?: string
  role?: string
}
export type Finding = ElementFinding | GeneralFinding
// A hand-off uses tag names, links without IDs, and thread references by position.
export type ExportFinding = Finding extends infer F ? F extends Finding
  ? Omit<F, 'links' | 'thread'> & { links?: HandoffLink[]; thread?: HandoffThreadEntry[] } : never : never
export interface ChromeState {
  sidebarHidden: boolean
  topBarHidden: boolean
  toolbarsHidden: boolean
  zen: boolean
  keyboardShortcuts: boolean
  workspaceShortcuts: boolean
  workspaceChord: string
  pickByLetter: boolean
}
export const chromeShortcuts: Readonly<Partial<Record<string, 'sidebarHidden' | 'topBarHidden' | 'toolbarsHidden' | 'zen'>>> = {
  f: 'sidebarHidden', t: 'topBarHidden', b: 'toolbarsHidden', enter: 'zen'
}
export interface AppState {
  revision: number
  panes: Pane[]
  findings: Finding[]
  sensitivePaths: string[]
  lastExport: string | null
  chrome: ChromeState
  tiling: Tiling
  workspaces: Workspace[]
  folders: WorkspaceFolder[]
  activeWorkspaceId: string
  liveWorkspaceIds: string[]
  activityCursor?: number
  agentSeen?: number
  tagRegistry: TagRegistry
}
export interface HttpAuthChallenge {
  id: string
  guestId: number
  host: string
  port: number
  scheme: string
  realm: string
  isProxy: boolean
  insecure: boolean
  retry: boolean
}
export type ReviewEvent =
  | { kind: 'state'; state: AppState }
  | { kind: 'notice'; message: string }
  | { kind: 'toggleChrome'; key: Exclude<keyof ChromeState, 'workspaceChord'> }
  | { kind: 'workspaceMode'; active: boolean; paneId?: string }
  | { kind: 'workspaceKey'; key: string }
  | { kind: 'agents'; status: AgentStatus }
  | { kind: 'httpAuth'; challenge: HttpAuthChallenge }
  | { kind: 'httpAuthDismissed'; id: string }
  | { kind: 'newLinkSession'; paneId: string; url: string }
export type LinkAction = 'pane' | 'here' | 'external'
export type WorkspaceFileScope = Extract<FindingScope, { id: string }>
/** An imported item's value in a local exclusive namespace that lost to the item's earlier value. */
export interface DroppedTag { item: string; tag: string; kept: string }
export interface WorkspaceFilePreview {
  token: string
  kind: WorkspaceFileScope['kind']
  name: string
  folders: number
  workspaces: number
  panes: number
  sessions: number
  findings: number
  screenshots: number
  tags: number
  newTags: number
  links: number
  droppedTags: DroppedTag[]
}
export type WorkspaceFileResult<T> = { ok: true; value: T } | { ok: false; error: string }

export interface ReviewAPI {
  load(): Promise<{ state: AppState; guestPreload: string; userData: string }>
  changeWorkspace(command: WorkspaceCommand, revision: number): Promise<AppState>
  exportWorkspaceFile(scope: WorkspaceFileScope, includeFindings: boolean): Promise<WorkspaceFileResult<string | null>>
  previewImport(): Promise<WorkspaceFileResult<WorkspaceFilePreview | null>>
  commitImport(token: string, destinationFolderId: string | null): Promise<WorkspaceFileResult<string>>
  savePanes(panes: Array<Omit<Pane, 'session'> & { session: string | null }>, revision: number, tiling?: Tiling, newSessionName?: string): Promise<AppState>
  saveChrome(chrome: ChromeState): Promise<AppState>
  saveTiling(tiling: Tiling, revision: number): Promise<AppState>
  workspaceSize(width: number, height: number): Promise<void>
  setWorkspaceMode(active: boolean): Promise<void>
  recordWorkspaceChord(active: boolean): Promise<void>
  associateGuest(paneId: string, guestId: number): Promise<void>
  answerHttpAuth(id: string, username?: string, password?: string): void
  navigatePane(paneId: string, guestId: number, url: string): Promise<void>
  openLink(paneId: string, url: string | null, action: LinkAction, target?: SessionTarget): Promise<AppState>
  saveSensitivePaths(paths: string[]): Promise<AppState>
  capture(paneId: string, guestId: number, selection: Selection): Promise<AppState>
  editFinding(id: string, note: string, scope?: FindingScope, conflict?: NoteConflictChoice): Promise<AppState>
  reviewFinding(id: string, action: ReviewerFindingAction, sequence?: number): Promise<AppState>
  openAgentLink(link: string): Promise<void>
  agentStatus(): Promise<AgentStatus>
  agentConfig(approvalId?: string): Promise<AgentConfig>
  agentCommand(command: AgentCommand): Promise<AgentStatus>
  addGeneralNote(note: string, paneId?: string): Promise<AppState>
  deleteFinding(id: string, scope?: FindingScope): Promise<AppState>
  archiveFindings(ids: string[], scope?: FindingScope): Promise<AppState>
  archiveAllSent(scope?: FindingScope): Promise<AppState>
  restoreFindings(ids: string[], scope?: FindingScope): Promise<AppState>
  deleteArchivedFindings(ids: string[], scope?: FindingScope): Promise<AppState>
  exportBatch(ids?: string[], scope?: FindingScope): Promise<AppState>
  copyForAgent(ids?: string[], scope?: FindingScope): Promise<AppState>
  copyFinding(id: string, scope?: FindingScope): Promise<void>
  onEvent(listener: (event: ReviewEvent) => void): () => void
  changeTags(command: TagCommand): Promise<AppState>
  changeLinks(command: LinkCommand): Promise<AppState>
  writeThread(command: ReviewerThreadCommand): Promise<AppState>
  useFindingLink(findingId: string, linkId: string, action: FindingLinkAction): Promise<void>
  copyExportPath(): Promise<void>
}
