import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { isInitializeRequest, type CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { findingActivity, findingState, recordFindingChanges } from '../shared/agent-findings'
import { agentCursorSchema, agentIdentitySchema, agentLinkSchema, agentNameSchema, agentReplySchema, agentScopeSchema } from '../shared/agent-schema'
import type { AgentCommand, AgentConfig, AgentConnection, AgentIdentity, AgentLoss, AgentPrompt, AgentStatus, FindingChange } from '../shared/agent-types'
import { agentFinding } from '../shared/agent-view'
import { folderWorkspaces, inScope } from '../shared/library'
import type { AppState, ElementFinding, Finding } from '../shared/model'
import { tagNames } from '../shared/tags'
import { commentInput, questionInput, hasUnreadAnswer, hasUnansweredQuestion, writeThread, type AgentThreadCommand } from '../shared/threads'

const gateway = '127.0.0.1'
const mcpPath = '/mcp'
const maximumBody = 64 * 1024
const promptTimeout = 120_000
const idleTimeout = 15 * 60_000
const reconnectGrace = 15_000
const sessionLimit = 24
const promptLimit = 8
const approvalSchema = agentIdentitySchema.extend({
  permission: z.enum(['read', 'manage']), scope: agentScopeSchema, secret: z.string().regex(/^[a-f0-9]{64}$/)
})
type StoredApproval = z.infer<typeof approvalSchema>
const configSchema = z.object({
  port: z.number().int().min(0).max(65535), askBeforeArchive: z.boolean(),
  approvals: z.array(approvalSchema).default([])
})
const findingId = { id: z.uuid() }
const limit = z.number().int().min(1).max(100).default(50)
const identity = ({ id, name, program }: AgentIdentity): AgentIdentity => ({ id, name, program })
const secretBytes = (): string => randomBytes(32).toString('hex')
const now = (): string => new Date().toISOString()

interface Effects {
  state(): AppState
  serial<T>(run: () => Promise<T>): Promise<T>
  commit(state: AppState): Promise<AppState>
  publish(status: AgentStatus): void
  screenshot(finding: ElementFinding): Promise<string | undefined>
}
interface Peer {
  connection: AgentConnection
  mcp: McpServer
  transport: StreamableHTTPServerTransport
  lastSeen: number
  streams: number
}
type Decision = Extract<AgentCommand, { kind: 'approve' | 'refuse' | 'confirmArchive' }>
interface Pending {
  prompt: AgentPrompt
  setupSecret?: string
  settle(decision?: Decision): void
}

function replyError(res: ServerResponse, status: number, message: string): void {
  if (res.destroyed || res.writableEnded) return
  if (res.headersSent) { res.end(); return }
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32000, message } }))
}

async function readBody(req: IncomingMessage, res: ServerResponse): Promise<unknown> {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '')) {
    replyError(res, 415, 'Expected application/json.'); req.resume(); return
  }
  if (Number(req.headers['content-length']) > maximumBody) {
    replyError(res, 413, 'MCP request is too large.'); req.resume(); return
  }
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > maximumBody) {
      replyError(res, 413, 'MCP request is too large.'); req.resume(); return
    }
    chunks.push(chunk)
  }
  try { return JSON.parse(Buffer.concat(chunks, size).toString('utf8')) as unknown } catch {
    replyError(res, 400, 'Invalid MCP JSON.')
  }
}

function result(structuredContent: Record<string, unknown>, png?: string): CallToolResult {
  const content: CallToolResult['content'] = [{ type: 'text', text: JSON.stringify(structuredContent) }]
  if (png) content.push({ type: 'image', mimeType: 'image/png', data: png })
  return { content, structuredContent }
}

export class AgentServer {
  private settings: z.infer<typeof configSchema> = { port: 0, askBeforeArchive: false, approvals: [] }
  private endpoint: string | null = null
  private paused = false
  private approvalEpoch = 0
  private readonly peers = new Map<string, Peer>()
  private readonly setups = new Set<string>()
  private readonly pending = new Map<string, Pending>()
  private readonly losses = new Map<string, AgentLoss>()
  private timer: NodeJS.Timeout | undefined
  private readonly http = createServer({ requestTimeout: 20_000, headersTimeout: 10_000 }, (req, res) => {
    void this.request(req, res).catch(() => replyError(res, 500, 'The local MCP request failed.'))
  })

  constructor(private readonly file: string, private readonly effects: Effects) {}

  static async start(root: string, effects: Effects): Promise<AgentServer> {
    const agent = new AgentServer(join(root, 'agent-access.json'), effects)
    try {
      const data = await readFile(agent.file, 'utf8')
      agent.settings = configSchema.parse(JSON.parse(data))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('Could not read the local agent connection settings.')
    }
    try {
      await agent.listen(agent.settings.port)
    } catch (error) {
      if (!agent.settings.port || (error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error
      await agent.listen(0)
    }
    try {
      const address = agent.http.address()
      if (!address || typeof address === 'string') throw new Error('Could not bind the local agent endpoint.')
      agent.endpoint = `http://${gateway}:${address.port}${mcpPath}`
      await agent.save({ ...agent.settings, port: address.port })
      for (const item of effects.state().findings) if (item.takenBy) agent.addLoss(item.takenBy, 'lost')
      agent.timer = setInterval(() => {
        void effects.serial(async () => {
          const deadline = Date.now() - idleTimeout
          for (const [id, peer] of agent.peers) if (!peer.streams && peer.lastSeen < deadline) agent.drop(id, 'lost')
        })
      }, 15_000).unref()
      return agent
    } catch (error) {
      agent.close()
      throw error
    }
  }

  private listen(port: number): Promise<void> {
    const { promise, resolve, reject } = Promise.withResolvers<void>()
    this.http.once('error', reject)
    this.http.listen(port, gateway, () => { this.http.off('error', reject); resolve() })
    return promise
  }

  private async save(settings: typeof this.settings): Promise<void> {
    await writeFile(`${this.file}.tmp`, JSON.stringify(settings), { mode: 0o600 })
    await rename(`${this.file}.tmp`, this.file)
    this.settings = settings
  }

  config(approvalId?: string): AgentConfig {
    if (!this.endpoint) throw new Error('Local agent access is unavailable.')
    if (approvalId !== undefined) {
      const approval = this.settings.approvals.find(approval => approval.id === approvalId)
      if (!approval) throw new Error('This agent approval has ended.')
      return { endpoint: this.endpoint, secret: approval.secret }
    }
    if (this.setups.size >= sessionLimit) {
      const waiting = new Set([...this.pending.values()].map(request => request.setupSecret))
      for (const secret of this.setups) if (!waiting.has(secret)) { this.setups.delete(secret); break }
    }
    const secret = secretBytes()
    this.setups.add(secret)
    return { endpoint: this.endpoint, secret }
  }

  status(): AgentStatus {
    return {
      endpoint: this.endpoint, paused: this.paused, askBeforeArchive: this.settings.askBeforeArchive,
      approvals: this.settings.approvals.map(({ id, name, program, scope, permission }) => ({ id, name, program, scope, permission })),
      connections: [...this.peers.values()].map(peer => peer.connection), prompts: [...this.pending.values()].map(value => value.prompt),
      losses: [...this.losses.values()]
    }
  }

  private publish(): void { this.effects.publish(this.status()) }

  private waitFor(prompt: AgentPrompt, signal: AbortSignal, setupSecret?: string): Promise<Decision | undefined> {
    if (signal.aborted || this.pending.size >= promptLimit) return Promise.resolve(undefined)
    const { promise, resolve } = Promise.withResolvers<Decision | undefined>()
    const cancel = (): void => settle()
    const timeout = setTimeout(cancel, promptTimeout).unref()
    const settle = (decision?: Decision): void => {
      clearTimeout(timeout)
      signal.removeEventListener('abort', cancel)
      this.pending.delete(prompt.id)
      resolve(decision)
      this.publish()
    }
    this.pending.set(prompt.id, { prompt, settle, setupSecret })
    signal.addEventListener('abort', cancel, { once: true })
    this.publish()
    return promise
  }

  private addLoss(agent: AgentIdentity, reason: AgentLoss['reason']): void {
    if ([...this.losses.values()].some(loss => loss.agent.id === agent.id)) return
    if (!this.effects.state().findings.some(item => item.takenBy?.id === agent.id)) return
    const id = randomUUID()
    this.losses.set(id, { id, agent, at: now(), reason })
  }

  private drop(id: string, reason?: AgentLoss['reason']): void {
    const peer = this.peers.get(id)
    if (!peer) return
    this.peers.delete(id)
    for (const { prompt, settle } of this.pending.values())
      if (prompt.kind === 'archive' && prompt.agent.id === peer.connection.id) settle()
    if (reason) this.addLoss(identity(peer.connection), reason)
    void peer.mcp.close().catch(() => undefined)
    this.publish()
  }

  async command(command: AgentCommand): Promise<AgentStatus> {
    switch (command.kind) {
      case 'approve': case 'refuse': case 'confirmArchive': {
        const request = this.pending.get(command.id)
        if (!request) throw new Error('This agent request is no longer waiting for approval.')
        if (command.kind === 'approve') {
          const state = this.effects.state()
          const { scope } = command
          if (request.prompt.kind !== 'connect' || !(scope.kind === 'folder' ? state.folders : state.workspaces).some(item => item.id === scope.id))
            throw new Error('Choose an available workspace or folder for this connection.')
          if (!request.setupSecret || !this.setups.has(request.setupSecret)) throw new Error('This agent configuration is no longer valid.')
          const approval: StoredApproval = { ...identity(request.prompt), secret: request.setupSecret, scope, permission: command.permission }
          await this.save({ ...this.settings, approvals: [...this.settings.approvals, approval] })
          this.setups.delete(approval.secret)
        }
        if (command.kind === 'confirmArchive' && request.prompt.kind !== 'archive') throw new Error('Not an archive request.')
        request.settle(command)
        break
      }
      case 'disconnect': {
        const entry = [...this.peers].find(([, peer]) => peer.connection.id === command.id)
        if (entry) this.drop(entry[0], 'disconnected')
        break
      }
      case 'revoke': {
        const approvals = this.settings.approvals.filter(approval => approval.id !== command.id)
        if (approvals.length === this.settings.approvals.length) break
        await this.save({ ...this.settings, approvals })
        for (const [id, peer] of this.peers) if (peer.connection.id === command.id) this.drop(id, 'disconnected')
        break
      }
      case 'rotate':
        await this.save({ ...this.settings, approvals: [] })
        this.setups.clear()
        this.approvalEpoch++
        // Existing approvals must not survive a secret rotation.
        for (const request of this.pending.values()) request.settle()
        for (const id of this.peers.keys()) this.drop(id, 'disconnected')
        break
      case 'disconnectAll':
        this.approvalEpoch++
        for (const request of this.pending.values()) request.settle()
        for (const id of this.peers.keys()) this.drop(id, 'disconnected')
        break
      case 'pause':
        this.paused = command.value
        if (this.paused) for (const request of this.pending.values()) if (request.prompt.kind === 'archive') request.settle()
        break
      case 'askBeforeArchive':
        await this.save({ ...this.settings, askBeforeArchive: command.value })
        break
      case 'markSeen': {
        const state = this.effects.state()
        const seen = Math.max(state.agentSeen ?? 0, Math.min(command.cursor, state.activityCursor ?? 0))
        if (seen !== (state.agentSeen ?? 0)) await this.effects.commit({ ...state, agentSeen: seen })
        break
      }
      case 'acknowledgeLoss': {
        const loss = this.losses.get(command.id)
        if (!loss) throw new Error('This disconnection was already reviewed.')
        const state = this.effects.state()
        const selected = new Set(command.release)
        const ids = new Set(state.findings.filter(item => selected.has(item.id) && item.takenBy?.id === loss.agent.id).map(item => item.id))
        if (ids.size) await this.effects.commit(recordFindingChanges(state, ids, { action: 'takeBack' }, { kind: 'reviewer' }, now()))
        this.losses.delete(command.id)
        break
      }
    }
    this.publish()
    return this.status()
  }

  close(): void {
    clearInterval(this.timer)
    for (const request of this.pending.values()) request.settle()
    for (const id of this.peers.keys()) this.drop(id)
    this.http.close()
    this.http.closeAllConnections()
    this.endpoint = null
  }

  private authenticated(req: IncomingMessage, res: ServerResponse): { secret: string; approval?: StoredApproval } | undefined {
    const host = this.endpoint && new URL(this.endpoint).host
    // Node fetch also sends Sec-Fetch-Mode, but not browser site/destination headers.
    if (!host || req.headers.host !== host || req.headers.origin !== undefined ||
        req.headers['sec-fetch-site'] !== undefined || req.headers['sec-fetch-dest'] !== undefined || req.headers['sec-fetch-user'] !== undefined) {
      replyError(res, 403, 'This MCP endpoint accepts only same-machine non-browser clients.'); return
    }
    const secret = req.headers.authorization?.startsWith('Bearer ') ? req.headers.authorization.slice(7) : ''
    if (secret.length === 64) {
      const supplied = Buffer.from(secret)
      if (supplied.length === 64) {
        const matches = (expected: string) => timingSafeEqual(supplied, Buffer.from(expected))
        const approval = this.settings.approvals.find(approval => matches(approval.secret))
        if (approval) return { secret, approval }
        for (const setup of this.setups) if (matches(setup)) return { secret }
      }
    }
    replyError(res, 401, 'The Lookover connection secret is missing, expired or incorrect.')
  }

  private async request(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const auth = this.authenticated(req, res)
    if (!auth) { req.resume(); return }
    if (req.url !== mcpPath) { replyError(res, 404, 'Use the configured MCP endpoint.'); req.resume(); return }
    if (req.method !== 'POST' && req.method !== 'GET' && req.method !== 'DELETE') {
      res.setHeader('Allow', 'GET, POST, DELETE'); replyError(res, 405, 'Unsupported MCP method.'); req.resume(); return
    }
    const epoch = this.approvalEpoch
    res.setHeader('Cache-Control', 'no-store')
    const id = req.headers['mcp-session-id']
    const peer = typeof id === 'string' ? this.peers.get(id) : undefined
    if (id !== undefined && (!peer || peer.connection.id !== auth.approval?.id)) {
      replyError(res, 404, 'This agent session has ended; connect again.'); req.resume(); return
    }
    const body = req.method === 'POST' ? await readBody(req, res) : undefined
    if (res.destroyed || res.writableEnded) return
    if (epoch !== this.approvalEpoch) {
      if (this.authenticated(req, res)) replyError(res, 403, 'Connect again after agent connections were reset.')
      return
    }
    if (auth.approval ? !this.settings.approvals.includes(auth.approval) : !this.setups.has(auth.secret)) {
      replyError(res, 401, 'This agent credential is no longer available.'); return
    }
    if (peer && typeof id === 'string') {
      if (this.peers.get(id) !== peer) { replyError(res, 404, 'This agent session has ended; connect again.'); return }
      peer.lastSeen = Date.now()
      if (req.method === 'GET' && req.headers.accept?.includes('text/event-stream') && peer.streams === 0) {
        peer.streams++
        res.once('close', () => {
          peer.streams--
          const closedAt = Date.now()
          setTimeout(() => {
            void this.effects.serial(async () => {
              if (!peer.streams && peer.lastSeen <= closedAt && this.peers.get(id) === peer) this.drop(id, 'lost')
            })
          }, reconnectGrace).unref()
        })
      }
      await peer.transport.handleRequest(req, res, body)
      return
    }
    if (req.method !== 'POST' || !isInitializeRequest(body)) {
      replyError(res, 400, 'Initialize a Lookover MCP session first.'); return
    }
    if (!req.headers.accept?.includes('application/json') || !req.headers.accept.includes('text/event-stream')) {
      replyError(res, 406, 'Accept application/json and text/event-stream.'); return
    }
    const cancel = new AbortController()
    res.once('close', () => cancel.abort())
    let approval = auth.approval
    if (!approval) {
      const program = agentNameSchema.safeParse(body.params.clientInfo.name)
      const name = agentNameSchema.safeParse(body.params.clientInfo.title ?? body.params.clientInfo.name)
      if (!program.success || !name.success) { replyError(res, 400, 'Supply a valid agent name and program.'); return }
      if ([...this.pending.values()].some(request => request.setupSecret === auth.secret)) {
        replyError(res, 409, 'This agent configuration is already waiting for approval.'); return
      }
      const prompt: AgentPrompt = { kind: 'connect', id: randomUUID(), name: name.data, program: program.data }
      const decision = await this.waitFor(prompt, cancel.signal, auth.secret)
      if (decision?.kind === 'approve') approval = this.settings.approvals.find(item => item.id === prompt.id)
      if (!approval || cancel.signal.aborted || epoch !== this.approvalEpoch || !this.endpoint) {
        replyError(res, 403, 'Agent connection was not approved.'); return
      }
    }
    const grant = approval
    const previousSession = () => {
      for (const [id, peer] of this.peers) if (peer.connection.id === grant.id) return id
    }
    if (this.peers.size >= sessionLimit && !previousSession()) { replyError(res, 503, 'Too many agent connections.'); return }
    const sessionId = randomUUID()
    const connection: AgentConnection = { ...identity(grant), permission: grant.permission, scope: grant.scope, connectedAt: now() }
    const mcp = new McpServer({ name: 'Lookover', version: '1.0.0' }, { maxToolInputElements: 24 })
    const transport = new StreamableHTTPServerTransport({
      enableJsonResponse: true, maxRequestBodySize: maximumBody, sessionIdGenerator: () => sessionId,
      onsessioninitialized: () => this.effects.serial(async () => {
        const previous = previousSession()
        if (cancel.signal.aborted || epoch !== this.approvalEpoch || !this.endpoint ||
            !this.settings.approvals.includes(grant) || (!previous && this.peers.size >= sessionLimit))
          throw new Error('This approval is no longer available for a new session.')
        if (previous) this.drop(previous)
        this.peers.set(sessionId, agent)
        for (const [id, loss] of this.losses) if (loss.agent.id === grant.id) this.losses.delete(id)
        this.publish()
      }),
      onsessionclosed: () => this.effects.serial(async () => this.drop(sessionId, 'lost'))
    })
    const agent: Peer = { connection, mcp, transport, lastSeen: Date.now(), streams: 0 }
    this.registerTools(agent)
    try {
      await mcp.connect(transport)
      await transport.handleRequest(req, res, body)
    } finally {
      if (!transport.sessionId || !this.peers.has(sessionId)) await mcp.close()
    }
  }

  private requirePeer(peer: Peer, write = false): AppState {
    const id = peer.transport.sessionId
    if (!id || this.peers.get(id) !== peer) throw new Error('This agent session has ended.')
    if (write && peer.connection.permission !== 'manage') throw new Error('This agent is read only.')
    if (write && this.paused) throw new Error('Reviewer paused agent changes.')
    return this.effects.state()
  }

  private scopeFinding(peer: Peer, state: AppState, id: string): Finding {
    const finding = inScope(state, peer.connection.scope).find(item => item.id === id)
    if (!finding) throw new Error('Finding is not available in this agent scope.')
    return finding
  }

  private async apply(peer: Peer, state: AppState, ids: Set<string>, change: FindingChange): Promise<AppState> {
    const updated = recordFindingChanges(state, ids, change, { kind: 'agent', agent: identity(peer.connection) }, now())
    return updated === state ? state : this.effects.commit(updated)
  }

  private registerTools(peer: Peer): void {
    const { mcp } = peer
    mcp.registerTool('list_findings', {
      description: 'List findings in your approved scope. Returned findings are marked Sent if not already sent.',
      inputSchema: z.strictObject({
        status: z.enum(['unsent', 'sent', 'taken', 'resolved', 'all']).default('all'),
        archive: z.enum(['active', 'archived', 'all']).default('active'), paneId: z.string().max(80).optional(),
        kind: z.enum(['element', 'general', 'all']).default('all'), query: z.string().max(500).optional(),
        answeredSinceRead: z.boolean().optional().describe('Only findings with answers this approval has not read.'),
        unanswered: z.boolean().optional().describe('Only findings with at least one unanswered question.'),
        limit, offset: agentCursorSchema.default(0)
      })
    }, args => this.effects.serial(async () => {
      const state = this.requirePeer(peer)
      const query = args.query?.trim().toLowerCase()
      const available = inScope(state, peer.connection.scope).filter(item => {
        const { stage, archived } = findingState(item)
        if ((args.status !== 'all' && args.status !== stage) || (args.archive !== 'all' && archived !== (args.archive === 'archived')) ||
            (args.kind !== 'all' && args.kind !== item.kind)) return false
        if ((args.answeredSinceRead && !hasUnreadAnswer(item, peer.connection.id)) ||
            (args.unanswered && !hasUnansweredQuestion(item))) return false
        if (!query && args.paneId === undefined) return true
        const record = agentFinding(state, item)
        if (args.paneId !== undefined && (!('paneId' in record) || record.paneId !== args.paneId)) return false
        return !query || [record.note, 'role' in record ? record.role : undefined,
          'url' in record ? record.url : undefined, 'selector' in record ? record.selector : undefined, ...(record.tags ?? [])]
          .some(value => value?.toLowerCase().includes(query))
      }).slice(args.offset, args.offset + args.limit)
      const ids = new Set(available.map(item => item.id))
      const next = await this.apply(peer, state, ids, { action: 'read' })
      return result({ findings: next.findings.filter(item => ids.has(item.id)).map(item => agentFinding(next, item)) })
    }))
    mcp.registerTool('get_finding', {
      description: 'Read one finding, its thread and its permitted PNG. Marks the finding Sent and records your read of each answer.',
      inputSchema: z.strictObject(findingId)
    }, ({ id }) => this.effects.serial(async () => {
      const state = this.requirePeer(peer)
      const item = this.scopeFinding(peer, state, id)
      const view = agentFinding(state, item)
      const png = item.kind === 'element' && 'screenshot' in view && view.screenshot === 'available' ? await this.effects.screenshot(item) : undefined
      this.requirePeer(peer)
      const next = await this.apply(peer, state, new Set([id]), { action: 'read', includeThread: true })
      const current = this.scopeFinding(peer, next, id)
      const finding = agentFinding(next, current)
      const thread = current.thread?.map(entry => {
        if (entry.kind !== 'answer') return entry
        const { reads: _reads, ...visible } = entry
        return visible
      }) ?? []
      return result({ finding: { ...finding, thread, ...(!png && 'screenshot' in finding && finding.screenshot === 'available'
        ? { screenshot: 'unavailable' } : {}) } }, png)
    }))
    mcp.registerTool('get_activity', {
      description: 'Get scoped finding history after an activity cursor, oldest first. Pass the returned cursor to get the next page.',
      inputSchema: z.strictObject({ cursor: agentCursorSchema.default(0), limit })
    }, ({ cursor, limit }) => this.effects.serial(async () => {
      const state = this.requirePeer(peer)
      return result(findingActivity(inScope(state, peer.connection.scope), cursor, limit))
    }))
    mcp.registerTool('get_workspace_info', {
      description: 'Read reviewer-written plain-text info and tag names in your approved workspace or folder. Pass workspaceId for one workspace, or page through the workspaces in scope.',
      inputSchema: z.strictObject({ workspaceId: agentScopeSchema.shape.id.optional(), limit, offset: agentCursorSchema.default(0) }),
      annotations: { readOnlyHint: true }
    }, ({ workspaceId, limit, offset }) => this.effects.serial(async () => {
      const state = this.requirePeer(peer)
      const { scope } = peer.connection
      let workspaces = scope.kind === 'folder' ? folderWorkspaces(state, scope.id) : state.workspaces.filter(item => item.id === scope.id)
      if (workspaceId !== undefined) {
        workspaces = workspaces.filter(item => item.id === workspaceId)
        if (!workspaces.length) throw new Error('Workspace is not available in this agent scope.')
      } else workspaces = workspaces.slice(offset, offset + limit)
      return result({ workspaces: workspaces.map(({ id, name, info, tags }) => {
        const names = tagNames(state.tagRegistry, tags)
        return { id, name, info: info ?? '', ...(names.length ? { tags: names } : {}) }
      }) })
    }))
    if (peer.connection.permission === 'read') return
    const post = (id: string, command: AgentThreadCommand) => this.effects.serial(async () => {
      const state = this.requirePeer(peer, true)
      const item = this.scopeFinding(peer, state, id)
      const at = now()
      const { thread, entry, action } = writeThread(item.thread ?? [], command, { kind: 'agent', name: peer.connection.name }, at, randomUUID)
      const next = recordFindingChanges(state, new Set([id]), { action, thread }, { kind: 'agent', agent: identity(peer.connection) }, at)
      await this.effects.commit(next)
      return result({ entry })
    })
    mcp.registerTool('comment_on_finding', {
      description: 'Append a plain-text comment to a finding. Optionally reply to an earlier thread entry by its ID.',
      inputSchema: commentInput.extend(findingId)
    }, ({ id, ...args }) => post(id, { ...args, kind: 'comment' }))
    mcp.registerTool('ask_about_finding', {
      description: 'Append a question for the reviewer. Single and multiple choice take 2–10 options. Yes/no and text take no options. Choice questions also offer Other.',
      inputSchema: questionInput.safeExtend(findingId)
    }, ({ id, ...args }) => post(id, { ...args, kind: 'question' }))
    const manage = (id: string, change: FindingChange, expected?: string) => this.effects.serial(async () => {
      const state = this.requirePeer(peer, true)
      const item = this.scopeFinding(peer, state, id)
      if (expected && stateToken(item) !== expected) throw new Error('Finding state changed before approval; review it and ask again.')
      const next = await this.apply(peer, state, new Set([id]), change)
      return result({ finding: agentFinding(next, this.scopeFinding(peer, next, id)) })
    })
    mcp.registerTool('take_finding', { description: 'Take a Sent finding for yourself.', inputSchema: z.strictObject(findingId) },
      ({ id }) => manage(id, { action: 'take' }))
    mcp.registerTool('release_finding', { description: 'Return a finding you hold to Sent.', inputSchema: z.strictObject(findingId) },
      ({ id }) => manage(id, { action: 'release' }))
    mcp.registerTool('resolve_finding', { description: 'Resolve a finding you hold, with a reply and optional issue URL.',
      inputSchema: z.strictObject({ ...findingId, reply: agentReplySchema, link: agentLinkSchema.optional() }) },
    ({ id, reply, link }) => manage(id, { action: 'resolve', reply, link }))
    mcp.registerTool('archive_finding', { description: 'Archive a finding, asking the reviewer first if required.', inputSchema: z.strictObject(findingId) },
      async ({ id }, { signal }) => {
        // Decide or park the request at the state owner. Never hold the state queue while a reviewer considers it.
        const request = await this.effects.serial(async () => {
          const state = this.requirePeer(peer, true)
          const item = this.scopeFinding(peer, state, id)
          if (item.archivedAt || item.takenBy && item.takenBy.id !== peer.connection.id)
            throw new Error('This action is not available for the current finding state.')
          if (!this.settings.askBeforeArchive) {
            const next = await this.apply(peer, state, new Set([id]), { action: 'archive' })
            return { applied: result({ finding: agentFinding(next, this.scopeFinding(peer, next, id)) }) }
          }
          if ([...this.pending.values()].some(({ prompt }) => prompt.kind === 'archive' && prompt.findingId === id))
            throw new Error('This finding is already waiting for archive approval.')
          return { expected: stateToken(item), decision: this.waitFor({ kind: 'archive', id: randomUUID(), agent: identity(peer.connection),
            findingId: id, note: item.note }, signal) }
        })
        if (request.applied) return request.applied
        if ((await request.decision)?.kind !== 'confirmArchive' || signal.aborted) throw new Error('Reviewer did not approve archive.')
        return manage(id, { action: 'archive' }, request.expected)
      })
  }
}

function stateToken(item: Finding): string {
  const event = item.history?.findLast(event => event.before.stage !== event.after.stage || event.before.archived !== event.after.archived)
  return `${item.workspaceId}:${event?.sequence ?? 0}`
}
