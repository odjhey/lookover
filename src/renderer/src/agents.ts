import { findingStage } from '../../shared/agent-findings'
import type { AgentCommand, AgentConfig, AgentIdentity, AgentLoss, AgentPermission, AgentPrompt, AgentScope, AgentStatus, FindingActor, FindingEvent, FindingStage, FindingState, ReviewerFindingAction } from '../../shared/agent-types'
import { inScope } from '../../shared/library'
import { linkDisplay } from '../../shared/links'
import type { AppState, Finding, FindingScope, ReviewAPI } from '../../shared/model'

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T
const stageLabels: Record<FindingStage, string> = { unsent: 'Not sent', sent: 'Sent', taken: 'Taken', resolved: 'Resolved' }
const eventLabels: Record<FindingEvent['action'], string> = {
  read: 'Read', send: 'Sent', take: 'Took', release: 'Released', resolve: 'Resolved', archive: 'Archived',
  reopen: 'Reopened', takeBack: 'Took back', restore: 'Restored',
  comment: 'Commented', question: 'Asked a question', answer: 'Answered', changeAnswer: 'Changed an answer'
}
const actionLabels = { reopen: 'Reopen', takeBack: 'Take back', restore: 'Restore' } satisfies Record<ReviewerFindingAction, string>
const clock = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' })
const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'short' })
const time = (at: string): string => clock.format(new Date(at))
const scopeKey = (scope: FindingScope): string => 'id' in scope ? `${scope.kind}:${scope.id}` : scope.kind
const itemCount = (count: number): string => `${count} ${count === 1 ? 'item' : 'items'}`
const permissionLabels: Record<AgentPermission, string> = { manage: 'Read and manage', read: 'Read only' }
const clientInstructions = {
  claude: 'Paste into your terminal and press Enter, then start Claude Code from any folder. Lookover will ask you to approve it.',
  codex: 'Paste into ~/.codex/config.toml, save, then start Codex. Lookover will ask you to approve it.',
  cursor: 'Paste into ~/.cursor/mcp.json, save, then restart Cursor. Lookover will ask you to approve it.',
  other: 'Paste into your client’s MCP settings and start the client. Lookover will ask you to approve it.'
}
type SetupClient = keyof typeof clientInstructions
const clientPreference = 'lookover.agent-client'

function node<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag)
  if (text) el.textContent = text
  if (className) el.className = className
  return el
}
function timeNode(at: string, full = false): HTMLTimeElement {
  const el = node('time', full ? date.format(new Date(at)) : time(at))
  el.dateTime = at
  el.title = date.format(new Date(at))
  return el
}
function actorTag(actor: AgentIdentity): HTMLElement {
  const tag = node('span', undefined, 'agent-tag')
  const diamond = node('span', '◆ ')
  diamond.setAttribute('aria-hidden', 'true')
  const name = node('bdi', actor.name)
  tag.append(diamond, name)
  return tag
}
function actorNode(actor: FindingActor): HTMLElement {
  return actor.kind === 'agent' ? actorTag(actor.agent) : node('strong', 'You')
}
function stageLabel(state: FindingState): string {
  return state.archived ? 'Archived' : stageLabels[state.stage]
}
function stateChanged(event: FindingEvent): boolean {
  return event.before.stage !== event.after.stage || event.before.archived !== event.after.archived
}
function isChange(event: FindingEvent): boolean {
  return stateChanged(event) || event.action === 'comment' || event.action === 'question' ||
    event.action === 'answer' || event.action === 'changeAnswer'
}
function transition(event: FindingEvent): string {
  return stateChanged(event) ? `${stageLabel(event.before)} → ${stageLabel(event.after)}` : 'No state change'
}
function undoAction(finding: Finding): ReviewerFindingAction | undefined {
  if (finding.archivedAt) return 'restore'
  const stage = findingStage(finding)
  return stage === 'resolved' ? 'reopen' : stage === 'taken' ? 'takeBack' : undefined
}

export function createAgentUI(opts: {
  api: ReviewAPI
  state: () => AppState
  scope: () => FindingScope
  scopes: () => FindingScope[]
  scopeLabel: (scope: FindingScope) => string
  openFinding: (finding: Finding) => void
  applyReviewState: (state: AppState, action: ReviewerFindingAction) => void
  act: (action: () => Promise<void>) => void
  status: (message: string, error?: boolean) => void
  closeMenus: () => void
  button: (label: string, action: () => void, name?: string) => HTMLButtonElement
}) {
  const { api, button } = opts
  const settings = $<HTMLDialogElement>('agent-settings')
  const activity = $<HTMLDialogElement>('agent-activity')
  const approval = $<HTMLDialogElement>('agent-approval')
  const archive = $<HTMLDialogElement>('agent-archive')
  const lossDialog = $<HTMLDialogElement>('agent-loss')
  const popover = $('agent-popover')
  const chip = $<HTMLButtonElement>('agent-chip')
  const approvalScope = $<HTMLSelectElement>('agent-approval-scope')
  const approvalPermission = $<HTMLSelectElement>('agent-approval-permission')
  const activityScope = $<HTMLSelectElement>('agent-activity-scope')
  const activityPeriod = $<HTMLSelectElement>('agent-activity-period')
  const activityActor = $<HTMLSelectElement>('agent-activity-actor')
  const activityChanges = $<HTMLInputElement>('agent-activity-changes')
  const markSeen = $<HTMLButtonElement>('agent-mark-seen')
  const configReveal = $<HTMLButtonElement>('agent-reveal-config')
  const configChoice = $<HTMLSelectElement>('agent-config-choice')
  const clientChoice = $<HTMLSelectElement>('agent-client')
  const copySetup = $<HTMLButtonElement>('agent-copy-setup')
  const advanced = $<HTMLDetailsElement>('agent-advanced')
  const rememberedClient = localStorage.getItem(clientPreference)
  if (rememberedClient && Object.hasOwn(clientInstructions, rememberedClient)) clientChoice.value = rememberedClient
  const askArchive = $<HTMLInputElement>('agent-ask-archive')
  const historyOpen = new Set<string>()
  const releasing = new Set<string>()
  let agentStatus: AgentStatus | undefined
  let statusVersion = 0
  let setup: AgentConfig | undefined
  let secret: string | undefined
  let revealVersion = 0
  let configBusy = false
  let promptBusy = false
  let activePrompt: AgentPrompt | AgentLoss | undefined
  let settingsTrigger: HTMLElement | undefined
  let activityTrigger: HTMLElement | undefined

  function activityMessage(message: string, error = false): void {
    const host = $('agent-activity-message')
    host.textContent = message
    host.classList.toggle('error', error)
  }
  function settingsMessage(message: string, error = false): void {
    const host = $('agent-settings-message')
    host.textContent = message
    host.classList.toggle('error', error)
  }
  async function command(value: AgentCommand): Promise<void> {
    const version = statusVersion
    const next = await api.agentCommand(value)
    if (version === statusVersion) receive(next)
  }
  function runCommand(value: AgentCommand, done?: string, feedback?: (message: string, error?: boolean) => void): void {
    // Approval must not wait behind activity or a queued local mutation.
    void command(value).then(() => {
      if (done) { opts.status(done); feedback?.(done) }
    }, error => {
      const message = error instanceof Error ? error.message : 'Agent action failed.'
      opts.status(message, true)
      feedback?.(message, true)
      renderConnectionStatus()
    })
  }
  function review(finding: Finding, action: ReviewerFindingAction, inActivity = false): void {
    const sequence = finding.history?.at(-1)?.sequence
    opts.act(async () => {
      try {
        opts.applyReviewState(await api.reviewFinding(finding.id, action, sequence), action)
        const message = action === 'restore' ? 'Finding restored to the active list.' : action === 'reopen' ? 'Finding reopened and returned to Sent.' : 'Finding taken back and returned to Sent.'
        opts.status(message)
        if (inActivity) activityMessage(message)
      } catch (error) {
        if (inActivity) activityMessage(error instanceof Error ? error.message : 'Finding action failed.', true)
        throw error
      }
    })
  }
  // `chip` renders the resolution link in a finding card's link row, marked as the agent's.
  function linkButton(link: string, chip = false): HTMLButtonElement | undefined {
    try {
      const url = new URL(link)
      if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) return
      const control = button(chip ? `Agent: ${linkDisplay({ url: url.href })}` : `Open link · ${url.hostname}`, () => {
        if (window.confirm(`Open this agent-reported link in your default browser?\n\n${url.href}`))
          opts.act(() => api.openAgentLink(url.href))
      })
      control.className = chip ? 'link-chip agent-link-chip' : 'agent-link agent-reported-link'
      control.title = url.href
      return control
    } catch { return }
  }
  function replyContent(host: HTMLElement, reply?: string, link?: string): void {
    if (reply) host.append(node('span', reply))
    const control = link ? linkButton(link) : undefined
    if (control) host.append(control)
  }
  function decorateStatus(el: HTMLElement, finding: Finding): void {
    const stage = findingStage(finding)
    const sent = finding.sentAt ?? finding.exportedAt
    el.dataset.stage = finding.archivedAt ? 'archived' : stage
    const label = finding.archivedAt ? 'Archived' : stage === 'unsent' ? 'Not sent yet' : stageLabels[stage]
    el.append(node('span', label, 'agent-stage'))
    const at = finding.archivedAt || (stage === 'sent' ? sent : undefined)
    if (at) el.append(' ', timeNode(at))
  }
  function rememberHistory(queue: HTMLElement): void {
    for (const item of queue.querySelectorAll<HTMLDetailsElement>('details.agent-history')) {
      const id = item.dataset.findingId!
      if (item.open) historyOpen.add(id)
      else historyOpen.delete(id)
    }
  }
  function decorateCard(card: HTMLElement, finding: Finding, controls: HTMLElement): void {
    const history = finding.history ?? []
    const last = history.at(-1)
    if (last) {
      const by = node('div', undefined, 'agent-card-actor hint')
      by.append(actorNode(last.actor), ` · ${eventLabels[last.action].toLowerCase()} `, timeNode(last.at))
      card.append(by)
    }
    if (finding.resolution) {
      const { agent, reply, link, at } = finding.resolution
      const result = node('div', undefined, 'agent-card-reply')
      const by = node('div', undefined, 'agent-card-actor hint')
      if (last?.action !== 'resolve') {
        by.append(actorTag(agent), ' · resolved ', timeNode(at))
        result.append(by)
      }
      replyContent(result, reply)
      if (result.childElementCount) card.append(result)
    } else if (finding.takenBy && (last?.action !== 'take' || last.actor.kind !== 'agent' || last.actor.agent.id !== finding.takenBy.id)) {
      const by = node('div', undefined, 'agent-card-actor hint')
      by.append('Held by ', actorTag(finding.takenBy))
      card.append(by)
    }
    if (last) {
      const details = node('details', undefined, 'agent-history')
      details.dataset.findingId = finding.id
      details.open = historyOpen.has(finding.id)
      const list = node('ol')
      const render = (): void => {
        if (!details.open || list.childElementCount) return
        for (let index = history.length - 1; index >= 0; index--) {
          const event = history[index]
          const entry = node('li')
          const text = node('div')
          text.append(actorNode(event.actor), node('div', `${eventLabels[event.action]} · ${transition(event)}`))
          if (event.reply || event.link) {
            const reply = node('div', undefined, 'agent-event-reply')
            replyContent(reply, event.reply, event.link)
            text.append(reply)
          }
          entry.append(timeNode(event.at), text)
          list.append(entry)
        }
      }
      details.append(node('summary', `History (${history.length})`), list)
      details.addEventListener('toggle', render)
      render()
      card.append(details)
    }
    const action = undoAction(finding)
    if (action) controls.append(button(actionLabels[action], () => review(finding, action)))
  }
  function renderRail(findings: Finding[], showArchiveNotice: boolean): void {
    const seen = opts.state().agentSeen ?? 0
    let fresh = 0
    let anyAgentHistory = false
    let archived: { finding: Finding; event: FindingEvent; agent: AgentIdentity } | undefined
    for (const finding of findings) {
      for (const event of finding.history ?? []) {
        if (event.actor.kind !== 'agent') continue
        anyAgentHistory = true
        if (event.sequence > seen && isChange(event)) fresh++
      }
      const event = showArchiveNotice && finding.archivedAt ? finding.history?.findLast(entry => entry.action === 'archive') : undefined
      if (event?.actor.kind === 'agent' && (!archived || event.sequence > archived.event.sequence))
        archived = { finding, event, agent: event.actor.agent }
    }
    $('agent-activity-summary').hidden = !anyAgentHistory
    $('agent-activity-count').textContent = fresh
      ? `◆ ${fresh} agent ${fresh === 1 ? 'change' : 'changes'} since you last looked`
      : '◆ No new agent changes'
    const railArchive = $('agent-recent-archive')
    railArchive.hidden = !archived
    railArchive.replaceChildren()
    if (archived) {
      const { finding, event, agent } = archived
      const message = node('span')
      message.append(actorTag(agent), ' archived an item ', timeNode(event.at))
      const restore = button('Restore', () => review(finding, 'restore'))
      const show = button('Show', () => opts.openFinding(finding), 'Show archived finding')
      restore.className = show.className = 'agent-link'
      railArchive.append(message, restore, show)
    }
  }

  function updateOptions(control: HTMLSelectElement, options: [string, string][], preferred: string): void {
    // Do not replace a select's options during unrelated state updates, e.g. while its menu is open.
    if (control.length !== options.length || options.some(([value, label], index) => control.options[index].value !== value || control.options[index].text !== label))
      control.replaceChildren(...options.map(([value, label]) => new Option(label, value)))
    const next = options.find(([value]) => value === preferred)?.[0] ?? options[0]?.[0] ?? ''
    if (control.value !== next) control.value = next
  }
  function scopeChoices(control: HTMLSelectElement, scopes: FindingScope[], preferred: string): void {
    updateOptions(control, scopes.map(scope => [scopeKey(scope), opts.scopeLabel(scope)]), preferred)
  }
  function renderActivity(): void {
    if (!activity.open) return
    const state = opts.state()
    const scopes = opts.scopes()
    scopeChoices(activityScope, scopes, activityScope.value || scopeKey(opts.scope()))
    const scope = scopes.find(scope => scopeKey(scope) === activityScope.value) ?? opts.scope()
    const seen = state.agentSeen ?? 0
    const midnight = new Date().setHours(0, 0, 0, 0)
    const actors = new Map<string, string>()
    const options: { finding: Finding; event: FindingEvent; undo?: ReviewerFindingAction }[] = []
    for (const finding of inScope(state, scope)) {
      const undo = undoAction(finding)
      const kind = undo === 'reopen' ? 'resolve' : undo === 'takeBack' ? 'take' : undo === 'restore' ? 'archive' : undefined
      const actionable = kind ? finding.history?.findLast(event => event.action === kind) : undefined
      for (const event of finding.history ?? []) {
        if (event.actor.kind === 'agent') actors.set(event.actor.agent.id, event.actor.agent.name)
        else actors.set('reviewer', 'You')
        if (activityPeriod.value === 'since' && event.sequence <= seen || activityPeriod.value === 'today' && Date.parse(event.at) < midnight) continue
        if (activityChanges.checked && !isChange(event)) continue
        options.push({ finding, event, undo: event === actionable ? undo : undefined })
      }
    }
    updateOptions(activityActor, [['', 'All actors'], ...actors], activityActor.value)
    const currentActor = activityActor.value
    const visible = (currentActor ? options.filter(({ event }) => (event.actor.kind === 'agent' ? event.actor.agent.id : 'reviewer') === currentActor) : options)
      .sort((a, b) => b.event.sequence - a.event.sequence)
    const list = $('agent-activity-list')
    const focused = document.activeElement?.closest<HTMLElement>('[data-activity-sequence]')
    const focusSequence = focused && list.contains(focused) ? focused.dataset.activitySequence : undefined
    let focusTarget: HTMLElement | undefined
    const rows = document.createDocumentFragment()
    const scrollTop = list.scrollTop
    for (const { finding, event, undo } of visible) {
      const row = node('li')
      row.dataset.activitySequence = String(event.sequence)
      const note = node('span', finding.note || 'No note yet', 'agent-activity-note')
      note.dir = 'auto'
      const state = node('span', transition(event), 'hint')
      const control = undo ? button(actionLabels[undo], () => review(finding, undo, true)) : button('Open finding', () => {
        activityTrigger = undefined
        activity.close()
        opts.openFinding(finding)
      })
      if (focusSequence === row.dataset.activitySequence) focusTarget = control
      row.append(timeNode(event.at, activityPeriod.value === 'all'), actorNode(event.actor), node('strong', eventLabels[event.action]), note, state, control)
      rows.append(row)
    }
    list.replaceChildren(rows)
    list.scrollTop = scrollTop
    if (focusSequence) (focusTarget ?? activityScope).focus({ preventScroll: true })
    $('agent-activity-empty').hidden = visible.length !== 0
    $('agent-activity-empty').textContent = activityPeriod.value === 'since' ? 'No activity since you last looked in this view.' : 'No activity matches this view.'
    $('agent-activity-total').textContent = `${visible.length} ${visible.length === 1 ? 'event' : 'events'} · Marking as seen applies across workspaces`
    markSeen.disabled = seen >= (state.activityCursor ?? 0)
  }
  function openActivity(trigger: HTMLElement, scope: FindingScope, period: 'since' | 'all' = 'since'): void {
    opts.closeMenus()
    activityTrigger = trigger
    activityPeriod.value = period
    scopeChoices(activityScope, opts.scopes(), scopeKey(scope))
    activityActor.value = ''
    activityChanges.checked = false
    activityMessage('')
    activity.showModal()
    renderActivity()
  }

  function shellQuote(value: string): string { return `'${value.replaceAll("'", "'\\''")}'` }
  function cliSnippet(endpoint: string, token: string): string {
    return `LOOKOVER_URL=${shellQuote(endpoint)} \\\nLOOKOVER_SECRET=${shellQuote(token)} \\\nLOOKOVER_SESSION_FILE='/path/you/choose/lookover-session' \\\nbun run lookover list`
  }
  function setupSnippet(client: SetupClient, endpoint: string, token: string): string {
    const headers = { Authorization: `Bearer ${token}` }
    switch (client) {
      // https://code.claude.com/docs/en/mcp#option-1-add-a-remote-http-server
      // https://code.claude.com/docs/en/mcp#user-scope
      case 'claude':
        return `claude mcp add --transport http --scope user lookover ${endpoint} --header "Authorization: Bearer ${token}"`
      // https://developers.openai.com/codex/mcp/#configure-with-configtoml
      case 'codex':
        return `[mcp_servers.lookover]\nurl = ${JSON.stringify(endpoint)}\nhttp_headers = { Authorization = ${JSON.stringify(headers.Authorization)} }`
      // https://cursor.com/guides/coding-agent-mcp#how-to-add-an-mcp-server-in-cursor
      case 'cursor':
        return JSON.stringify({ mcpServers: { lookover: { url: endpoint, headers } } }, null, 2)
      // mcpServers is a client convention, not part of the MCP spec:
      // https://code.claude.com/docs/en/mcp#an-mcpservers-json-block
      case 'other':
        return JSON.stringify({ mcpServers: { lookover: { type: 'http', url: endpoint, headers } } }, null, 2)
    }
  }
  function setupNext(copied = false): void {
    const next = $('agent-setup-next')
    next.textContent = `${copied ? 'Copied. ' : ''}${clientInstructions[clientChoice.value as SetupClient]}`
    next.toggleAttribute('data-copied', copied)
  }
  function renderConfig(): void {
    if (!settings.open) return
    const endpoint = agentStatus?.endpoint
    const approvals = agentStatus?.approvals ?? []
    const previous = configChoice.value
    updateOptions(configChoice, [['', 'New agent'], ...approvals.map(agent => [agent.id, agent.name] as [string, string])], previous)
    if (configChoice.value !== previous) {
      revealVersion++
      secret = undefined
    }
    const disabled = configBusy || !endpoint
    clientChoice.disabled = configBusy
    copySetup.disabled = disabled
    configChoice.disabled = disabled
    $('agent-config-controls').hidden = !endpoint
    $('agent-config-unavailable').hidden = !!endpoint
    $('agent-mcp-config').textContent = endpoint ? setupSnippet(clientChoice.value as SetupClient, endpoint, secret ?? '[hidden]') : ''
    $('agent-cli-config').textContent = endpoint ? cliSnippet(endpoint, secret ?? '[hidden]') : ''
    for (const id of ['agent-copy-cli', 'agent-reveal-config', 'agent-rotate-secret'])
      $<HTMLButtonElement>(id).disabled = disabled
    configReveal.setAttribute('aria-pressed', String(!!secret))
    configReveal.textContent = secret ? 'Hide secret' : 'Reveal secret'
  }
  function hideSecret(): void {
    revealVersion++
    secret = undefined
    renderConfig()
  }
  async function readConfig(kind: 'setup' | 'cli' | 'reveal'): Promise<void> {
    if (configBusy) return
    const version = revealVersion
    const client = clientChoice.value as SetupClient
    const approvalId = configChoice.value || undefined
    const trigger = document.activeElement
    configBusy = true
    settingsMessage('')
    if (kind === 'setup') setupNext()
    renderConfig()
    try {
      const access = kind === 'setup' ? await api.agentConfig()
        : approvalId ? await api.agentConfig(approvalId) : setup ?? await api.agentConfig()
      if (!settings.open || revealVersion !== version) return
      if (kind === 'reveal') secret = access.secret
      else {
        const text = kind === 'setup' ? setupSnippet(client, access.endpoint, access.secret) : cliSnippet(access.endpoint, access.secret)
        await navigator.clipboard.writeText(text)
        if (!settings.open || revealVersion !== version) return
        if (kind === 'setup') {
          if (!approvalId) secret = undefined
          setupNext(true)
        } else settingsMessage('CLI command copied.')
      }
      if (kind === 'setup' || !approvalId) setup = access
    } catch (error) {
      if (settings.open && revealVersion === version)
        settingsMessage(error instanceof Error ? error.message : 'Could not get agent configuration.', true)
    } finally {
      configBusy = false
      renderConfig()
      if (settings.open && document.activeElement === document.body && trigger instanceof HTMLElement)
        trigger.focus({ preventScroll: true })
    }
  }
  function renderApprovedAgents(): void {
    const list = $('agent-list')
    const focus = document.activeElement?.closest<HTMLElement>('#agent-list button')
    let focusTarget: HTMLButtonElement | undefined
    const connected = new Set(agentStatus?.connections.map(agent => agent.id))
    const approvals = agentStatus?.approvals ?? []
    $('agent-list-empty').hidden = approvals.length > 0
    list.replaceChildren(...[...approvals].sort((a, b) => Number(connected.has(b.id)) - Number(connected.has(a.id))).map(agent => {
      const live = connected.has(agent.id)
      const row = node('li', undefined, 'agent-box agent-controls')
      row.dataset.agentId = agent.id
      const identity = node('div')
      identity.append(actorTag(agent), node('p', `${live ? 'Connected' : 'Approved'} · ${permissionLabels[agent.permission]} · ${opts.scopeLabel(agent.scope)}`, 'hint'))
      const controls = node('div', undefined, 'agent-controls')
      const disconnect = live ? button('Disconnect', () => runCommand({ kind: 'disconnect', id: agent.id }, 'Session disconnected. Approval kept.', settingsMessage), `Disconnect ${agent.name}`) : undefined
      if (disconnect) controls.append(disconnect)
      const revoke = button('Revoke', () => {
        if (!window.confirm(`Revoke approval for “${agent.name}”? This ends its session and blocks its current configuration.`)) return
        runCommand({ kind: 'revoke', id: agent.id }, 'Agent approval revoked.', settingsMessage)
      }, `Revoke ${agent.name}`)
      revoke.className = 'agent-danger'
      controls.append(revoke)
      if (focus?.closest('li')?.dataset.agentId === agent.id)
        focusTarget = focus.textContent === 'Disconnect' ? disconnect ?? revoke : revoke
      row.append(identity, controls)
      return row
    }))
    if (focus) (focusTarget ?? copySetup).focus({ preventScroll: true })
  }
  function openSettings(trigger: HTMLElement): void {
    opts.closeMenus()
    settingsTrigger = trigger
    settingsMessage('')
    configChoice.value = ''
    advanced.open = false
    setupNext()
    settings.showModal()
    renderConnectionStatus()
  }
  function renderConnectionStatus(): void {
    const count = agentStatus?.connections.length ?? 0
    const label = `${count} ${count === 1 ? 'agent' : 'agents'}`
    chip.hidden = count === 0
    chip.textContent = `◆ ${label}`
    chip.title = agentStatus?.paused ? 'Agent changes paused' : 'Connected agents'
    if (!count && popover.matches(':popover-open')) {
      const fromAgentControl = document.activeElement === chip || popover.contains(document.activeElement)
      popover.hidePopover()
      if (fromAgentControl) $('app-more').focus({ preventScroll: true })
    }
    if (settings.open) {
      renderApprovedAgents()
      askArchive.checked = agentStatus?.askBeforeArchive ?? false
      askArchive.disabled = !agentStatus
      renderConfig()
    }
    if (!popover.matches(':popover-open')) return
    const pause = $<HTMLButtonElement>('agent-pause')
    pause.disabled = !agentStatus?.paused && !agentStatus?.connections.some(agent => agent.permission === 'manage')
    pause.textContent = agentStatus?.paused ? 'Resume changes' : 'Pause changes'
    const connections = $('agent-connections')
    const focused = document.activeElement?.closest<HTMLElement>('.agent-connection')?.dataset.agentId
    let focusTarget: HTMLElement | undefined
    const sessions = new Map((agentStatus?.connections ?? []).map(agent => [agent.id, { since: agent.connectedAt, changes: 0, reads: 0, last: undefined as FindingEvent | undefined }]))
    for (const finding of opts.state().findings) for (const event of finding.history ?? []) {
      if (event.actor.kind !== 'agent') continue
      const session = sessions.get(event.actor.agent.id)
      if (!session || event.at < session.since) continue
      if (event.action === 'read') session.reads++
      if (isChange(event)) {
        session.changes++
        if (!session.last || event.sequence > session.last.sequence) session.last = event
      }
    }
    connections.replaceChildren(...(agentStatus?.connections ?? []).map(agent => {
      const row = node('section', undefined, 'agent-box agent-connection')
      row.dataset.agentId = agent.id
      const identity = node('div', undefined, 'agent-row')
      identity.append(actorTag(agent), node('span', permissionLabels[agent.permission], 'hint'))
      const name = agent.scope.kind === 'workspace'
        ? opts.state().workspaces.some(item => item.id === agent.scope.id)
        : opts.state().folders.some(item => item.id === agent.scope.id)
      const scope = name ? opts.scopeLabel(agent.scope) : 'Scope no longer exists'
      const info = node('p', `${scope} · Connected `, 'hint')
      info.append(timeNode(agent.connectedAt))
      if (agentStatus?.paused && agent.permission === 'manage') info.append(' · Changes paused')
      const { reads, changes, last } = sessions.get(agent.id)!
      const summary = node('p', `${reads} ${reads === 1 ? 'read' : 'reads'} · ${changes} ${changes === 1 ? 'change' : 'changes'} this session`, 'hint')
      if (last) summary.append(` · Last: ${eventLabels[last.action].toLowerCase()} at `, timeNode(last.at))
      const disconnect = button('Disconnect now', () => runCommand({ kind: 'disconnect', id: agent.id }, 'Session disconnected. Approval kept.'))
      disconnect.className = 'agent-danger'
      if (focused === agent.id) focusTarget = disconnect
      row.append(identity, info, summary, disconnect)
      return row
    }))
    if (focused) (focusTarget ?? $('agent-disconnect-all')).focus({ preventScroll: true })
  }

  function isLoss(prompt: AgentPrompt | AgentLoss): prompt is AgentLoss { return 'reason' in prompt }
  function dialogFor(prompt: AgentPrompt | AgentLoss): HTMLDialogElement {
    return isLoss(prompt) ? lossDialog : prompt.kind === 'connect' ? approval : archive
  }
  function held(loss: AgentLoss): Finding[] {
    return opts.state().findings.filter(finding => finding.takenBy?.id === loss.agent.id)
  }
  function updateReleaseButton(): void {
    const control = $<HTMLButtonElement>('agent-loss-release')
    const count = activePrompt && isLoss(activePrompt) ? held(activePrompt).filter(finding => releasing.has(finding.id)).length : 0
    control.textContent = count ? `Release ${itemCount(count)}` : 'Release selected items'
    control.disabled = promptBusy || count === 0
  }
  function renderLoss(loss: AgentLoss, initial: boolean): void {
    const items = held(loss)
    if (initial) {
      releasing.clear()
      for (const finding of items) releasing.add(finding.id)
    }
    const reason = loss.reason === 'lost' ? ' stopped responding and was disconnected at ' : ' was disconnected at '
    $('agent-loss-title').textContent = loss.reason === 'lost' ? 'An agent dropped out' : 'An agent disconnected'
    $('agent-loss-description').replaceChildren(actorTag(loss.agent), reason, timeNode(loss.at), '.')
    $('agent-loss-held').textContent = `It still holds ${itemCount(items.length)}`
    const list = $('agent-loss-items')
    const existing = list.querySelectorAll<HTMLInputElement>('input')
    if (initial || existing.length !== items.length || items.some((item, index) => existing[index].value !== item.id || existing[index].nextSibling?.textContent !== (item.note || 'No note yet'))) {
      list.replaceChildren(...items.map(finding => {
        const label = node('label', undefined, 'agent-check agent-held-item')
        const check = node('input')
        check.type = 'checkbox'
        check.value = finding.id
        check.checked = releasing.has(finding.id)
        check.addEventListener('change', () => {
          if (check.checked) releasing.add(finding.id)
          else releasing.delete(finding.id)
          updateReleaseButton()
        })
        label.append(check, node('span', finding.note || 'No note yet'), node('span', 'Taken', 'agent-taken-badge'))
        return label
      }))
    }
    updateReleaseButton()
  }
  function refreshPrompt(): void {
    if (!agentStatus || promptBusy) return
    if (activePrompt) {
      const current = activePrompt
      const pending = isLoss(current) ? agentStatus.losses : agentStatus.prompts
      if (!pending.some(item => item.id === current.id)) {
        activePrompt = undefined
        dialogFor(current).close()
      } else {
        if (isLoss(current)) renderLoss(current, false)
        else if (current.kind === 'connect') updateApprovalScope(approvalScope.value)
        return
      }
    }
    // Do not steal focus from a note editor or stack up interruptions.
    if (document.querySelector('dialog[open]:not(#agent-settings), #inline-note:popover-open')) return
    const next = agentStatus.prompts[0] ?? agentStatus.losses[0]
    if (!next) return
    if (isLoss(next) && !held(next).length) {
      promptBusy = true
      void command({ kind: 'acknowledgeLoss', id: next.id, release: [] }).then(() => {
        opts.status(`${next.agent.name} disconnected.`)
        promptBusy = false
        refreshPrompt()
      }, error => {
        promptBusy = false
        opts.status(error instanceof Error ? error.message : 'Could not acknowledge the disconnect.', true)
      })
      return
    }
    hideSecret()
    opts.closeMenus()
    activePrompt = next
    const dialog = dialogFor(next)
    $(`${dialog.id}-error`).textContent = ''
    if (isLoss(next)) renderLoss(next, true)
    else if (next.kind === 'connect') {
      const name = node('strong', next.name)
      name.dir = 'auto'
      const program = next.name === next.program ? '' : ` (${next.program})`
      $('agent-approval-name').replaceChildren(name, `${program} wants access to your findings.`)
      approvalPermission.value = 'manage'
      updateApprovalPermission()
      updateApprovalScope(`workspace:${opts.state().activeWorkspaceId}`)
    } else {
      $('agent-archive-name').replaceChildren(actorTag(next.agent), ' wants to archive this finding:')
      $('agent-archive-note').textContent = next.note || 'No note yet'
    }
    dialog.showModal()
  }
  function updateApprovalScope(preferred: string): void {
    const scopes = opts.scopes().filter((scope): scope is AgentScope => 'id' in scope)
    scopeChoices(approvalScope, scopes, scopes.some(scope => scopeKey(scope) === preferred) ? preferred : `workspace:${opts.state().activeWorkspaceId}`)
  }
  async function decide(value: AgentCommand, message: string): Promise<void> {
    if (promptBusy || !activePrompt) return
    const dialog = dialogFor(activePrompt)
    const controls = dialog.querySelectorAll<HTMLButtonElement>('footer button')
    promptBusy = true
    for (const control of controls) control.disabled = true
    try {
      await command(value)
      opts.status(message)
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not finish the agent request.'
      $(`${dialog.id}-error`).textContent = message
      opts.status(message, true)
    } finally {
      promptBusy = false
      for (const control of controls) control.disabled = false
      refreshPrompt()
    }
  }
  function updateApprovalPermission(): void {
    $('agent-approval-detail').textContent = approvalPermission.value === 'read'
      ? 'Read workspace info and findings, including threads and saved screenshots.'
      : 'Read workspace info and findings, comment, ask questions, and take, release, resolve or archive findings.'
  }
  function approve(): void {
    if (!activePrompt || isLoss(activePrompt) || activePrompt.kind !== 'connect') return
    const scope = opts.scopes().find((scope): scope is AgentScope => 'id' in scope && scopeKey(scope) === approvalScope.value)
    if (scope) void decide({ kind: 'approve', id: activePrompt.id, permission: approvalPermission.value as AgentPermission, scope }, 'Agent connected.')
  }
  function refuse(): void {
    if (activePrompt && !isLoss(activePrompt)) void decide({ kind: 'refuse', id: activePrompt.id }, 'Agent request refused.')
  }
  function acknowledge(release: boolean): void {
    if (!activePrompt || !isLoss(activePrompt)) return
    const items = release ? held(activePrompt).filter(item => releasing.has(item.id)).map(item => item.id) : []
    void decide({ kind: 'acknowledgeLoss', id: activePrompt.id, release: items }, items.length ? `Released ${itemCount(items.length)} to Sent.` : 'Held items left as taken.')
  }
  function receive(next: AgentStatus): void {
    statusVersion++
    if (agentStatus?.endpoint !== next.endpoint) {
      setup = undefined
      hideSecret()
    }
    agentStatus = next
    renderConnectionStatus()
    refreshPrompt()
  }

  $('open-agent-settings').addEventListener('click', () => openSettings($('app-more')))
  $('agent-popover-settings').addEventListener('click', () => openSettings(chip))
  copySetup.addEventListener('click', () => void readConfig('setup'))
  clientChoice.addEventListener('change', () => {
    localStorage.setItem(clientPreference, clientChoice.value)
    setupNext()
    settingsMessage('')
    renderConfig()
  })
  advanced.addEventListener('toggle', () => {
    if (!advanced.open) hideSecret()
  })
  $('agent-copy-cli').addEventListener('click', () => void readConfig('cli'))
  configReveal.addEventListener('click', () => {
    if (secret) hideSecret()
    else void readConfig('reveal')
  })
  configChoice.addEventListener('change', () => {
    hideSecret()
    settingsMessage('')
  })
  $('agent-rotate-secret').addEventListener('click', () => {
    if (!window.confirm('Rotate the connection secrets? All agents will be disconnected, their approvals removed, and their old configurations blocked.')) return
    setup = undefined
    setupNext()
    hideSecret()
    configBusy = true
    renderConfig()
    void command({ kind: 'rotate' }).then(() => {
      settingsMessage('Secret rotated. Copy setup again before reconnecting.')
      opts.status('Agent secret rotated.')
    }, error => settingsMessage(error instanceof Error ? error.message : 'Could not rotate the secret.', true)).finally(() => {
      configBusy = false
      renderConfig()
    })
  })
  askArchive.addEventListener('change', () => runCommand({ kind: 'askBeforeArchive', value: askArchive.checked }, undefined, settingsMessage))
  settings.addEventListener('close', () => {
    setup = undefined
    hideSecret()
    $('agent-mcp-config').textContent = ''
    $('agent-cli-config').textContent = ''
    if (!activity.open && settingsTrigger) (settingsTrigger.hidden ? $('app-more') : settingsTrigger).focus({ preventScroll: true })
  })
  popover.addEventListener('beforetoggle', event => {
    if ((event as ToggleEvent).newState !== 'open') return
    const rect = chip.getBoundingClientRect()
    const width = Math.min(400, innerWidth - 12)
    popover.style.left = `${Math.max(6, Math.min(rect.right + 20 - width, innerWidth - width - 6))}px`
    popover.style.top = `${rect.bottom + 4}px`
    popover.style.maxHeight = `${innerHeight - rect.bottom - 10}px`
  })
  popover.addEventListener('toggle', () => {
    chip.setAttribute('aria-expanded', String(popover.matches(':popover-open')))
    renderConnectionStatus()
  })
  $('agent-pause').addEventListener('click', () => {
    const value = !agentStatus?.paused
    runCommand({ kind: 'pause', value }, value ? 'Agent changes paused. Agents can still read.' : 'Agent changes resumed.')
  })
  $('agent-disconnect-all').addEventListener('click', () => runCommand({ kind: 'disconnectAll' }, 'All agents disconnected.'))
  $('agent-activity-review').addEventListener('click', event => openActivity(event.currentTarget as HTMLElement, opts.scope()))
  $('agent-popover-activity').addEventListener('click', () => openActivity(chip, { kind: 'all' }, 'all'))
  $('agent-settings-activity').addEventListener('click', () => {
    settings.close()
    openActivity(settingsTrigger ?? $('app-more'), { kind: 'all' }, 'all')
  })
  for (const control of [activityScope, activityPeriod, activityActor, activityChanges]) control.addEventListener('change', renderActivity)
  markSeen.addEventListener('click', () => runCommand({ kind: 'markSeen', cursor: opts.state().activityCursor ?? 0 }, 'Agent activity marked as seen.', activityMessage))
  activity.addEventListener('close', () => {
    if (activityTrigger && !activityTrigger.hidden && activityTrigger.offsetWidth) activityTrigger.focus({ preventScroll: true })
  })
  approvalPermission.addEventListener('change', updateApprovalPermission)
  $('agent-allow').addEventListener('click', approve)
  $('agent-refuse').addEventListener('click', refuse)
  $('agent-archive-refuse').addEventListener('click', refuse)
  $('agent-archive-allow').addEventListener('click', () => {
    if (activePrompt && !isLoss(activePrompt) && activePrompt.kind === 'archive')
      void decide({ kind: 'confirmArchive', id: activePrompt.id }, 'Agent archive approved.')
  })
  $('agent-loss-leave').addEventListener('click', () => acknowledge(false))
  $('agent-loss-release').addEventListener('click', () => acknowledge(true))
  for (const dialog of [approval, archive, lossDialog]) dialog.addEventListener('cancel', event => {
    event.preventDefault()
    if (dialog === lossDialog) acknowledge(false)
    else refuse()
  })
  document.addEventListener('close', refreshPrompt, true)
  $('inline-note').addEventListener('toggle', refreshPrompt)

  const agentLinkChip = (finding: Finding) => finding.resolution?.link ? linkButton(finding.resolution.link, true) : undefined
  return { receive, rememberHistory, decorateStatus, decorateCard, renderRail, replyContent, agentLinkChip, refresh: () => {
    renderConnectionStatus()
    renderActivity()
    refreshPrompt()
  } }
}
