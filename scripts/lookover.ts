#!/usr/bin/env bun
import { constants } from 'node:fs'
import { open, rename, rm, writeFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { z } from 'zod'
import { agentLinkSchema, agentNameSchema, agentReplySchema, agentScopeSchema } from '../src/shared/agent-schema'
import { commentInput, questionInput } from '../src/shared/threads'

const usage = `Usage: bun run lookover <command>
  list [--status unsent|sent|taken|resolved|all] [--archive active|archived|all]
       [--pane ID] [--kind element|general|all] [--query TEXT] [--limit N] [--offset N]
       [--answered-since-read] [--unanswered]
  show ID [--png]                  Include screenshot as screenshot.{mimeType,data} (base64)
  workspace-info [--workspace ID] [--limit N] [--offset N]
  take ID | release ID | archive ID
  resolve ID --reply TEXT [--link URL]
  comment ID --text TEXT [--reply-to ENTRY_ID]
  ask ID --type single|multiple|yes-no|text --text TEXT [--options JSON] [--reply-to ENTRY_ID]
       --options is an array of {label, explanation?, recommended?} objects
  activity [--cursor N] [--limit N]

Set LOOKOVER_URL and LOOKOVER_SECRET from More > Agents. Set LOOKOVER_SESSION_FILE
in a private local directory to reuse one approval across commands (needed for a
multi-command workflow). LOOKOVER_AGENT_NAME defaults to Lookover CLI.`

const tools = {
  list: 'list_findings', show: 'get_finding', take: 'take_finding', release: 'release_finding',
  resolve: 'resolve_finding', archive: 'archive_finding', activity: 'get_activity', 'workspace-info': 'get_workspace_info',
  comment: 'comment_on_finding', ask: 'ask_about_finding'
} as const

type Command = keyof typeof tools
const options = {
  status: { type: 'string' }, archive: { type: 'string' }, pane: { type: 'string' }, kind: { type: 'string' },
  query: { type: 'string' }, limit: { type: 'string' }, offset: { type: 'string' }, cursor: { type: 'string' },
  reply: { type: 'string' }, link: { type: 'string' }, png: { type: 'boolean' }, workspace: { type: 'string' },
  text: { type: 'string' }, type: { type: 'string' }, options: { type: 'string' }, 'reply-to': { type: 'string' },
  'answered-since-read': { type: 'boolean' }, unanswered: { type: 'boolean' }
} as const
const allowed: Record<Command, readonly (keyof typeof options)[]> = {
  list: ['status', 'archive', 'pane', 'kind', 'query', 'limit', 'offset', 'answered-since-read', 'unanswered'], activity: ['cursor', 'limit'],
  'workspace-info': ['workspace', 'limit', 'offset'],
  comment: ['text', 'reply-to'], ask: ['text', 'reply-to', 'type', 'options'],
  show: ['png'], resolve: ['reply', 'link'], take: [], release: [], archive: []
}
const choices: Record<string, readonly string[]> = {
  status: ['unsent', 'sent', 'taken', 'resolved', 'all'], archive: ['active', 'archived', 'all'],
  kind: ['element', 'general', 'all']
}
const findingId = z.uuid()

function parseCommand(args: string[]) {
  const [word, ...rest] = args
  if (!word || !Object.hasOwn(tools, word)) throw new Error('Choose a command (see --help).')
  const command = word as Command
  const { values, positionals } = parseArgs({ args: rest, options, allowPositionals: true })
  const wantId = command !== 'list' && command !== 'activity' && command !== 'workspace-info'
  if (positionals.length !== Number(wantId) || (wantId && !positionals[0].trim())) {
    throw new Error(wantId ? `${command} requires exactly one finding ID.` : `${command} takes no positional arguments.`)
  }
  if (wantId && !findingId.safeParse(positionals[0].trim()).success) throw new Error('Use a finding ID from lookover list.')
  const params: Record<string, unknown> = wantId ? { id: positionals[0].trim() } : {}
  for (const [key, value] of Object.entries(values)) {
    if (!allowed[command].includes(key as keyof typeof options)) throw new Error(`--${key} is not valid for ${command}.`)
    if (key === 'answered-since-read') params.answeredSinceRead = value
    if (key === 'unanswered') params.unanswered = value
    if (typeof value !== 'string') continue
    const trimmed = value.trim()
    if (!trimmed) throw new Error(`--${key} must not be empty.`)
    if (choices[key] && !choices[key].includes(trimmed)) throw new Error(`--${key} must be one of ${choices[key].join(', ')}.`)
    if (key === 'limit' || key === 'cursor' || key === 'offset') {
      const number = Number(trimmed)
      if (!/^\d+$/.test(trimmed) || !Number.isSafeInteger(number) || (key === 'limit' && (number < 1 || number > 100))) {
        throw new Error(`--${key} must be ${key === 'limit' ? 'an integer from 1 to 100' : 'a nonnegative safe integer'}.`)
      }
      params[key] = number
    } else if (key === 'link' || key === 'reply') {
      const parsed = (key === 'link' ? agentLinkSchema : agentReplySchema).safeParse(trimmed)
      if (!parsed.success) throw new Error(`--${key}: ${parsed.error.issues[0].message}`)
      params[key] = parsed.data
    } else if (key === 'workspace') {
      if (!agentScopeSchema.shape.id.safeParse(trimmed).success) throw new Error('Use a workspace ID from lookover workspace-info.')
      params.workspaceId = trimmed
    } else if (key === 'reply-to') {
      params.replyTo = trimmed
    } else if (key === 'options') {
      try { params.options = JSON.parse(trimmed) } catch { throw new Error('--options must be a JSON array.') }
    } else {
      if (key === 'pane' && trimmed.length > 80) throw new Error('--pane must be at most 80 characters.')
      if (key === 'query' && trimmed.length > 500) throw new Error('--query must be at most 500 characters.')
      params[key === 'pane' ? 'paneId' : key] = trimmed
    }
  }
  if (command === 'resolve' && !params.reply) throw new Error('resolve requires --reply TEXT.')
  if (command === 'comment' || command === 'ask') {
    const { id, ...input } = params
    if (!input.text) throw new Error(`${command} requires --text TEXT.`)
    if (command === 'ask' && !input.type) throw new Error('ask requires --type single|multiple|yes-no|text.')
    const parsed = (command === 'ask' ? questionInput : commentInput).safeParse(input)
    if (!parsed.success) throw new Error(parsed.error.issues[0].message)
    return { tool: tools[command], params: { id, ...parsed.data }, png: false }
  }
  return { tool: tools[command], params, png: values.png }
}

const protocol = '2025-11-25'
const protocols = [protocol, '2025-06-18', '2025-03-26']
const validSessionId = (value: unknown): value is string => typeof value === 'string' && /^[\x21-\x7e]{1,1024}$/.test(value)
type Session = { endpoint: string; id: string; version: string }

type ToolResult = {
  structuredContent?: Record<string, unknown>
  isError?: boolean
  content: { type: string; text?: string; mimeType?: string; data?: string }[]
}

type RpcResponse = {
  jsonrpc: string; id: string; result?: { protocolVersion?: string } & ToolResult; error?: { message: string }
}

async function loadSession(path: string, endpoint: string): Promise<Session | undefined> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(error => {
    if (error.code === 'ENOENT') return undefined
    throw error
  })
  if (!file) return undefined
  try {
    const info = await file.stat()
    const uid = process.getuid?.()
    if (!info.isFile() || (info.mode & 0o077) !== 0 || (uid !== undefined && info.uid !== uid) || info.size > 4096) {
      throw new Error('LOOKOVER_SESSION_FILE must be a small private file owned by you (mode 0600).')
    }
    const text = await file.readFile('utf8')
    let session: Partial<Session> | null
    try { session = JSON.parse(text) as Partial<Session> | null } catch { session = null }
    if (!session || typeof session.endpoint !== 'string' || !validSessionId(session.id) || !session.version || !protocols.includes(session.version)) {
      throw new Error('Invalid LOOKOVER_SESSION_FILE. Remove it to request approval again.')
    }
    if (session.endpoint === endpoint) return { endpoint, id: session.id, version: session.version }
  } finally {
    await file.close()
  }
}

async function saveSession(path: string, session: Session): Promise<void> {
  const temp = `${path}.${crypto.randomUUID()}.tmp`
  await writeFile(temp, JSON.stringify(session) + '\n', { flag: 'wx', mode: 0o600 })
  try {
    await rename(temp, path)
  } finally {
    await rm(temp, { force: true })
  }
}

class HttpError extends Error {
  constructor(readonly status: number, message: string) { super(message) }
}

async function main(args: string[]): Promise<void> {
  if (!args.length || args.includes('--help') && args.length <= 2) { console.log(usage); return }
  const { tool, params, png } = parseCommand(args)
  const { LOOKOVER_URL: endpoint, LOOKOVER_SECRET: secret, LOOKOVER_SESSION_FILE: path, LOOKOVER_AGENT_NAME } = process.env
  const port = endpoint && /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/mcp$/.exec(endpoint)
  if (!endpoint || !port || Number(port[1]) > 65535 || port[0] !== endpoint) {
    throw new Error('Set LOOKOVER_URL to the exact http://127.0.0.1:<port>/mcp endpoint shown in More > Agents.')
  }
  if (!secret || !/^[\x21-\x7e]+$/.test(secret)) throw new Error('Set LOOKOVER_SECRET from More > Agents.')
  const name = agentNameSchema.safeParse(LOOKOVER_AGENT_NAME?.trim() || 'Lookover CLI')
  if (!name.success) throw new Error('LOOKOVER_AGENT_NAME must be 1–120 characters without control characters.')
  const url = endpoint
  let session = path ? await loadSession(path, url) : undefined

  async function exchange(method: string, parameters?: object, notification = false) {
    const id = notification ? undefined : crypto.randomUUID()
    const response = await fetch(url, {
      method: 'POST', redirect: 'error', proxy: false, signal: AbortSignal.timeout(125_000),
      headers: {
        authorization: `Bearer ${secret}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream',
        ...(session && { 'mcp-session-id': session.id, 'mcp-protocol-version': session.version })
      },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params: parameters })
    }).catch(error => {
      throw new Error(error.name === 'TimeoutError'
        ? 'Lookover request timed out. Check the app for a pending approval or archive prompt.'
        : 'Could not reach the local Lookover endpoint. Check that the app is running and LOOKOVER_URL is current.')
    })
    if (!response.ok) {
      await response.body?.cancel()
      const detail = response.status === 401 ? 'Check LOOKOVER_SECRET in More > Agents.'
        : response.status === 403 ? 'Lookover refused the request. Check approval in the app.'
        : response.status === 404 ? 'The agent session is no longer connected.' : 'Check the Lookover app.'
      throw new HttpError(response.status, `Lookover returned HTTP ${response.status}. ${detail}`)
    }
    if (notification && response.status === 202) return {}
    if (!response.headers.get('content-type')?.startsWith('application/json')) {
      await response.body?.cancel()
      throw new Error('Expected a JSON response from the Lookover MCP endpoint.')
    }
    const body = await response.json() as RpcResponse | null
    if (body?.jsonrpc !== '2.0' || body.id !== id) throw new Error('Invalid Lookover MCP response.')
    if (body.error) throw new Error(body.error.message)
    if (!body.result) throw new Error('Lookover did not return an MCP result.')
    return { id: response.headers.get('mcp-session-id'), result: body.result }
  }

  async function connect() {
    console.error('Waiting for approval in Lookover…')
    const { id, result } = await exchange('initialize', { protocolVersion: protocol, capabilities: {}, clientInfo: { name: name.data, version: '1' } })
    const version = result?.protocolVersion
    if (!validSessionId(id) || !version || !protocols.includes(version)) throw new Error('Lookover did not negotiate a reusable MCP session.')
    session = { endpoint: url, id, version }
    await exchange('notifications/initialized', undefined, true)
    if (path) await saveSession(path, session)
  }

  let keepSession = false
  try {
    if (!session) await connect()
    keepSession = Boolean(path)
    const call = () => exchange('tools/call', { name: tool, arguments: params })
    const { result } = await call().catch(async error => {
      // A session 404 is returned before tool dispatch. Never retry an ambiguous mutation.
      if (!(error instanceof HttpError) || error.status !== 404 || !keepSession) throw error
      keepSession = false
      session = undefined
      await connect()
      keepSession = true
      return call()
    })
    if (result?.isError) throw new Error(result.content.find(content => content.type === 'text')?.text || 'Lookover refused the tool action.')
    if (!result?.structuredContent) throw new Error('Lookover did not return structured tool output.')
    const image = png && result.content.find(content => content.type === 'image' && content.mimeType === 'image/png')
    const output = image ? { ...result.structuredContent, screenshot: { mimeType: image.mimeType, data: image.data } } : result.structuredContent
    console.log(JSON.stringify(output))
  } finally {
    if (session && !keepSession) {
      // A one-shot invocation has no way to resume this connection.
      await fetch(url, {
        method: 'DELETE', redirect: 'error', proxy: false, signal: AbortSignal.timeout(2000),
        headers: { authorization: `Bearer ${secret}`, 'mcp-session-id': session.id, 'mcp-protocol-version': session.version }
      }).then(response => response.body?.cancel()).catch(() => {})
    }
  }
}

try {
  await main(process.argv.slice(2))
} catch (error) {
  const message = error instanceof Error ? error.message : 'Unexpected Lookover error.'
  const secret = process.env.LOOKOVER_SECRET
  console.error(`lookover: ${secret ? message.replaceAll(secret, '[redacted]') : message}`)
  process.exitCode = 1
}
