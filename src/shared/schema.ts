import { z } from 'zod'
import { agentCursorSchema, findingAgentFields } from './agent-schema'
import { nextRoleColour, redactSensitiveFinding, safeResumeUrl } from './logic'
import { elementSchema, pageUrlSchema as url, pathsSchema } from './element-schema'
import { blankWorkspace, DEFAULT_WORKSPACE_ID, LIVE_PANE_LIMIT, projectWorkspace } from './library'
import { roleColours, WORKSPACE_INFO_LIMIT, type AppState, type Finding, type LinkCommand, type Pane, type TagCommand, type WorkspaceCommand, type WorkspaceFolder } from './model'
import { LINK_LABEL_LIMIT, LINK_LIMIT, LINK_URL_LIMIT, linkProblem } from './links'
import { emptyTagRegistry, ITEM_TAG_LIMIT, itemTagsProblem, registryProblem, tagNameProblem } from './tags'
import { migrateTiling, tileIds, type Tile, type Tiling } from './tiling'
import { storedThread } from './threads'
import { defaultWorkspaceChord, validWorkspaceChord } from './workspace'

const paneId = z.string().regex(/^[a-zA-Z0-9-]{1,80}$/)
const name = z.string().trim().min(1).max(120)
// Stored items omit `tags` when they have none, so an empty list is never written.
const itemTags = z.array(paneId).min(1).max(ITEM_TAG_LIMIT).optional()
const tagName = z.string().superRefine((value, ctx) => {
  const problem = tagNameProblem(value)
  if (problem) ctx.addIssue({ code: 'custom', message: problem })
})
const tagRegistrySchema = z.object({
  namespaces: z.array(z.object({ id: paneId, name: tagName, exclusive: z.boolean(), colour: z.enum(roleColours).optional() })),
  tags: z.array(z.object({ id: paneId, namespaceId: paneId.nullable(), name: tagName, colour: z.enum(roleColours).optional() }))
}).superRefine((registry, ctx) => {
  const problem = registryProblem(registry)
  if (problem) ctx.addIssue({ code: 'custom', message: problem })
})
const paneSettings = z.object({
  id: paneId,
  label: z.string().max(120).transform(value => value.trim() || 'Unlabelled'),
  startUrl: url,
  wakeUrl: z.string().max(8192).optional(),
  width: z.union([z.literal('fill'), z.number().int().min(240).max(3840)]).default('fill'),
  context: z.string().max(20000).default('')
})
function paneList<T extends { id: string }>(schema: z.ZodType<T>) {
  return z.array(schema).max(LIVE_PANE_LIMIT, `The ${LIVE_PANE_LIMIT}-pane limit is reached.`)
    .refine(panes => new Set(panes.map(pane => pane.id)).size === panes.length, 'Duplicate pane IDs.')
}
const legacyPanesSchema = paneList(paneSettings.extend({
  colour: z.enum(roleColours).optional(),
  session: paneId.optional(),
  hidden: z.boolean().default(false)
}).transform(pane => ({ ...pane, session: pane.session ?? pane.id })))
export const panesSchema = paneList(paneSettings.extend({ session: paneId.nullable() }))
const sessionSchema = z.object({ id: paneId, name, colour: z.enum(roleColours) })
export const sessionNameSchema = name
export const sessionTargetSchema = z.union([
  z.strictObject({ sessionId: paneId }), z.strictObject({ newSession: name })
]).optional()

function migrateSessions(legacyPanes: z.infer<typeof legacyPanesSchema>) {
  const first = new Map<string, typeof legacyPanes[number]>()
  for (const pane of legacyPanes) if (!first.has(pane.session)) first.set(pane.session, pane)
  const used = [...first.values()].flatMap(pane => pane.colour ? [pane.colour] : [])
  const sessions = [...first.values()].map(pane => {
    const colour = pane.colour ?? nextRoleColour(used)
    if (!pane.colour) used.push(colour)
    return { id: pane.session, name: pane.label, colour }
  })
  const panes = legacyPanes.map(({ colour: _colour, hidden: _hidden, ...pane }) => pane)
  return { panes, sessions }
}
export const selectionSchema = elementSchema.extend({
  url, title: z.string().max(1000), timestamp: z.iso.datetime()
})
export const batchIdsSchema = z.array(z.uuid()).refine(ids => new Set(ids).size === ids.length, 'Duplicate finding IDs.').optional()
const findingBase = {
  id: z.uuid(), note: z.string().max(20000), timestamp: z.iso.datetime(),
  exportedAt: z.iso.datetime().optional(),
  archivedAt: z.iso.datetime().optional(),
  ...findingAgentFields,
  thread: storedThread,
  paneSnapshot: z.object({ id: paneId, label: z.string().max(120), context: z.string().max(20000), sessionName: name.optional() }).optional()
}
const legacyElementFinding = selectionSchema.extend({
  ...findingBase, kind: z.literal('element').default('element'),
  paneId, role: z.string().max(120),
  screenshot: z.string().regex(/^(?:[a-f0-9-]{36}\.png|skipped: sensitive path)$/),
})
const legacyGeneralFinding = z.object({
  ...findingBase, kind: z.literal('general'), paneId: paneId.optional(), role: z.string().max(120).optional()
}).strict()
// Stored findings omit `links` when they have none. Old state therefore loads with no links.
const findingLink = z.object({ url: z.string().max(LINK_URL_LIMIT), label: z.string().min(1).max(LINK_LABEL_LIMIT).optional() })
function validLink(link: z.infer<typeof findingLink>, ctx: z.RefinementCtx): void {
  const problem = linkProblem(link)
  if (problem) ctx.addIssue({ code: 'custom', message: problem })
}
const findingLinks = z.array(findingLink.extend({ id: paneId }).superRefine(validLink))
  .min(1).max(LINK_LIMIT).refine(links => new Set(links.map(link => link.id)).size === links.length, 'Duplicate link IDs.').optional()
const elementFindingSchema = legacyElementFinding.extend({ workspaceId: paneId.nullable(), tags: itemTags, links: findingLinks })
const generalFindingSchema = legacyGeneralFinding.extend({ workspaceId: paneId.nullable(), tags: itemTags, links: findingLinks })
export const chromeSchema = z.object({
  sidebarHidden: z.boolean().default(false),
  topBarHidden: z.boolean().default(false),
  toolbarsHidden: z.boolean().default(false),
  zen: z.boolean().default(false),
  keyboardShortcuts: z.boolean().default(false),
  workspaceShortcuts: z.boolean().default(false),
  pickByLetter: z.boolean().default(false),
  workspaceChord: z.string().refine(validWorkspaceChord, 'This shortcut is reserved or unsupported.').default(defaultWorkspaceChord)
})
const tileLeaf = z.object({ paneId })
function tileSchema(depth: number, strict = false): z.ZodType<Tile> {
  const leaf = strict ? tileLeaf.strict() : tileLeaf
  if (!depth) return leaf
  const child = z.lazy(() => tileSchema(depth - 1, strict))
  const split = z.object({ axis: z.enum(['x', 'y']), ratio: z.number().gt(0).lt(1), first: child, second: child })
  return z.union([leaf, strict ? split.strict() : split])
}
const tilingSchema = z.object({
  root: tileSchema(LIVE_PANE_LIMIT - 1).nullable(), current: paneId.nullable(), maximised: paneId.nullable()
})

function validTiling(tiling: Tiling, panes: { id: string }[]): boolean {
  const ids = tileIds(tiling.root)
  return ids.length <= LIVE_PANE_LIMIT && new Set(ids).size === ids.length &&
    ids.every(id => panes.some(pane => pane.id === id)) &&
    (ids.length ? tiling.current !== null && ids.includes(tiling.current) : tiling.current === null) &&
    (tiling.maximised === null || tiling.maximised === tiling.current)
}

export function parseTiling(value: unknown, panes: { id: string }[]): Tiling {
  const tiling = tilingSchema.parse(value)
  if (!validTiling(tiling, panes)) throw new Error('Invalid pane layout.')
  return tiling
}

export const workspaceSizeSchema = z.number().int().min(0).max(65535)
const linkSchema = z.object({ id: paneId, label: name, url, session: paneId.optional() })
const folderSchema = z.object({ id: paneId, name, parentId: paneId.nullable() })
const workspaceInfo = z.string().max(WORKSPACE_INFO_LIMIT).transform(info => info.trim() ? info : '')
const workspaceSettings = z.object({
  id: paneId, name, folderId: paneId.nullable(), tiling: tilingSchema,
  lastOpenedAt: z.iso.datetime().nullable(), links: z.array(linkSchema), info: workspaceInfo.default(''), tags: itemTags
})
const savedWorkspaceSchema = z.union([
  workspaceSettings.extend({ panes: paneList(paneSettings.extend({ session: paneId, tags: itemTags })), sessions: z.array(sessionSchema) }),
  workspaceSettings.extend({ panes: legacyPanesSchema, sessions: z.never().optional() })
    .transform(({ panes, sessions: _sessions, ...item }) => ({ ...item, ...migrateSessions(panes) }))
]).refine(item => validTiling(item.tiling, item.panes), 'Invalid pane layout.')
  .refine(item => {
    const sessions = new Set(item.sessions.map(session => session.id))
    return sessions.size === item.sessions.length && item.panes.every(pane => sessions.has(pane.session)) &&
      item.links.every(link => !link.session || sessions.has(link.session))
  }, 'Invalid workspace session references.')

export const findingScopeSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('workspace'), id: paneId }),
  z.strictObject({ kind: z.literal('folder'), id: paneId }),
  z.strictObject({ kind: z.literal('all') }),
  z.strictObject({ kind: z.literal('unfiled') })
]).optional()

export const workspaceCommandSchema: z.ZodType<WorkspaceCommand> = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('open'), id: paneId, sleepIds: z.array(paneId).refine(ids => new Set(ids).size === ids.length, 'Duplicate workspace IDs.').optional() }),
  z.strictObject({ kind: z.literal('create'), name, folderId: paneId.nullable(), fromCurrent: z.boolean().optional(),
    includeUnsent: z.boolean().optional(), useCurrentUrls: z.boolean().optional() }),
  z.strictObject({ kind: z.literal('rename'), id: paneId, name }),
  z.strictObject({ kind: z.literal('setInfo'), id: paneId, info: workspaceInfo }),
  z.strictObject({ kind: z.literal('duplicate'), id: paneId, name }),
  z.strictObject({ kind: z.literal('move'), id: paneId, folderId: paneId.nullable() }),
  z.strictObject({ kind: z.literal('folder'), name, parentId: paneId.nullable() }),
  z.strictObject({ kind: z.literal('duplicateFolder'), id: paneId, name }),
  z.strictObject({ kind: z.literal('sleep'), id: paneId }),
  z.strictObject({ kind: z.literal('delete'), id: paneId, keepNotes: z.boolean() }),
  z.strictObject({ kind: z.literal('saveLink'), label: name, url }),
  z.strictObject({ kind: z.literal('deleteLink'), id: paneId }),
  z.strictObject({ kind: z.literal('setLinkSession'), workspaceId: paneId, id: paneId, session: paneId.nullable() }),
  z.strictObject({ kind: z.literal('editSession'), workspaceId: paneId, id: paneId, name, colour: z.enum(roleColours) }),
  z.strictObject({ kind: z.literal('removeSession'), workspaceId: paneId, id: paneId, clearData: z.boolean() })
])

const tagTargetSchema = z.strictObject({ kind: z.enum(['finding', 'pane', 'workspace']), id: paneId })
const tagColourSchema = z.enum(roleColours).nullable()
const tagText = z.string().max(200)
const tagUses = z.number().int().nonnegative()
export const tagCommandSchema: z.ZodType<TagCommand> = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.enum(['apply', 'remove']), target: tagTargetSchema, tagId: paneId }),
  z.strictObject({ kind: z.literal('create'), text: tagText, colour: tagColourSchema.optional(), target: tagTargetSchema.optional() }),
  z.strictObject({ kind: z.literal('createNamespace'), name: tagText, exclusive: z.boolean(), colour: tagColourSchema }),
  z.strictObject({ kind: z.literal('editNamespace'), id: paneId, name: tagText, exclusive: z.boolean(), colour: tagColourSchema }),
  z.strictObject({ kind: z.literal('editTag'), id: paneId, name: tagText, colour: tagColourSchema }),
  z.strictObject({ kind: z.enum(['deleteTag', 'deleteNamespace']), id: paneId, uses: tagUses })
])

// Domain rules (URL scheme, credentials, limits) are applied by `applyLinkCommand` with reviewer-facing messages.
export const linkCommandSchema: z.ZodType<LinkCommand> = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('add'), findingId: z.uuid(), url: z.string().max(8192), label: z.string().max(1000).optional() }),
  z.strictObject({ kind: z.literal('remove'), findingId: z.uuid(), linkId: paneId })
])
export const findingLinkActionSchema = z.enum(['open', 'copy'])

const globalSchema = z.object({
  revision: z.number().int().nonnegative().default(0), sensitivePaths: pathsSchema,
  lastExport: z.string().nullable(), chrome: chromeSchema.prefault({})
})

function finishState(state: Omit<AppState, 'panes' | 'tiling' | 'liveWorkspaceIds'>): AppState {
  const panes = new Map<string, { pane: Pane; sessionName?: string }>()
  const workspaces = state.workspaces.map(item => ({
    ...item,
    panes: item.panes.map(pane => {
      const { wakeUrl, ...settings } = pane
      const safe = wakeUrl && safeResumeUrl(wakeUrl, state.sensitivePaths)
      const result = safe ? { ...settings, wakeUrl: safe } : settings
      panes.set(result.id, { pane: result, sessionName: item.sessions.find(session => session.id === pane.session)?.name })
      return result
    })
  }))
  const findings = state.findings.map(original => {
    const migrated = original.exportedAt && !original.sentAt ? { ...original, sentAt: original.exportedAt } : original
    const finding = migrated.kind === 'element' ? redactSensitiveFinding(migrated) : migrated
    if (!finding.paneId) return finding
    const current = panes.get(finding.paneId)
    if (finding.paneSnapshot?.sessionName || (!current && finding.paneSnapshot)) return finding
    const snapshot = finding.paneSnapshot ?? {
      id: finding.paneId, label: current?.pane.label ?? finding.role ?? 'Removed pane', context: current?.pane.context ?? ''
    }
    return { ...finding, paneSnapshot: { ...snapshot, ...(current?.sessionName ? { sessionName: current.sessionName } : {}) } }
  })
  return projectWorkspace({ ...state, workspaces, findings }, [state.activeWorkspaceId])
}

function validFolders(folders: WorkspaceFolder[]): boolean {
  const parents = new Map(folders.map(folder => [folder.id, folder.parentId]))
  if (parents.size !== folders.length) return false
  const resolved = new Set<string>()
  for (const { id } of folders) {
    const ancestors = new Set<string>()
    let current: string | null = id
    while (current !== null && !resolved.has(current)) {
      if (ancestors.has(current) || !parents.has(current)) return false
      ancestors.add(current)
      current = parents.get(current)!
    }
    for (const ancestor of ancestors) resolved.add(ancestor)
  }
  return true
}

// Share state limits and URL validation without inheriting migration defaults
// or accepting extra fields at the portable-file boundary.
export const workspaceFileFields = {
  id: paneId, name, note: findingBase.note, role: legacyElementFinding.shape.role,
  pane: paneSettings.omit({ wakeUrl: true }).extend({
    width: paneSettings.shape.width.removeDefault(), context: paneSettings.shape.context.removeDefault()
  }).strict(),
  session: sessionSchema.omit({ id: true }).strict(),
  link: linkSchema.strict(), folder: folderSchema.strict(), info: workspaceInfo,
  tagName, colour: z.enum(roleColours), findingLink: findingLink.strict().superRefine(validLink),
  tiling: tilingSchema.extend({ root: tileSchema(LIVE_PANE_LIMIT - 1, true).nullable() }).strict(),
  selection: selectionSchema.extend({
    attrs: selectionSchema.shape.attrs.unwrap().strict().optional(),
    bbox: selectionSchema.shape.bbox.strict(),
    viewport: selectionSchema.shape.viewport.strict()
  }).strict(),
  validTiling, validFolders
}

const nestedStateSchema = globalSchema.extend({
  workspaces: z.array(savedWorkspaceSchema).min(1), folders: z.array(folderSchema),
  findings: z.array(z.union([elementFindingSchema, generalFindingSchema])),
  activeWorkspaceId: paneId,
  activityCursor: agentCursorSchema.optional(), agentSeen: agentCursorSchema.optional(),
  tagRegistry: tagRegistrySchema.prefault({ namespaces: [], tags: [] })
}).superRefine((state, ctx) => {
  const workspaceIds = new Set(state.workspaces.map(item => item.id))
  const folders = new Set(state.folders.map(item => item.id))
  const paneOwners = new Map<string, string>()
  const linkIds = new Set<string>()
  const findingIds = new Set<string>()
  const sequences = new Set<number>()
  const invalid = (message: string): void => ctx.addIssue({ code: 'custom', message })
  const checkTags = (tags: string[]) => {
    const problem = itemTagsProblem(state.tagRegistry, tags)
    if (problem) invalid(problem)
  }
  if (workspaceIds.size !== state.workspaces.length || !workspaceIds.has(state.activeWorkspaceId))
    invalid('Invalid workspace IDs or active workspace.')
  if (!validFolders(state.folders)) invalid('Invalid folder IDs or ancestry.')
  for (const item of state.workspaces) {
    if (item.folderId !== null && !folders.has(item.folderId)) invalid('Workspace refers to a missing folder.')
    for (const pane of item.panes) {
      if (paneOwners.has(pane.id)) invalid('Duplicate pane IDs across workspaces.')
      paneOwners.set(pane.id, item.id)
    }
    for (const link of item.links) {
      if (linkIds.has(link.id)) invalid('Duplicate saved link IDs.')
      linkIds.add(link.id)
    }
    if (item.tags) checkTags(item.tags)
    for (const pane of item.panes) if ('tags' in pane && pane.tags) checkTags(pane.tags)
  }
  for (const finding of state.findings) {
    if (findingIds.has(finding.id)) invalid('Duplicate finding IDs.')
    findingIds.add(finding.id)
    if (finding.tags) checkTags(finding.tags)
    if (finding.workspaceId !== null && !workspaceIds.has(finding.workspaceId)) invalid('Finding refers to a missing workspace.')
    const paneOwner = finding.paneId ? paneOwners.get(finding.paneId) : undefined
    // Removed panes are valid; their capture snapshot stays with the finding.
    if (paneOwner && paneOwner !== finding.workspaceId) invalid('Finding refers to a pane in a different workspace.')
    if (finding.paneSnapshot && finding.paneSnapshot.id !== finding.paneId) invalid('Finding pane snapshot does not match its pane.')
    if ((finding.takenBy || finding.resolution) && (!(finding.sentAt || finding.exportedAt) || (finding.takenBy && finding.resolution)))
      invalid('Invalid agent finding state.')
    let previous = 0
    for (const event of finding.history ?? []) {
      if (sequences.has(event.sequence) || event.sequence <= previous || event.sequence > (state.activityCursor ?? 0))
        invalid('Invalid finding event sequence.')
      sequences.add(event.sequence)
      previous = event.sequence
    }
  }
  if ((state.agentSeen ?? 0) > (state.activityCursor ?? 0)) invalid('Invalid activity cursor.')
}).transform(finishState)

const legacyStateSchema = globalSchema.extend({
  workspaces: z.never().optional(), folders: z.never().optional(), activeWorkspaceId: z.never().optional(),
  panes: legacyPanesSchema,
  findings: z.array(z.union([legacyElementFinding, legacyGeneralFinding]))
    .refine(findings => new Set(findings.map(finding => finding.id)).size === findings.length, 'Duplicate finding IDs.')
    .refine(findings => findings.every(finding => !finding.paneSnapshot || finding.paneSnapshot.id === finding.paneId),
      'Finding pane snapshot does not match its pane.'),
  tiling: tilingSchema.optional(),
  layout: z.enum(['columns', 'grid', 'focus']).default('columns'),
  focusPaneId: paneId.nullable().default(null)
}).refine(state => !state.tiling || validTiling(state.tiling, state.panes), 'Invalid pane layout.')
  .transform(({ panes, tiling, layout, focusPaneId, findings, revision, chrome, lastExport, sensitivePaths }) => {
    const first = {
      ...blankWorkspace(DEFAULT_WORKSPACE_ID),
      ...migrateSessions(panes),
      tiling: tiling ?? migrateTiling(layout, panes, focusPaneId)
    }
    const moved: Finding[] = findings.map(finding => ({ ...finding, workspaceId: first.id }))
    return finishState({ revision, chrome, lastExport, sensitivePaths,
      findings: moved, workspaces: [first], folders: [], activeWorkspaceId: first.id, tagRegistry: emptyTagRegistry() })
  })

export const stateSchema = z.union([nestedStateSchema, legacyStateSchema])
