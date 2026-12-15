import { findingStage } from '../../shared/agent-findings'
import { folderPath, inScope } from '../../shared/library'
import { roleColours, type AppState, type ElementFinding, type Finding, type FindingScope, type Session } from '../../shared/model'
import { defaultNavigatorFilter, findNode, isFiltering, navigatorTree, nodeChildren, UNFILED_KEY, visibleRows, workspaceKey, type FindingNode, type NavigatorFilter, type NavigatorNode } from '../../shared/navigator'
import { conditionExists } from '../../shared/tags'
import { colourNames } from './library'
import type { TagUI } from './tags'
import { rememberThreadFocus, waitingBadge } from './threads'
import './navigator.css'

// The Navigator: an overlay tree of folders → workspaces → panes → findings with a detail card.
// Card actions come from the shell so the rail and the Navigator run the same code. Expansion,
// selection and filters are view state and reset on restart. It never touches live guests.

export interface NavigatorOptions {
  getState(): AppState
  tags: TagUI
  /** Closes menus and Library surfaces before the Navigator opens. */
  beforeOpen(): void
  findingLabel(finding: Finding): string
  paneSession(paneId: string): Session | undefined
  /** The live guest's URL, when the pane is running. */
  currentUrl(paneId: string): string | undefined
  decorateStatus(host: HTMLElement, finding: Finding): void
  findingLinks(finding: Finding): HTMLElement | undefined
  findingThread(finding: Finding): HTMLElement
  resetThreads(): void
  findingControls(finding: Finding, scope: FindingScope, locate: (finding: ElementFinding) => void): HTMLElement
  decorateCard(card: HTMLElement, finding: Finding, controls: HTMLElement): void
  rememberHistory(host: HTMLElement): void
  showScreenshot(src: string): void
  locate(finding: ElementFinding): void
  goToPane(workspaceId: string, paneId: string): void
  openWorkspace(id: string): void
  showInfo(id: string): void
  showFindings(scope: FindingScope): void
}

export interface Navigator { open(): void; close(): void; isOpen(): boolean; refresh(): void }

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}
function button(label: string, action: () => void, name?: string, className = ''): HTMLButtonElement {
  const node = el('button', className, label)
  node.type = 'button'
  if (name) node.setAttribute('aria-label', name)
  node.addEventListener('click', action)
  return node
}
const countText = (count: number) => `${count} ${count === 1 ? 'finding' : 'findings'}`
const firstLine = (text: string) => text.split('\n', 1)[0].trim()
const findingScope = (finding: Finding): FindingScope =>
  finding.workspaceId ? { kind: 'workspace', id: finding.workspaceId } : { kind: 'unfiled' }

export function createNavigator(options: NavigatorOptions): Navigator {
  const { getState, tags } = options
  const dialog = el('dialog', 'lo-ws-dialog navigator')
  dialog.id = 'navigator'
  dialog.setAttribute('aria-labelledby', 'navigator-title')
  const title = el('h2', '', 'Navigator')
  title.id = 'navigator-title'
  const archive = el('select')
  archive.setAttribute('aria-label', 'Archive filter')
  archive.append(new Option('Active', 'active'), new Option('Archived', 'archived'), new Option('Active and archived', 'all'))
  const stage = el('select')
  stage.setAttribute('aria-label', 'Status filter')
  stage.append(new Option('All statuses', 'all'), new Option('Unsent', 'unsent'), new Option('Sent', 'sent'), new Option('Taken', 'taken'), new Option('Resolved', 'resolved'))
  const tagButton = button('Filter by tag', () => tags.openFilter(tagButton, 'Filter Navigator by tag', () => filter.tags, setTags))
  tagButton.setAttribute('aria-haspopup', 'dialog')
  const chips = el('span', 'navigator-tag-chips')
  const filters = el('div', 'navigator-filters')
  filters.setAttribute('role', 'group')
  filters.setAttribute('aria-label', 'Navigator filters')
  filters.append(archive, stage, tagButton, chips)
  const header = el('header', 'lo-ws-header')
  header.append(title, filters, button('×', close, 'Close Navigator', 'lo-ws-icon'))
  const tree = el('ul', 'navigator-tree')
  tree.id = 'navigator-tree'
  tree.setAttribute('role', 'tree')
  tree.setAttribute('aria-label', 'Workspaces, panes and findings')
  const detail = el('section', 'navigator-detail')
  detail.id = 'navigator-detail'
  detail.setAttribute('aria-label', 'Selected item')
  const body = el('div', 'navigator-body')
  body.append(tree, detail)
  dialog.append(header, body)
  document.body.append(dialog)

  const filter: NavigatorFilter = defaultNavigatorFilter()
  const expanded = new Set<string>()
  let started = false
  let roots: NavigatorNode[] = []
  let selectedKey = ''
  let focusKey = ''

  function setTags(next: NavigatorFilter['tags']): void {
    filter.tags = next
    render()
  }
  archive.addEventListener('change', () => { filter.archive = archive.value as NavigatorFilter['archive']; render() })
  stage.addEventListener('change', () => { filter.stage = stage.value as NavigatorFilter['stage']; render() })

  function open(): void {
    if (dialog.open) return
    options.beforeOpen()
    const state = getState()
    if (!started) {
      started = true
      const workspace = state.workspaces.find(item => item.id === state.activeWorkspaceId)
      let folder = workspace?.folderId ?? null
      while (folder) {
        expanded.add(`folder:${folder}`)
        folder = state.folders.find(item => item.id === folder)?.parentId ?? null
      }
      expanded.add(workspaceKey(state.activeWorkspaceId))
      selectedKey = focusKey = workspaceKey(state.activeWorkspaceId)
    }
    render()
    dialog.showModal()
    focusRow(focusKey)
  }
  function close(): void {
    if (dialog.open) dialog.close()
  }
  // Light dismiss on the backdrop strip around the overlay, matching the Library dialogs.
  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return
    const box = dialog.getBoundingClientRect()
    if (event.clientX < box.left || event.clientX >= box.right || event.clientY < box.top || event.clientY >= box.bottom) close()
  })

  function render(): void {
    const begin = performance.now()
    const state = getState()
    filter.tags = filter.tags.filter(condition => conditionExists(state.tagRegistry, condition))
    archive.value = filter.archive
    stage.value = filter.stage
    tagButton.textContent = filter.tags.length ? `Filter by tag (${filter.tags.length})` : 'Filter by tag'
    chips.replaceChildren(...tags.conditionChips(filter.tags, setTags))
    roots = navigatorTree(state, filter)
    if (!findNode(roots, selectedKey) && !isFiltering(filter) && !existsInState(selectedKey)) selectedKey = workspaceKey(state.activeWorkspaceId)
    renderTree()
    renderDetail()
    dialog.dataset.renderMs = (performance.now() - begin).toFixed(1)
  }

  function existsInState(key: string): boolean {
    const state = getState()
    const [kind, id] = key.split(':')
    if (kind === 'finding') return state.findings.some(item => item.id === id)
    if (kind === 'pane') return state.workspaces.some(item => item.panes.some(pane => pane.id === id))
    if (kind === 'folder') return state.folders.some(item => item.id === id)
    if (kind === 'workspace' || kind === 'notes' || kind === 'removed') return state.workspaces.some(item => item.id === id)
    return key === UNFILED_KEY
  }

  function nodeLabel(node: NavigatorNode): string {
    switch (node.kind) {
      case 'folder': return node.folder.name
      case 'workspace': return node.workspace.name
      case 'pane': return node.pane.label
      case 'workspaceNotes': return 'Workspace notes'
      case 'removedPanes': return 'Removed panes'
      case 'unfiled': return 'Unfiled notes'
      case 'finding': return firstLine(node.finding.note) || 'No note yet'
    }
  }
  function findingMeta(node: FindingNode): string {
    const { finding } = node
    const kind = finding.kind === 'general' ? 'note' : finding.tag
    return node.pane ? kind : `${options.findingLabel(finding)} · ${kind}`
  }
  function dot(colour: string | undefined): HTMLElement {
    const node = el('span', 'role-dot')
    node.setAttribute('aria-hidden', 'true')
    node.style.setProperty('--role-colour', colour ?? '#8493a8')
    return node
  }

  function renderTree(): void {
    const hadFocus = tree.contains(document.activeElement)
    const scroll = tree.scrollTop
    const rows = visibleRows(roots, expanded)
    if (!rows.some(row => row.node.key === focusKey)) focusKey = rows.some(row => row.node.key === selectedKey) ? selectedKey : rows[0]?.node.key ?? ''
    const groups = new Map<string, HTMLElement>()
    const items: HTMLElement[] = []
    for (const { node, level, parent, position, size } of rows) {
      const item = el('li', 'navigator-item')
      item.setAttribute('role', 'treeitem')
      item.dataset.key = node.key
      item.setAttribute('aria-level', String(level))
      item.setAttribute('aria-setsize', String(size))
      item.setAttribute('aria-posinset', String(position))
      item.setAttribute('aria-selected', String(node.key === selectedKey))
      item.tabIndex = node.key === focusKey ? 0 : -1
      const label = nodeLabel(node)
      item.setAttribute('aria-label', label)
      const row = el('div', 'navigator-row')
      row.style.setProperty('--level', String(level - 1))
      const hasChildren = nodeChildren(node).length > 0
      const toggle = el('span', 'navigator-toggle', hasChildren ? (expanded.has(node.key) ? '▾' : '▸') : '')
      toggle.setAttribute('aria-hidden', 'true')
      if (hasChildren) item.setAttribute('aria-expanded', String(expanded.has(node.key)))
      row.append(toggle)
      if (node.kind === 'pane') row.append(dot(node.workspace.sessions.find(item => item.id === node.pane.session)?.colour))
      if (node.kind === 'finding') row.append(dot(node.finding.paneId ? options.paneSession(node.finding.paneId)?.colour : undefined))
      row.append(el('span', `navigator-label navigator-${node.kind}`, label))
      if (node.kind === 'workspace' && node.workspace.id === getState().activeWorkspaceId) row.append(el('span', 'navigator-meta', 'Current'))
      if (node.kind === 'finding') {
        row.append(el('span', 'navigator-meta', findingMeta(node)))
        if (node.finding.archivedAt) row.append(el('span', 'navigator-meta', 'Archived'))
      }
      const tagIds = node.kind === 'workspace' ? node.workspace.tags : node.kind === 'pane' ? node.pane.tags : node.kind === 'finding' ? node.finding.tags : undefined
      if (tagIds?.length) row.append(tags.chips(tagIds, 2))
      if (node.kind !== 'finding') {
        const count = el('span', 'count', String(node.count))
        count.title = countText(node.count)
        row.append(count)
        item.setAttribute('aria-description', countText(node.count))
      }
      item.append(row)
      if (hasChildren && expanded.has(node.key)) {
        const group = el('ul')
        group.setAttribute('role', 'group')
        item.append(group)
        groups.set(node.key, group)
      }
      if (parent) groups.get(parent)!.append(item)
      else items.push(item)
    }
    tree.replaceChildren(...items)
    if (!items.length) tree.append(el('li', 'lo-ws-muted navigator-empty', 'No findings match these filters.'))
    tree.scrollTop = scroll
    if (hadFocus) focusRow(focusKey)
  }

  function rowFor(key: string): HTMLElement | undefined {
    return [...tree.querySelectorAll<HTMLElement>('[role=treeitem]')].find(item => item.dataset.key === key)
  }
  function focusRow(key: string): void {
    const item = rowFor(key)
    if (!item) return
    for (const other of tree.querySelectorAll<HTMLElement>('[role=treeitem][tabindex="0"]')) other.tabIndex = -1
    item.tabIndex = 0
    focusKey = key
    item.focus({ preventScroll: true })
    item.querySelector('.navigator-row')?.scrollIntoView({ block: 'nearest' })
  }
  function select(key: string, focusTree = true): void {
    selectedKey = key
    const found = findNode(roots, key)
    for (const ancestor of found?.ancestors ?? []) expanded.add(ancestor)
    focusKey = key
    renderTree()
    renderDetail()
    if (focusTree) focusRow(key)
  }
  function toggle(key: string, open = !expanded.has(key)): void {
    if (open) expanded.add(key)
    else expanded.delete(key)
    focusKey = key
    renderTree()
    focusRow(key)
  }

  tree.addEventListener('click', event => {
    const item = (event.target as HTMLElement).closest<HTMLElement>('[role=treeitem]')
    if (!item) return
    const key = item.dataset.key!
    if ((event.target as HTMLElement).closest('.navigator-toggle') && item.hasAttribute('aria-expanded')) toggle(key)
    else select(key)
  })
  tree.addEventListener('dblclick', event => {
    const item = (event.target as HTMLElement).closest<HTMLElement>('[role=treeitem]')
    if (item?.hasAttribute('aria-expanded') && !(event.target as HTMLElement).closest('.navigator-toggle')) toggle(item.dataset.key!)
  })
  tree.addEventListener('keydown', event => {
    if (event.altKey || event.ctrlKey || event.metaKey) return
    const rows = [...tree.querySelectorAll<HTMLElement>('[role=treeitem]')]
    const index = rows.findIndex(item => item.dataset.key === focusKey)
    const current = rows[index]
    if (!current) return
    const key = current.dataset.key!
    const move = (target: HTMLElement | undefined) => { if (target) focusRow(target.dataset.key!) }
    switch (event.key) {
      case 'ArrowDown': move(rows[index + 1]); break
      case 'ArrowUp': move(rows[index - 1]); break
      case 'Home': move(rows[0]); break
      case 'End': move(rows.at(-1)); break
      case 'ArrowRight':
        if (current.getAttribute('aria-expanded') === 'false') toggle(key, true)
        else if (current.getAttribute('aria-expanded') === 'true') move(rows[index + 1])
        break
      case 'ArrowLeft':
        if (current.getAttribute('aria-expanded') === 'true') toggle(key, false)
        else move(current.parentElement?.closest<HTMLElement>('[role=treeitem]') ?? undefined)
        break
      case 'Enter':
      case ' ':
        select(key)
        break
      default: return
    }
    event.preventDefault()
    event.stopPropagation()
  })

  function fact(list: HTMLElement, term: string, value: string | Node | undefined, className = ''): void {
    if (value === undefined || value === '') return
    const dd = el('dd', className)
    dd.append(value)
    list.append(el('dt', '', term), dd)
  }
  function heading(text: string, kind: string, colour?: string): HTMLElement {
    const head = el('div', 'navigator-detail-heading')
    if (colour) head.append(dot(colour))
    const name = el('h3', '', text)
    head.append(name, el('span', 'lo-ws-caption', kind))
    return head
  }
  function actionsRow(...items: HTMLElement[]): HTMLElement {
    const row = el('div', 'navigator-actions')
    row.append(...items)
    return row
  }
  function tagsButton(target: { kind: 'pane' | 'workspace'; id: string }, name: string): HTMLButtonElement {
    const control = button('Tags…', () => tags.openPicker(target, control, name), `Tags for ${name}`)
    control.setAttribute('aria-haspopup', 'dialog')
    return control
  }
  function findingList(nodes: readonly FindingNode[], caption: string): HTMLElement {
    const section = el('section', 'navigator-findings')
    section.setAttribute('aria-label', caption)
    section.append(el('p', 'lo-ws-caption', `${caption} (${nodes.length})`))
    if (!nodes.length) section.append(el('p', 'lo-ws-muted', isFiltering(filter) ? 'No findings match these filters.' : 'No findings yet.'))
    const list = el('ul')
    for (const node of nodes) {
      const label = nodeLabel(node)
      const item = el('li')
      const open = button('', () => select(node.key, false), `${label} · ${findingMeta(node)}`)
      open.append(dot(node.finding.paneId ? options.paneSession(node.finding.paneId)?.colour : undefined), el('span', 'navigator-label', label), el('span', 'navigator-meta', findingMeta(node)))
      item.append(open)
      list.append(item)
    }
    section.append(list)
    return section
  }
  function scopeCounts(scope: FindingScope): string {
    const findings = inScope(getState(), scope)
    const active = findings.filter(finding => !finding.archivedAt)
    return `${active.length} active · ${active.filter(finding => findingStage(finding) === 'unsent').length} unsent · ${findings.length - active.length} archived`
  }

  function findingDetail(node: FindingNode): HTMLElement[] {
    const { finding } = node
    const state = getState()
    const label = options.findingLabel(finding)
    const card = el('article', 'navigator-card')
    card.dataset.findingId = finding.id
    const head = heading(label, finding.kind === 'general' ? 'General note' : `Element · ${finding.tag}`, finding.paneId ? options.paneSession(finding.paneId)?.colour : undefined)
    const status = el('span', 'finding-status')
    options.decorateStatus(status, finding)
    head.append(status)
    const note = el('p', 'navigator-note', finding.note || 'No note yet')
    note.classList.toggle('lo-ws-muted', !finding.note)
    card.append(head, note)
    const waiting = waitingBadge(finding)
    if (waiting) card.append(waiting)
    const facts = el('dl', 'navigator-facts')
    const workspace = node.workspace
    fact(facts, 'Workspace', workspace ? `${workspace.folderId ? `${folderPath(state.folders, workspace.folderId)} / ` : ''}${workspace.name}` : 'Unfiled notes')
    fact(facts, 'Pane', finding.paneId ? `${label}${node.pane ? '' : ' (removed)'}` : 'None (workspace note)')
    if (node.pane) fact(facts, 'Session', options.paneSession(node.pane.id)?.name)
    if (finding.kind === 'element') {
      const sensitive = finding.screenshot.startsWith('skipped:')
      fact(facts, 'Page', finding.title)
      fact(facts, 'URL', finding.url, 'navigator-code')
      fact(facts, 'Selector', finding.selector, 'navigator-code')
      if (!sensitive) {
        fact(facts, 'Text', finding.text)
        const attrs = Object.entries(finding.attrs ?? {})
        fact(facts, 'Attributes', attrs.map(([name, value]) => `${name}="${value}"`).join('\n'), 'navigator-code')
      }
      fact(facts, 'Captured', new Date(finding.timestamp).toLocaleString())
      card.append(facts)
      if (sensitive) card.append(el('p', 'hint', 'Sensitive path: page text, attributes and the screenshot were not collected.'))
      else {
        const src = `review-capture://capture/${finding.screenshot}`
        const shot = button('', () => options.showScreenshot(src), `View full screenshot for ${label} ${finding.tag}`, 'navigator-shot')
        const image = el('img')
        image.src = src
        image.alt = 'Captured pane with selected element outlined'
        image.addEventListener('error', () => { image.alt = 'Screenshot unavailable' })
        shot.append(image)
        card.append(shot)
      }
    } else {
      fact(facts, 'Written', new Date(finding.timestamp).toLocaleString())
      card.append(facts)
    }
    card.append(tags.chips(finding.tags))
    const links = options.findingLinks(finding)
    if (links) card.append(links)
    card.append(options.findingThread(finding))
    const controls = options.findingControls(finding, findingScope(finding), target => { close(); options.locate(target) })
    if (finding.workspaceId && node.pane) {
      const workspaceId = finding.workspaceId
      const paneId = node.pane.id
      controls.prepend(button('Go to pane', () => { close(); options.goToPane(workspaceId, paneId) }, `Go to pane ${node.pane.label}`))
    }
    options.decorateCard(card, finding, controls)
    card.append(controls)
    return [card]
  }

  function renderDetail(): void {
    const focused = detail.contains(document.activeElement) ? document.activeElement?.textContent : undefined
    const restoreThreadFocus = rememberThreadFocus(detail)
    options.resetThreads()
    options.rememberHistory(detail)
    detail.replaceChildren()
    const found = findNode(roots, selectedKey)
    if (!found) {
      detail.append(el('p', 'lo-ws-muted navigator-hidden', 'The selected item is hidden by the current filters.'))
      return
    }
    const state = getState()
    const { node } = found
    const parts: HTMLElement[] = []
    switch (node.kind) {
      case 'finding':
        parts.push(...findingDetail(node))
        break
      case 'pane': {
        const { pane, workspace } = node
        const session = workspace.sessions.find(item => item.id === pane.session)
        parts.push(heading(pane.label, 'Pane', session?.colour))
        const facts = el('dl', 'navigator-facts')
        fact(facts, 'Workspace', workspace.name)
        if (session) fact(facts, 'Session', `${session.name} · ${colourNames[roleColours.indexOf(session.colour)]}`)
        fact(facts, 'Context', pane.context)
        fact(facts, 'Start URL', pane.startUrl, 'navigator-code')
        if (workspace.id === state.activeWorkspaceId || state.liveWorkspaceIds.includes(workspace.id)) fact(facts, 'Current URL', options.currentUrl(pane.id), 'navigator-code')
        parts.push(facts, tags.chips(pane.tags))
        parts.push(actionsRow(button('Go to pane', () => { close(); options.goToPane(workspace.id, pane.id) }), tagsButton({ kind: 'pane', id: pane.id }, pane.label)))
        parts.push(findingList(node.children, 'Findings'))
        break
      }
      case 'workspace': {
        const { workspace } = node
        const current = workspace.id === state.activeWorkspaceId
        parts.push(heading(workspace.name, current ? 'Workspace · Current' : 'Workspace'))
        const facts = el('dl', 'navigator-facts')
        fact(facts, 'Folder', workspace.folderId ? folderPath(state.folders, workspace.folderId) : 'Library (top level)')
        fact(facts, 'Panes', String(workspace.panes.length))
        fact(facts, 'Findings', scopeCounts({ kind: 'workspace', id: workspace.id }))
        if (isFiltering(filter)) fact(facts, 'Matching', countText(node.count))
        const info = el('p', 'lo-ws-box navigator-info', workspace.info || 'No info yet.')
        info.classList.toggle('lo-ws-muted', !workspace.info)
        parts.push(facts, tags.chips(workspace.tags), info)
        const actions = actionsRow()
        if (!current) actions.append(button('Open workspace', () => { close(); options.openWorkspace(workspace.id) }))
        actions.append(button('View findings', () => { close(); options.showFindings({ kind: 'workspace', id: workspace.id }) }),
          button('Info…', () => options.showInfo(workspace.id)), tagsButton({ kind: 'workspace', id: workspace.id }, workspace.name))
        parts.push(actions)
        break
      }
      case 'folder': {
        const { folder } = node
        parts.push(heading(folder.name, 'Folder'))
        const facts = el('dl', 'navigator-facts')
        fact(facts, 'Path', folderPath(state.folders, folder.id))
        fact(facts, 'Findings', scopeCounts({ kind: 'folder', id: folder.id }))
        if (isFiltering(filter)) fact(facts, 'Matching', countText(node.count))
        parts.push(facts, actionsRow(button('View folder findings', () => { close(); options.showFindings({ kind: 'folder', id: folder.id }) })))
        break
      }
      case 'workspaceNotes':
      case 'removedPanes':
      case 'unfiled': {
        const name = nodeLabel(node)
        parts.push(heading(name, node.kind === 'unfiled' ? 'No workspace' : node.workspace.name))
        parts.push(el('p', 'lo-ws-muted', node.kind === 'workspaceNotes' ? 'General notes written for the workspace, not a pane.'
          : node.kind === 'removedPanes' ? 'Findings whose pane was removed. Their saved pane label is shown.'
            : 'Notes kept when their workspace was deleted.'))
        if (node.kind === 'unfiled') parts.push(actionsRow(button('View in findings rail', () => { close(); options.showFindings({ kind: 'unfiled' }) })))
        parts.push(findingList(node.children, 'Findings'))
        break
      }
    }
    detail.append(...parts)
    if (restoreThreadFocus) restoreThreadFocus(detail)
    else if (focused) [...detail.querySelectorAll<HTMLElement>('button, summary')].find(item => item.textContent === focused)?.focus({ preventScroll: true })
  }

  return {
    open,
    close,
    isOpen: () => dialog.open,
    refresh: () => { if (dialog.open) render() }
  }
}
