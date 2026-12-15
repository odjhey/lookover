import { findingStage } from './agent-findings'
import type { FindingStage } from './agent-types'
import { roleColours, type AppState, type ElementFinding, type ExportFinding, type ExportPane, type Finding, type FindingFilter, type HandoffLink, type Pane, type PaneSnapshot, type RoleColour, type Selection, type TagRegistry, type Workspace, type WorkspaceInfo } from './model'
import { blankWorkspace, DEFAULT_WORKSPACE_ID } from './library'
import { handoffLinks } from './links'
import { emptyTagRegistry, tagNames } from './tags'
import { handoffThread } from './threads'
import { defaultWorkspaceChord } from './workspace'

export const defaultSensitivePaths = [
  '/login', '/signin', '/sign-in', '/mfa', '/2fa', '/two-factor',
  '/two_factor', '/twofactor', '/recovery', '/recovery-codes',
  '/backup-codes', '/reset-password', '/auth/login'
]

export function nextRoleColour(colours: readonly RoleColour[]): RoleColour {
  return roleColours.find(colour => !colours.includes(colour)) ?? roleColours[colours.length % roleColours.length]
}

function httpUrl(value: string): URL {
  const url = new URL(value)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
    throw new Error('Use an HTTP(S) URL without embedded credentials.')
  return url
}

export function pageUrl(value: string): string {
  return httpUrl(value).href
}

// Entries match whole path segments (and descendants), anywhere in the path.
export function isSensitive(url: string, paths: string[]): boolean {
  let path: string
  try { path = decodeURIComponent(new URL(url).pathname).toLowerCase() }
  catch { return true }
  const segments = path.split('/').filter(Boolean)
  return paths.some(entry => {
    const wanted = entry.toLowerCase().split('/').filter(Boolean)
    return wanted.length > 0 && segments.some((_, index) =>
      wanted.every((part, offset) => segments[index + offset] === part))
  })
}

// An observed URL is never a user-configured Start URL. Drop query/hash and
// do not remember credential or sensitive-path navigation for resume.
export function safeResumeUrl(value: string, paths: string[]): string | undefined {
  if (value.length > 8192) return undefined
  try {
    const url = httpUrl(value)
    if (isSensitive(url.href, paths)) return undefined
    url.search = ''
    url.hash = ''
    return url.href.length <= 8192 ? url.href : undefined
  } catch { return undefined }
}

export interface SelectorPart {
  tag: string
  id?: string
  testId?: string
  nth: number
}
export function cssEscape(value: string): string {
  return Array.from(value).map((char, index) => {
    const code = char.codePointAt(0)!
    if (code === 0) return '\uFFFD'
    if (code < 32 || code === 127 || (index === 0 && /[0-9]/.test(char)) ||
      (index === 1 && value[0] === '-' && /[0-9]/.test(char))) return `\\${code.toString(16)} `
    if (index === 0 && char === '-' && value.length === 1) return '\\-'
    return /[a-zA-Z0-9_-]/.test(char) || code >= 128 ? char : `\\${char}`
  }).join('')
}
export function buildSelector(parts: SelectorPart[]): string {
  const result: string[] = []
  for (let index = parts.length - 1; index >= 0; index--) {
    const part = parts[index]
    if (part.id) { result.unshift(`#${cssEscape(part.id)}`); break }
    if (part.testId) {
      result.unshift(`[data-testid=${cssEscape(part.testId)}]`)
      break
    }
    result.unshift(`${part.tag}:nth-of-type(${part.nth})`)
  }
  return result.join(' > ')
}

export function sensitivePageUrl(value: string): string {
  const url = new URL(value)
  url.search = ''
  url.hash = ''
  return url.href
}

export function minimalSelection(selection: Selection): Selection {
  return {
    url: sensitivePageUrl(selection.url), title: selection.title, tag: selection.tag,
    selector: selection.selector, bbox: selection.bbox, viewport: selection.viewport,
    timestamp: selection.timestamp
  }
}

export function redactSensitiveFinding<F extends ElementFinding | Extract<ExportFinding, { kind: 'element' }>>(finding: F): F {
  if (finding.screenshot !== 'skipped: sensitive path') return finding
  return {
    ...minimalSelection(finding), kind: 'element', id: finding.id, paneId: finding.paneId, role: finding.role,
    workspaceId: finding.workspaceId, note: finding.note, screenshot: finding.screenshot,
    ...(finding.paneSnapshot ? { paneSnapshot: finding.paneSnapshot } : {}),
    ...(finding.exportedAt ? { exportedAt: finding.exportedAt } : {}),
    ...(finding.sentAt ? { sentAt: finding.sentAt } : {}),
    ...(finding.takenBy ? { takenBy: finding.takenBy } : {}),
    ...(finding.resolution ? { resolution: finding.resolution } : {}),
    ...(finding.history ? { history: finding.history } : {}),
    ...(finding.archivedAt ? { archivedAt: finding.archivedAt } : {}),
    ...(finding.tags ? { tags: finding.tags } : {}),
    // Reviewer-written, like the note.
    ...(finding.links ? { links: finding.links } : {}),
    ...(finding.thread ? { thread: finding.thread } : {})
  } as F
}

export function screenshotName(finding: ElementFinding, index: number): string {
  const slug = `${finding.role}-${finding.tag}`.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'finding'
  return `${String(index + 1).padStart(2, '0')}-${slug}.png`
}

export function snapshotPane(workspace: Workspace, pane: Pane): PaneSnapshot {
  return { id: pane.id, label: pane.label, context: pane.context,
    sessionName: workspace.sessions.find(session => session.id === pane.session)?.name }
}

/**
 * Prepares findings for hand-off. Finding and pane `tags` hold tag names (such as `severity:high`), not registry IDs.
 * Finding `links` hold the URL, the reviewer's label and any recognised short label, without link IDs.
 */
export function prepareExport(findings: Finding[], workspaces: Workspace[], registry: TagRegistry): { findings: ExportFinding[]; panes: ExportPane[] } {
  const owners = new Map(workspaces.map(workspace => [workspace.id, workspace]))
  const exportedPanes: ExportPane[] = []
  const records = findings.map((original): ExportFinding => {
    const finding = original.kind === 'element' ? redactSensitiveFinding(original) : original
    const { paneSnapshot, tags: tagIds, links, thread, ...record } = finding
    if (finding.paneId) {
      const owner = finding.workspaceId === null ? undefined : owners.get(finding.workspaceId)
      const pane = owner?.panes.find(pane => pane.id === finding.paneId)
      const snapshot: PaneSnapshot = owner && pane ? snapshotPane(owner, pane)
        : paneSnapshot ?? { id: finding.paneId, label: finding.role ?? 'Removed pane', context: '' }
      const paneTags = tagNames(registry, pane?.tags)
      let entry = exportedPanes.find(pane => pane.id === snapshot.id && pane.label === snapshot.label &&
        pane.context === snapshot.context && pane.sessionName === snapshot.sessionName && String(pane.tags ?? []) === String(paneTags))
      if (!entry) { entry = { ...snapshot, ...(paneTags.length ? { tags: paneTags } : {}), findingIds: [] }; exportedPanes.push(entry) }
      entry.findingIds.push(finding.id)
    }
    const names = tagNames(registry, tagIds)
    const handoff = handoffLinks(links)
    const conversation = handoffThread(thread)
    return { ...record, ...(names.length ? { tags: names } : {}), ...(handoff ? { links: handoff } : {}),
      ...(conversation ? { thread: conversation } : {}) }
  })
  return { findings: records, panes: exportedPanes }
}

function linkLines(links: readonly HandoffLink[] | undefined): string {
  if (!links?.length) return ''
  return `Links:\n${links.map(({ url, label, shortLabel }) => {
    const name = label && shortLabel ? `${label} (${shortLabel})` : label ?? shortLabel
    // Labels are one line already; escape backticks so a label cannot open a code fence.
    return name ? `- ${name.replace(/`/g, '\\`')}: ${url}` : `- ${url}`
  }).join('\n')}\n\n`
}

export function findingsByIds(findings: Finding[], ids: string[]): Finding[] {
  const byId = new Map(findings.map(finding => [finding.id, finding]))
  return ids.map(id => {
    const finding = byId.get(id)
    if (!finding) throw new Error('A selected finding no longer exists.')
    return finding
  })
}

export function findingsToSend(findings: Finding[], ids?: string[]): Finding[] {
  return ids?.length ? findingsByIds(findings, ids) : findings.filter(finding => findingStage(finding) === 'unsent' && !finding.archivedAt)
}

export function matchesFinding(finding: Finding, filter: FindingFilter): boolean {
  if (filter.archive === 'active' && finding.archivedAt || filter.archive === 'archived' && !finding.archivedAt) return false
  if (filter.paneId !== undefined && finding.paneId !== filter.paneId) return false
  if (filter.status !== 'all' && (findingStage(finding) === 'unsent') !== (filter.status === 'unsent')) return false
  if (filter.kind !== 'all' && finding.kind !== filter.kind) return false
  const query = filter.query.trim().toLowerCase()
  if (!query) return true
  const content = [finding.note, finding.role, ...(finding.kind === 'element' ? [finding.text, finding.url, finding.selector] : [])]
  return content.some(value => value?.toLowerCase().includes(query))
}

/** The status filter of the findings rail and the Navigator: `all` or one hand-off stage. */
export function matchesStage(finding: Finding, stage: FindingStage | 'all'): boolean {
  return stage === 'all' || findingStage(finding) === stage
}

export function renderMarkdown(findings: ExportFinding[], preparedAt: string, screenshotDirectory?: string, panes: ExportPane[] = [], scopeLabel?: string, workspaceInfo: WorkspaceInfo[] = []): string {
  const infoSection = workspaceInfo.length ? `## Workspace info\n\n${workspaceInfo.map(({ name, info, tags }) => {
    let fenceLength = 3
    for (const [run] of info.matchAll(/~{3,}/g)) fenceLength = Math.max(fenceLength, run.length + 1)
    const fence = '~'.repeat(fenceLength)
    const tagLine = tags?.length ? `Tags: ${tags.join(', ')}\n` : ''
    return `${fence}text\n${name.replace(/[\r\n]/g, ' ')}\n${tagLine}${info ? `\n${info}\n` : ''}${fence}\n\n`
  }).join('')}` : ''
  const paneSection = panes.length ? `## Panes\n\n\`\`\`json\n${JSON.stringify(panes, null, 2).replace(/`/g, '\\u0060')}\n\`\`\`\n\n` : ''
  const scope = scopeLabel ? `Scope: ${scopeLabel.replace(/[\r\n]/g, ' ')}\n\n` : ''
  return `# Review findings\n\nPrepared: ${preparedAt}\n\n${scope}${infoSection}${paneSection}## Findings\n\n` + findings.map((finding, index) => {
    if (finding.kind === 'element') {
      finding = redactSensitiveFinding(finding)
      if (screenshotDirectory && !finding.screenshot.startsWith('skipped:'))
        finding = { ...finding, screenshot: `${screenshotDirectory.replace(/\/$/, '')}/${finding.screenshot}` }
    }
    const details = JSON.stringify(finding, null, 2).replace(/`/g, '\\u0060')
    const screenshot = finding.kind === 'element' ? `Screenshot: ${finding.screenshot}\n\n` : ''
    const tags = finding.tags?.length ? `Tags: ${finding.tags.join(', ')}\n\n` : ''
    const role = (finding.role || 'General note').replace(/[\r\n]/g, ' ')
    return `## ${index + 1}. ${role}\n\n${tags}${linkLines(finding.links)}${screenshot}\`\`\`json\n${details}\n\`\`\`\n`
  }).join('\n')
}

export function copyPane(source: Pane, panes: Pane[], id: string, startUrl: string): Pane {
  let suffix = 2, label: string
  do {
    const ending = ` ${suffix++}`
    label = source.label.slice(0, 120 - ending.length) + ending
  } while (panes.some(pane => pane.label === label))
  // New panes start untagged; tags describe the original pane, not its copy.
  const { wakeUrl: _wakeUrl, tags: _tags, ...settings } = source
  return { ...settings, id, label, startUrl }
}

export function initialState(): AppState {
  const first = blankWorkspace(DEFAULT_WORKSPACE_ID)
  return {
    revision: 0, panes: first.panes, findings: [], sensitivePaths: [...defaultSensitivePaths], lastExport: null,
    chrome: { sidebarHidden: false, topBarHidden: false, toolbarsHidden: false, zen: false, keyboardShortcuts: false,
      workspaceShortcuts: false, workspaceChord: defaultWorkspaceChord, pickByLetter: false },
    tiling: first.tiling, workspaces: [first], folders: [], activeWorkspaceId: first.id, liveWorkspaceIds: [first.id],
    tagRegistry: emptyTagRegistry()
  }
}
