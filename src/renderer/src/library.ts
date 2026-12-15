import { findingStage } from '../../shared/agent-findings'
import { LIVE_PANE_LIMIT, folderPath, folderWorkspaces, inScope, sessionDataShared } from '../../shared/library'
import { pageUrl, safeResumeUrl } from '../../shared/logic'
import { roleColours, WORKSPACE_INFO_LIMIT, type AppState, type Finding, type FindingScope, type RoleColour, type SavedLink, type Session, type TagCondition, type Workspace, type WorkspaceCommand, type WorkspaceFileScope, type WorkspaceFolder } from '../../shared/model'
import { conditionExists, matchesTags, tagNames } from '../../shared/tags'
import type { TagUI } from './tags'
import './library.css'

type LibraryOptions = {
  getState: () => AppState
  change: (command: WorkspaceCommand) => Promise<AppState>
  status: (message: string, error?: boolean) => void
  beforeOpen: () => void
  showFindings: (scope: FindingScope) => void
  currentUrl: () => string | undefined
  openLink: (link: SavedLink, paneId?: string) => void
  openInfoLink: (url: string) => void
  openNavigator: () => void
  tags: TagUI
}

interface Surface {
  dialog: HTMLDialogElement
  body: HTMLElement
  footer: HTMLElement
  error: HTMLElement
  refresh?: () => void
}
interface Counts { active: number; unsent: number }
interface Result { key: string; name: string; path: string; detail: string; workspace?: Workspace; pick: () => void }

const sleepWarning = 'Pane setup, URLs, logins, links and notes stay. Unsaved form input and scroll position are lost when the panes close.'
const duplicateWarning = 'Copies pane setup, layout, saved links, workspace info and tags, but no findings. Copied panes share the original browser sessions. The copy starts asleep.'
const infoWarning = "Don't put passwords here. Info is included when you copy or export findings and is visible to approved agents for this workspace."
export const colourNames = ['Blue', 'Orange', 'Purple', 'Green', 'Pink', 'Yellow']
const countText = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`
const pluralPanes = (workspace: Workspace): string => countText(workspace.panes.length, 'pane')
const byName = (a: { name: string }, b: { name: string }): number => a.name.localeCompare(b.name)

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text !== undefined) node.textContent = text
  return node
}
function button(text: string, action?: () => void, cls = ''): HTMLButtonElement {
  const node = el('button', cls, text)
  node.type = 'button'
  if (action) node.addEventListener('click', action)
  return node
}
function namedButton(text: string, name: string, action: () => void): HTMLButtonElement {
  const node = button(text, action, 'lo-ws-icon')
  node.setAttribute('aria-label', name)
  node.title = name
  return node
}
function appendInfoHint(parent: HTMLElement, info?: string): void {
  if (!info) return
  const hint = el('span', 'lo-ws-info-hint', 'ⓘ')
  hint.setAttribute('aria-hidden', 'true')
  hint.title = 'Has workspace info'
  parent.append(' ', hint)
}
function field(label: string, control: HTMLElement): HTMLLabelElement {
  const node = el('label', 'lo-ws-field')
  node.append(el('span', '', label), control)
  return node
}
function nameInput(value = ''): HTMLInputElement {
  const input = el('input')
  input.value = value
  input.required = true
  return input
}
function searchInput(id: string, label: string, placeholder: string): HTMLInputElement {
  const input = el('input', 'lo-ws-search')
  input.type = 'search'
  input.id = id
  input.setAttribute('aria-label', label)
  input.placeholder = placeholder
  return input
}
function matching(query: string): (...texts: string[]) => boolean {
  const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
  return (...texts) => {
    const text = texts.join(' ').toLocaleLowerCase()
    return terms.every(term => text.includes(term))
  }
}
function counts(findings: readonly Finding[]): Counts {
  let active = 0, unsent = 0
  for (const finding of findings) {
    if (finding.archivedAt) continue
    active++
    if (findingStage(finding) === 'unsent') unsent++
  }
  return { active, unsent }
}
function liveWorkspaces(state: AppState): Workspace[] {
  return state.workspaces.filter(workspace => state.liveWorkspaceIds.includes(workspace.id))
}
function paneCount(workspaces: readonly Workspace[]): number {
  return workspaces.reduce((total, workspace) => total + workspace.panes.length, 0)
}
function folderSelect(folders: WorkspaceFolder[], current: string | null): HTMLSelectElement {
  const select = el('select')
  select.add(new Option('Library (top level)', ''))
  const paths = folders.map(folder => ({ id: folder.id, name: folderPath(folders, folder.id) })).sort(byName)
  for (const { id, name } of paths) select.add(new Option(name, id))
  select.value = current ?? ''
  return select
}

export function createLibrary(options: LibraryOptions): {
  openSwitcher(): void
  openLibrary(): void
  render(): void
  refresh(): void
  isOpen(): boolean
  showBudget(): void
  openWorkspace(id: string, afterOpen?: () => void): void
  showInfo(id: string): void
} {
  const { getState, change, beforeOpen, showFindings, currentUrl, openLink, openInfoLink, openNavigator, tags } = options
  const surfaces: Surface[] = []
  const collapsed = new Set<string>()
  let busy = false
  // View state: the Library tag filter lasts until restart, like the rail filters.
  let tagFilter: TagCondition[] = []
  let dragId: string | undefined
  const top = (): Surface | undefined => surfaces[surfaces.length - 1]

  function refresh(): void {
    if (!busy) top()?.refresh?.()
  }
  function dismiss(surface: Surface, update = true): void {
    const index = surfaces.indexOf(surface)
    if (index < 0) return
    surfaces.splice(index, 1)
    if (surface.dialog.open) surface.dialog.close()
    surface.dialog.remove()
    if (update) refresh()
  }
  function dismissAll(): void {
    while (surfaces.length) dismiss(surfaces[surfaces.length - 1], false)
  }
  function makeSurface(id: string, title: string, variant = ''): Surface {
    const dialog = el('dialog', `lo-ws-dialog ${variant}`)
    dialog.id = id
    dialog.setAttribute('aria-labelledby', `${id}-title`)
    const heading = el('h2', '', title)
    heading.id = `${id}-title`
    const body = el('div', 'lo-ws-body')
    const footer = el('footer', 'lo-ws-footer')
    const error = el('p', 'lo-ws-error')
    error.hidden = true
    error.setAttribute('role', 'alert')
    const surface: Surface = { dialog, body, footer, error }
    const header = el('header', 'lo-ws-header')
    header.append(heading, namedButton('×', `Close ${title}`, () => { if (!busy) dismiss(surface) }))
    dialog.append(header, body, error, footer)
    dialog.addEventListener('cancel', event => { if (busy) event.preventDefault() })
    dialog.addEventListener('close', () => dismiss(surface))
    let backdropDown = false
    const onBackdrop = (event: MouseEvent): boolean => {
      if (event.target !== dialog) return false
      const box = dialog.getBoundingClientRect()
      return event.clientX < box.left || event.clientX >= box.right || event.clientY < box.top || event.clientY >= box.bottom
    }
    dialog.addEventListener('pointerdown', event => { backdropDown = onBackdrop(event) })
    dialog.addEventListener('click', event => {
      if (!busy && backdropDown && onBackdrop(event)) dismiss(surface)
      backdropDown = false
    })
    return surface
  }
  function show(surface: Surface, focus?: HTMLElement): void {
    if (focus) focus.setAttribute('autofocus', '')
    document.body.append(surface.dialog)
    surfaces.push(surface)
    surface.dialog.showModal()
  }
  function cancel(surface: Surface): HTMLButtonElement {
    return button('Cancel', () => { if (!busy) dismiss(surface) })
  }
  function showError(surface: Surface, message: string): void {
    surface.error.textContent = message
    surface.error.hidden = false
  }
  async function submitAction(surface: Surface, action: () => Promise<void>, done: () => void): Promise<void> {
    if (busy) return
    busy = true
    surface.error.hidden = true
    surface.dialog.setAttribute('aria-busy', 'true')
    try {
      await action()
    } catch (error) {
      showError(surface, error instanceof Error ? error.message : 'The workspace change failed.')
      return
    } finally {
      busy = false
      surface.dialog.removeAttribute('aria-busy')
    }
    done()
    refresh()
  }
  function submit(surface: Surface, command: WorkspaceCommand, done: () => void): Promise<void> {
    return submitAction(surface, async () => { await change(command) }, done)
  }
  function accept(surface: Surface, form: HTMLFormElement, label: string, action: () => void, cls = 'primary'): void {
    form.id = `${surface.dialog.id}-form`
    const confirm = button(label, undefined, cls)
    confirm.type = 'submit'
    confirm.setAttribute('form', form.id)
    form.addEventListener('submit', event => { event.preventDefault(); if (!busy) action() })
    surface.footer.append(cancel(surface), confirm)
  }
  function useScope(scope: FindingScope): void {
    if (busy) return
    dismissAll()
    showFindings(scope)
  }

  // Without a surface (opened from the Navigator), failures go to the status line.
  function openWorkspace(surface: Surface | undefined, workspace: Workspace, afterOpen?: () => void): void {
    if (busy) return
    const state = getState()
    const finish = (): void => {
      dismissAll()
      afterOpen?.()
    }
    if (state.activeWorkspaceId === workspace.id) { finish(); return }
    const live = liveWorkspaces(state)
    if (!state.liveWorkspaceIds.includes(workspace.id) && paneCount(live) + workspace.panes.length > LIVE_PANE_LIMIT) {
      if (!surface) beforeOpen()
      budget(workspace, finish)
      return
    }
    if (surface) void submit(surface, { kind: 'open', id: workspace.id }, finish)
    else change({ kind: 'open', id: workspace.id }).then(finish, error => options.status(error instanceof Error ? error.message : 'The workspace change failed.', true))
  }

  function openBookmark(surface: Surface, workspace: Workspace, link: SavedLink): void {
    if (!link.session && !workspace.panes.length) { showError(surface, 'Open the workspace and add a pane before opening this link.'); return }
    openWorkspace(surface, workspace, () => {
      const current = getState().workspaces.find(item => item.id === workspace.id)?.links.find(item => item.id === link.id)
      if (current) openLink(current)
    })
  }

  function budget(target?: Workspace, afterOpen?: () => void): void {
    const state = getState()
    const live = liveWorkspaces(state)
    const needed = target?.panes.length ?? 1
    const surface = makeSurface('workspace-budget', target ? `Can't open ${target.name} yet` : 'Running pane limit')
    const form = el('form', 'lo-ws-form')
    const explanation = target ? `${target.name} needs ${countText(needed, 'pane')}.` : 'Make room for one more pane.'
    form.append(el('p', 'lo-ws-warning', `${paneCount(live)} of ${LIVE_PANE_LIMIT} panes are running. ${explanation}`))
    const choices = el('fieldset', 'lo-ws-choices')
    choices.append(el('legend', '', 'Put workspaces to sleep to make room'))
    const eligible = live.filter(workspace => workspace.panes.length > 0 && (target ? workspace.id !== target.id : workspace.id !== state.activeWorkspaceId))
    const picks = eligible.map(workspace => {
      const input = el('input')
      input.type = target ? 'checkbox' : 'radio'
      input.name = 'sleepWorkspace'
      input.value = workspace.id
      const row = el('label', 'lo-ws-choice')
      row.append(input, el('span', '', workspace.name), el('small', '', `${pluralPanes(workspace)}${workspace.id === state.activeWorkspaceId ? ' · Current' : ''}`))
      choices.append(row)
      return { input, workspace }
    })
    form.append(choices, el('p', 'lo-ws-muted', sleepWarning))
    if (!eligible.length) form.append(el('p', 'lo-ws-box', target ? 'There are no running panes to free.' : 'No other workspaces are running. Remove a pane from the current workspace to make room.'))
    surface.body.append(form)
    const stillNeeded = el('span', 'lo-ws-muted')
    surface.footer.append(stillNeeded)
    const selected = () => picks.filter(item => item.input.checked).map(item => item.workspace)
    accept(surface, form, 'Put to sleep', () => {
      const sleepIds = selected().map(workspace => workspace.id)
      if (!sleepIds.length || confirm.disabled) return
      if (target) void submit(surface, { kind: 'open', id: target.id, sleepIds }, afterOpen ?? dismissAll)
      else void submit(surface, { kind: 'sleep', id: sleepIds[0] }, () => dismiss(surface))
    })
    const confirm = surface.footer.lastElementChild as HTMLButtonElement
    const update = (): void => {
      const sleeping = selected()
      const missing = Math.max(0, paneCount(live) + needed - paneCount(sleeping) - LIVE_PANE_LIMIT)
      stillNeeded.textContent = missing ? `Free ${countText(missing, 'more pane')}` : ''
      confirm.disabled = !sleeping.length || missing > 0
      if (target) confirm.textContent = sleeping.length ? `Sleep ${countText(sleeping.length, 'workspace')} and open` : 'Sleep and open'
    }
    form.addEventListener('change', update)
    update()
    show(surface, picks[0]?.input)
  }

  function openSwitcher(): void {
    if (busy) return
    const existing = top()
    if (existing?.dialog.id === 'workspace-switcher') { existing.dialog.querySelector('input')?.focus(); return }
    dismissAll()
    beforeOpen()
    const surface = makeSurface('workspace-switcher', 'Workspaces', 'lo-ws-switcher')
    const search = searchInput('workspace-search', 'Search workspaces, folders and saved links', 'Find a workspace, folder or link')
    search.setAttribute('role', 'combobox')
    search.setAttribute('aria-autocomplete', 'list')
    search.setAttribute('aria-expanded', 'true')
    const results = el('div', 'lo-ws-results')
    results.id = 'workspace-results'
    results.setAttribute('role', 'listbox')
    results.setAttribute('aria-label', 'Workspace search results')
    search.setAttribute('aria-controls', results.id)
    surface.body.append(search, results)
    surface.footer.append(
      el('span', 'lo-ws-muted', '↑ ↓ Choose · Enter Open · Esc Close'),
      button('Info…', () => showInfo(getState().activeWorkspaceId)),
      button('Sessions…', () => showSessions(getState().activeWorkspaceId)),
      button('Open Library', openLibrary),
      button('Navigator', () => { dismissAll(); openNavigator() }))
    let entries: Array<{ button: HTMLElement; result: Result }> = []
    let selected = 0
    function select(index: number, scroll = false): void {
      selected = entries.length ? Math.max(0, Math.min(index, entries.length - 1)) : 0
      const active = entries[selected]?.button
      for (const { button: row } of entries) row.setAttribute('aria-selected', String(row === active))
      if (active) search.setAttribute('aria-activedescendant', active.id)
      else search.removeAttribute('aria-activedescendant')
      if (scroll) active?.scrollIntoView({ block: 'nearest' })
    }
    function fill(): void {
      const selectedKey = entries[selected]?.result.key
      const scroll = results.scrollTop
      const state = getState()
      const query = search.value.trim().toLocaleLowerCase()
      const match = matching(query)
      const querying = Boolean(query)
      const workspaces = state.workspaces.filter(workspace => match(workspace.name, folderPath(state.folders, workspace.folderId)))
      const running = workspaces.filter(workspace => state.liveWorkspaceIds.includes(workspace.id))
        .sort((a, b) => Number(b.id === state.activeWorkspaceId) - Number(a.id === state.activeWorkspaceId) || byName(a, b))
      const sleeping = workspaces.filter(workspace => !state.liveWorkspaceIds.includes(workspace.id))
      const recent = querying ? [] : sleeping.filter(workspace => workspace.lastOpenedAt).sort((a, b) => b.lastOpenedAt!.localeCompare(a.lastOpenedAt!)).slice(0, 5)
      const toResult = (workspace: Workspace): Result => {
        const { active } = counts(inScope(state, { kind: 'workspace', id: workspace.id }))
        return {
          key: workspace.id, name: workspace.name, path: folderPath(state.folders, workspace.folderId),
          workspace,
          detail: [state.liveWorkspaceIds.includes(workspace.id) ? 'Running' : 'Asleep', pluralPanes(workspace), active ? countText(active, 'finding') : '', workspace.id === state.activeWorkspaceId ? 'Current' : ''].filter(Boolean).join(' · '),
          pick: () => openWorkspace(surface, workspace)
        }
      }
      entries = []
      results.replaceChildren()
      function group(title: string, items: Result[]): void {
        if (!items.length) return
        const section = el('div', 'lo-ws-group')
        section.setAttribute('role', 'group')
        section.setAttribute('aria-label', title)
        const caption = el('div', 'lo-ws-caption', title)
        caption.setAttribute('aria-hidden', 'true')
        section.append(caption)
        for (const result of items) {
          const row = el('div', 'lo-ws-result')
          row.id = `workspace-result-${entries.length}`
          row.setAttribute('role', 'option')
          const summary = el('span', 'lo-ws-truncate')
          summary.append(el('strong', '', result.name))
          appendInfoHint(summary, result.workspace?.info)
          if (result.workspace?.info) row.setAttribute('aria-description', 'Has workspace info')
          if (result.path) summary.append(el('span', 'lo-ws-muted', ` · ${result.path}`))
          row.append(summary, el('small', 'lo-ws-muted', result.detail))
          row.addEventListener('pointerdown', event => { if (event.pointerType === 'mouse') event.preventDefault() })
          row.addEventListener('click', result.pick)
          if (result.workspace) {
            const { id } = result.workspace
            row.addEventListener('contextmenu', event => { event.preventDefault(); manageWorkspace(id, row) })
          }
          section.append(row)
          entries.push({ button: row, result })
        }
        results.append(section)
      }
      group('Running', running.map(toResult))
      group('Recent', recent.map(toResult))
      group(querying ? 'Workspaces' : `All workspaces · ${state.workspaces.length}`, sleeping.filter(workspace => !recent.includes(workspace)).sort(byName).map(toResult))
      if (querying) {
        group('Folders', state.folders.filter(folder => match(folderPath(state.folders, folder.id))).sort(byName).map(folder => ({
          key: `folder:${folder.id}`, name: folder.name, path: folderPath(state.folders, folder.parentId),
          detail: countText(folderWorkspaces(state, folder.id).length, 'workspace'), pick: () => overview(folder.id)
        })))
        group('Saved links', state.workspaces.flatMap(workspace => workspace.links.filter(link => match(link.label, link.url, workspace.name, folderPath(state.folders, workspace.folderId))).map(link => ({
          key: `${workspace.id}:${link.id}`, name: link.label, path: workspace.name, detail: 'Saved link', pick: () => openBookmark(surface, workspace, link)
        }))))
      }
      if (!entries.length) results.append(el('p', 'lo-ws-muted', 'No matching workspaces, folders or links.'))
      results.scrollTop = scroll
      const index = selectedKey === undefined && querying
        ? entries.findIndex(entry => entry.result.name.toLocaleLowerCase() === query)
        : entries.findIndex(entry => entry.result.key === selectedKey)
      select(index, selectedKey === undefined && index > 0)
    }
    search.addEventListener('input', () => { entries = []; results.scrollTop = 0; fill() })
    search.addEventListener('keydown', event => {
      if (event.isComposing || event.altKey || event.metaKey || event.ctrlKey) return
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        select(selected + (event.key === 'ArrowDown' ? 1 : -1), true)
      } else if (event.key === 'Enter') {
        event.preventDefault()
        if (!busy) entries[selected]?.result.pick()
      }
    })
    surface.refresh = fill
    fill()
    show(surface, search)
  }

  function openLibrary(): void {
    if (busy) return
    const existing = top()
    if (existing?.dialog.id === 'workspace-library') { existing.dialog.querySelector('input')?.focus(); return }
    dismissAll()
    beforeOpen()
    const surface = makeSurface('workspace-library', 'Library', 'lo-ws-drawer')
    const toolbar = el('div', 'lo-ws-toolbar')
    const filterTags = button('Filter by tag', () => tags.openFilter(filterTags, 'Filter workspaces by tag', () => tagFilter, next => { tagFilter = next; fill() }))
    filterTags.setAttribute('aria-haspopup', 'dialog')
    const manageTags = button('Tags…', () => tags.openManager())
    manageTags.setAttribute('aria-label', 'Manage tags')
    manageTags.setAttribute('aria-haspopup', 'dialog')
    toolbar.append(button('New workspace', () => createWorkspace(null)), button('New folder', () => newFolder(null)),
      button('Import…', () => { void chooseImport(null) }))
    surface.dialog.querySelector('h2')?.after(toolbar)
    const search = searchInput('workspace-library-search', 'Search the Library', 'Find a workspace, folder or link')
    const tree = el('div', 'lo-ws-tree')
    const tagRow = el('div', 'lo-ws-toolbar tag-filter-row')
    const activeTags = el('div', 'tag-filter-chips')
    activeTags.setAttribute('aria-label', 'Active workspace tag filters')
    tagRow.append(filterTags, manageTags)
    const scopes = el('div', 'lo-ws-toolbar lo-ws-scopes')
    const all = button('All workspaces', () => useScope({ kind: 'all' }))
    const unfiled = button('Unfiled notes', () => useScope({ kind: 'unfiled' }))
    scopes.append(all, unfiled)
    const budgetLine = el('span', 'lo-ws-budget')
    surface.body.append(search, tagRow, activeTags, scopes, tree)
    surface.footer.append(budgetLine)
    const state = getState()
    let folderId = state.workspaces.find(workspace => workspace.id === state.activeWorkspaceId)?.folderId
    while (folderId) {
      collapsed.delete(folderId)
      folderId = state.folders.find(folder => folder.id === folderId)?.parentId
    }
    let inline: { parentId: string | null; node: HTMLFormElement } | undefined
    function newFolder(parentId: string | null): void {
      if (busy) return
      if (parentId) collapsed.delete(parentId)
      search.value = ''
      const node = el('form', 'lo-ws-inline')
      const name = nameInput()
      name.setAttribute('aria-label', parentId ? 'New subfolder name' : 'Folder name')
      name.placeholder = 'Folder name'
      const create = namedButton('✓', 'Create folder', () => node.requestSubmit())
      const stop = (): void => { surface.error.hidden = true; inline = undefined; fill(); search.focus() }
      node.append(name, create, namedButton('×', 'Cancel new folder', stop))
      node.addEventListener('keydown', event => {
        if (event.key === 'Escape' && !event.isComposing && !busy) { event.preventDefault(); stop() }
      })
      node.addEventListener('submit', event => {
        event.preventDefault()
        const value = name.value.trim()
        if (value) void submit(surface, { kind: 'folder', name: value, parentId }, stop)
        else { showError(surface, 'Enter a folder name.'); name.focus() }
      })
      inline = { parentId, node }
      fill()
      name.focus()
    }
    function dropTarget(node: HTMLElement, destination: string | null): void {
      node.addEventListener('dragover', event => {
        if (!dragId || !event.dataTransfer) return
        event.preventDefault()
        event.dataTransfer.dropEffect = 'move'
        node.classList.add('lo-ws-drop')
      })
      node.addEventListener('dragleave', event => {
        if (!(event.relatedTarget instanceof Node && node.contains(event.relatedTarget))) node.classList.remove('lo-ws-drop')
      })
      node.addEventListener('drop', event => {
        event.preventDefault()
        node.classList.remove('lo-ws-drop')
        const workspace = getState().workspaces.find(workspace => workspace.id === dragId)
        dragId = undefined
        if (!workspace || workspace.folderId === destination) return
        void submit(surface, { kind: 'move', id: workspace.id, folderId: destination }, () => {
          if (destination) collapsed.delete(destination)
        })
      })
    }
    dropTarget(all, null)
    all.title = 'View all workspace findings or drop a workspace here to move it to the top level'
    function workspaceRow(workspace: Workspace, state: AppState): HTMLElement {
      const row = el('div', 'lo-ws-tree-row')
      const current = workspace.id === state.activeWorkspaceId
      if (current) row.classList.add('lo-ws-current')
      const open = button('', () => openWorkspace(surface, workspace), 'lo-ws-tree-open')
      open.dataset.wsFocus = `open:${workspace.id}`
      if (current) open.setAttribute('aria-current', 'true')
      const running = state.liveWorkspaceIds.includes(workspace.id)
      open.setAttribute('aria-label', workspace.name)
      const tagText = tagNames(state.tagRegistry, workspace.tags).join(', ')
      open.setAttribute('aria-description', `${running ? 'Running' : 'Asleep'} · ${pluralPanes(workspace)}${workspace.info ? ' · Has workspace info' : ''}${tagText ? ` · Tags: ${tagText}` : ''}`)
      const status = el('small', 'lo-ws-row-detail', pluralPanes(workspace))
      if (running) status.prepend(el('span', 'lo-ws-live'))
      const name = el('span', 'lo-ws-truncate', workspace.name)
      appendInfoHint(name, workspace.info)
      open.append(name, tags.chips(workspace.tags, 1), status)
      const manage = namedButton('⋯', `Manage ${workspace.name}`, () => manageWorkspace(workspace.id, manage))
      manage.dataset.wsFocus = `manage:${workspace.id}`
      row.append(open, manage)
      row.addEventListener('contextmenu', event => { event.preventDefault(); manageWorkspace(workspace.id, manage) })
      open.draggable = true
      open.addEventListener('dragstart', event => {
        if (!event.dataTransfer || busy) { event.preventDefault(); return }
        dragId = workspace.id
        event.dataTransfer.effectAllowed = 'move'
        event.dataTransfer.setData('application/x-lookover-workspace', workspace.id)
      })
      open.addEventListener('dragend', () => {
        dragId = undefined
        surface.dialog.querySelectorAll('.lo-ws-drop').forEach(node => node.classList.remove('lo-ws-drop'))
      })
      return row
    }
    let deferredRefresh = false
    function fill(): void {
      if (dragId) return
      const state = getState()
      const live = liveWorkspaces(state)
      budgetLine.textContent = `${paneCount(live)} of ${LIVE_PANE_LIMIT} panes running in ${countText(live.length, 'workspace')}`
      const unfiledCount = counts(inScope(state, { kind: 'unfiled' })).active
      unfiled.title = countText(unfiledCount, 'active finding')
      const focused = document.activeElement
      if (inline?.node.contains(focused) && inline.node.isConnected) return
      if (focused instanceof HTMLSelectElement && tree.contains(focused)) { deferredRefresh = true; return }
      deferredRefresh = false
      const focusKey = tree.contains(focused) && focused instanceof HTMLElement ? focused.dataset.wsFocus : undefined
      const scroll = tree.scrollTop
      const query = search.value.trim()
      const match = matching(query)
      tagFilter = tagFilter.filter(condition => conditionExists(state.tagRegistry, condition))
      filterTags.textContent = tagFilter.length ? `Filter by tag (${tagFilter.length})` : 'Filter by tag'
      activeTags.replaceChildren(...tags.conditionChips(tagFilter, next => { tagFilter = next; fill() }))
      activeTags.hidden = !tagFilter.length
      const filtering = Boolean(query) || tagFilter.length > 0
      function branch(parentId: string | null): HTMLUListElement {
        const list = el('ul', 'lo-ws-branch')
        for (const folder of state.folders.filter(folder => folder.parentId === parentId).sort(byName)) {
          const expanded = filtering || !collapsed.has(folder.id)
          const children = expanded ? branch(folder.id) : undefined
          if (filtering && !children?.children.length && (tagFilter.length || !match(folderPath(state.folders, folder.id)))) continue
          const item = el('li')
          const row = el('div', 'lo-ws-tree-row lo-ws-folder')
          const toggle = namedButton(expanded ? '▾' : '▸', `${expanded ? 'Collapse' : 'Expand'} ${folder.name}`, () => {
            if (filtering) return
            if (expanded) collapsed.add(folder.id)
            else collapsed.delete(folder.id)
            fill()
          })
          toggle.dataset.wsFocus = `toggle:${folder.id}`
          toggle.setAttribute('aria-expanded', String(expanded))
          toggle.disabled = filtering
          const name = button('', () => overview(folder.id, () => newFolder(folder.id)), 'lo-ws-tree-open')
          name.dataset.wsFocus = `folder:${folder.id}`
          const total = folderWorkspaces(state, folder.id).length
          name.setAttribute('aria-label', folder.name)
          name.setAttribute('aria-description', countText(total, 'workspace'))
          name.append(el('span', 'lo-ws-truncate', folder.name), el('small', 'lo-ws-row-detail', String(total)))
          const manage = namedButton('⋯', `Manage folder ${folder.name}`, () => manageFolder(folder, manage))
          manage.dataset.wsFocus = `manage-folder:${folder.id}`
          row.append(toggle, name, manage)
          dropTarget(row, folder.id)
          item.append(row)
          if (children) item.append(children)
          list.append(item)
        }
        for (const workspace of state.workspaces.filter(workspace => workspace.folderId === parentId).sort(byName)) {
          const path = folderPath(state.folders, workspace.folderId)
          const links = workspace.links.filter(link => match(link.label, link.url, workspace.name, path))
          if ((!match(workspace.name, path) && !links.length) || !matchesTags(state.tagRegistry, workspace.tags, tagFilter)) continue
          const item = el('li')
          item.append(workspaceRow(workspace, state))
          if (workspace.id === state.activeWorkspaceId) item.append(savedLinks(surface, workspace, links, !query))
          else if (query) for (const link of links) item.append(button(link.label, () => openBookmark(surface, workspace, link), 'lo-ws-link'))
          list.append(item)
        }
        if (inline && inline.parentId === parentId) {
          const item = el('li')
          item.append(inline.node)
          list.append(item)
        }
        return list
      }
      const root = branch(null)
      tree.replaceChildren(root)
      if (!root.children.length) tree.append(el('p', 'lo-ws-muted', filtering ? 'No matching workspaces, folders or links.' : 'No workspaces yet. Create one to get started.'))
      tree.scrollTop = scroll
      if (focusKey) {
        const next = Array.from(tree.querySelectorAll<HTMLElement>('[data-ws-focus]')).find(node => node.dataset.wsFocus === focusKey) ?? search
        next.focus({ preventScroll: true })
      }
    }
    search.addEventListener('input', fill)
    tree.addEventListener('focusout', () => { if (deferredRefresh) queueMicrotask(refresh) })
    surface.refresh = fill
    fill()
    show(surface, search)
  }

  function saveableUrl(): string | undefined {
    const raw = currentUrl()
    return raw ? safeResumeUrl(raw, getState().sensitivePaths) : undefined
  }
  function savedLinks(surface: Surface, workspace: Workspace, links: SavedLink[], showSave: boolean): HTMLElement {
    const block = el('div', 'lo-ws-links')
    if (links.length || showSave) block.append(el('h3', 'lo-ws-caption', 'Saved links'))
    for (const link of links) {
      const row = el('div', 'lo-ws-link-row')
      const session = workspace.sessions.find(item => item.id === link.session)
      const open = button(link.label, () => openBookmark(surface, workspace, link), 'lo-ws-link lo-ws-truncate')
      open.title = session ? `Open in session: ${session.name}` : 'Open in current pane'
      open.disabled = !session && !workspace.panes.length
      if (session) open.setAttribute('aria-description', open.title)
      open.dataset.wsFocus = `link:${link.id}`
      row.append(open)
      if (!session && workspace.panes.length) {
        const panes = el('select')
        panes.setAttribute('aria-label', `Open ${link.label} in a named pane`)
        const prompt = new Option('Open in pane…', '')
        prompt.disabled = true
        panes.add(prompt)
        for (const pane of workspace.panes) panes.add(new Option(pane.label, pane.id))
        panes.value = ''
        panes.dataset.wsFocus = `link-pane:${link.id}`
        panes.addEventListener('change', () => { if (!busy && panes.value) { dismissAll(); openLink(link, panes.value) } })
        row.append(panes)
      }
      const manage = namedButton('⋯', `Link menu for ${link.label}`, () => editLinkSession(workspace, link))
      manage.dataset.wsFocus = `manage-link:${link.id}`
      row.append(manage)
      const remove = namedButton('×', `Remove saved link ${link.label}`, () => {
        void submit(surface, { kind: 'deleteLink', id: link.id }, () => surface.dialog.querySelector<HTMLElement>('.lo-ws-search')?.focus())
      })
      remove.dataset.wsFocus = `remove-link:${link.id}`
      row.append(remove)
      block.append(row)
    }
    if (showSave) {
      const save = button('+ Save current page as a link', () => {
        const url = saveableUrl()
        if (!url) { showError(surface, 'Open a non-sensitive HTTP(S) page in the current pane first.'); return }
        namePrompt('workspace-save-link', 'Save current page as a link', 'Link label', new URL(url).hostname, 'Save link',
          label => ({ kind: 'saveLink', label, url }), 'Saves the address without query parameters or a fragment.')
      }, 'lo-ws-link')
      save.dataset.wsFocus = 'save-link'
      block.append(save)
    }
    return block
  }

  function editLinkSession(workspace: Workspace, link: SavedLink): void {
    if (busy) return
    const surface = makeSurface('saved-link-session', `Link session · ${link.label}`)
    const form = el('form', 'lo-ws-form')
    const select = el('select')
    select.add(new Option('No session (choose a pane when opening)', ''))
    for (const session of workspace.sessions) select.add(new Option(session.name, session.id))
    select.value = link.session ?? ''
    form.append(field('Session', select), el('p', 'lo-ws-muted', 'Choosing a session opens the link in a new pane with that sign-in.'))
    surface.body.append(form)
    accept(surface, form, 'Save link session', () => {
      void submit(surface, { kind: 'setLinkSession', workspaceId: workspace.id, id: link.id, session: select.value || null },
        () => dismiss(surface))
    })
    show(surface, select)
  }

  function overview(id: string, inlineSubfolder?: () => void): void {
    if (busy) return
    const initial = getState().folders.find(folder => folder.id === id)
    if (!initial) return
    const surface = makeSurface('workspace-overview', initial.name, 'lo-ws-overview')
    const summary = el('p', 'lo-ws-muted')
    const list = el('ul', 'lo-ws-overview-list')
    const scope = { kind: 'folder', id } as const
    function fill(): void {
      const state = getState()
      const workspaces = folderWorkspaces(state, id).sort(byName)
      const { active, unsent } = counts(inScope(state, scope))
      summary.textContent = `${folderPath(state.folders, id)} · ${countText(workspaces.length, 'workspace')} · ${active} active · ${unsent} unsent`
      const focused = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.wsFocus : undefined
      const scroll = surface.body.scrollTop
      list.replaceChildren()
      for (const workspace of workspaces) {
        const info = counts(inScope(state, { kind: 'workspace', id: workspace.id }))
        const row = el('li', 'lo-ws-overview-row')
        const title = el('div', 'lo-ws-overview-name')
        const name = el('strong', '', workspace.name)
        appendInfoHint(name, workspace.info)
        title.append(name)
        if (workspace.folderId !== id) title.append(el('small', 'lo-ws-muted', folderPath(state.folders, workspace.folderId)))
        const open = button('Open', () => openWorkspace(surface, workspace))
        open.dataset.wsFocus = `overview:${workspace.id}`
        open.setAttribute('aria-label', `Open ${workspace.name}`)
        row.append(title, el('span', 'lo-ws-muted', `${pluralPanes(workspace)} · ${info.active} active · ${info.unsent} unsent`), open)
        list.append(row)
        if (open.dataset.wsFocus === focused) open.focus({ preventScroll: true })
      }
      if (!workspaces.length) list.append(el('li', 'lo-ws-muted', 'No workspaces in this folder yet.'))
      surface.body.scrollTop = scroll
    }
    const subfolder = button('New subfolder', () => {
      if (busy) return
      if (inlineSubfolder) { dismiss(surface, false); inlineSubfolder() }
      else namePrompt('workspace-new-subfolder', 'New subfolder', 'Folder name', '', 'Create folder', name => ({ kind: 'folder', name, parentId: id }))
    })
    const findings = button('View folder findings', () => useScope(scope), 'primary')
    surface.body.append(summary, list)
    surface.footer.append(
      button('Duplicate folder', () => namePrompt('workspace-duplicate-folder', 'Duplicate folder', 'Folder name', `${initial.name} copy`, 'Duplicate folder', name => ({ kind: 'duplicateFolder', id, name }),
        'Copies this folder, its subfolders, workspaces, pane layouts, saved links, workspace info and tags, but no findings. Copied panes share the original browser sessions. The copies start asleep.')),
      subfolder, button('New workspace', () => createWorkspace(id)), findings
    )
    surface.refresh = fill
    fill()
    show(surface, findings)
  }

  function namePrompt(id: string, title: string, label: string, value: string, action: string, command: (name: string) => WorkspaceCommand, note?: string): void {
    if (busy) return
    const surface = makeSurface(id, title)
    const form = el('form', 'lo-ws-form')
    const input = nameInput(value)
    form.append(field(label, input))
    if (note) form.append(el('p', 'lo-ws-box', note))
    surface.body.append(form)
    accept(surface, form, action, () => {
      const name = input.value.trim()
      if (name) void submit(surface, command(name), () => dismiss(surface))
      else { showError(surface, `Enter a ${label.toLowerCase()}.`); input.focus() }
    })
    show(surface, input)
    input.select()
  }

  function createWorkspace(folderId: string | null): void {
    if (busy) return
    const state = getState()
    const surface = makeSurface('workspace-create', 'New workspace')
    const form = el('form', 'lo-ws-form')
    const fields = el('div', 'lo-ws-fields')
    const name = nameInput()
    const folder = folderSelect(state.folders, folderId)
    fields.append(field('Workspace name', name), field('Folder', folder))
    const copy = el('input')
    copy.type = 'checkbox'
    const copyLine = el('label', 'lo-ws-check')
    copyLine.append(copy, el('span', '', 'Create from current panes'))
    const details = el('fieldset', 'lo-ws-box lo-ws-form')
    details.hidden = true
    details.append(el('legend', '', 'Copy options'), el('p', '', `Copies ${countText(state.panes.length, 'pane')} and their settings, layout, saved links, workspace info and tags. Copied panes share the original browser sessions.`))
    function option(label: string, enabled: boolean): HTMLInputElement {
      const input = el('input')
      input.type = 'checkbox'
      input.checked = enabled
      const row = el('label', 'lo-ws-check')
      row.append(input, el('span', '', label))
      details.append(row)
      return input
    }
    const useCurrentUrls = option('Use current pages as start URLs and save them as links', true)
    const unsentCount = counts(inScope(state, { kind: 'workspace', id: state.activeWorkspaceId })).unsent
    const includeUnsent = option(`Move ${countText(unsentCount, 'unsent finding')} into the new workspace`, false)
    includeUnsent.disabled = unsentCount === 0
    details.append(el('small', 'lo-ws-muted', 'Sent and archived findings stay where they are.'))
    copy.addEventListener('change', () => { details.hidden = !copy.checked })
    form.append(fields, copyLine, details)
    surface.body.append(form)
    accept(surface, form, 'Create workspace', () => {
      const value = name.value.trim()
      if (!value) { showError(surface, 'Enter a workspace name.'); name.focus(); return }
      void submit(surface, { kind: 'create', name: value, folderId: folder.value || null, ...(copy.checked ? { fromCurrent: true, includeUnsent: includeUnsent.checked, useCurrentUrls: useCurrentUrls.checked } : {}) }, dismissAll)
    })
    show(surface, name)
  }

  function showSessions(workspaceId: string): void {
    const owner = getState().workspaces.find(item => item.id === workspaceId)
    if (busy || !owner) return
    const surface = makeSurface('workspace-sessions', `Sessions · ${owner.name}`)
    const list = el('ul', 'lo-ws-overview-list lo-ws-session-list')
    surface.body.append(el('p', 'lo-ws-muted', 'Panes that use the same session share sign-ins and site data.'), list)
    const done = button('Done', () => dismiss(surface))
    surface.footer.append(done)
    surface.refresh = () => {
      const current = getState().workspaces.find(item => item.id === workspaceId)
      if (!current) { dismiss(surface); return }
      const focused = (document.activeElement as HTMLElement | null)?.dataset.wsFocus
      list.replaceChildren()
      for (const session of current.sessions) {
        const peers = current.panes.filter(pane => pane.session === session.id).length
        const row = el('li', 'lo-ws-overview-row')
        const details = el('div', 'lo-ws-overview-name')
        const name = el('strong', '', session.name)
        const dot = el('span', 'role-dot')
        dot.setAttribute('aria-hidden', 'true')
        dot.style.setProperty('--role-colour', session.colour)
        name.prepend(dot, ' ')
        details.append(name, el('small', 'lo-ws-muted', `${colourNames[roleColours.indexOf(session.colour)]} · ${countText(peers, 'pane')}`))
        const edit = button('Edit', () => editSession(workspaceId, session))
        edit.setAttribute('aria-label', `Edit ${session.name}`)
        edit.dataset.wsFocus = `edit-session:${session.id}`
        const remove = button('Remove…', () => confirmSessionRemoval(workspaceId, session), 'lo-ws-danger-text')
        remove.setAttribute('aria-label', `Remove ${session.name}…`)
        remove.dataset.wsFocus = `remove-session:${session.id}`
        remove.disabled = peers > 0
        if (remove.disabled) remove.title = 'Remove all panes using this session before removing it.'
        row.append(details, edit, remove)
        list.append(row)
        if (focused === edit.dataset.wsFocus) edit.focus({ preventScroll: true })
        if (focused === remove.dataset.wsFocus && !remove.disabled) remove.focus({ preventScroll: true })
      }
      if (!current.sessions.length) list.append(el('li', 'lo-ws-muted', 'No sessions yet. Choose New session when adding a pane.'))
      if (focused && document.activeElement === document.body) done.focus({ preventScroll: true })
    }
    surface.refresh()
    show(surface, done)
  }

  function editSession(workspaceId: string, session: Session): void {
    if (busy) return
    const surface = makeSurface('workspace-edit-session', `Edit session · ${session.name}`)
    const form = el('form', 'lo-ws-form')
    const input = nameInput(session.name)
    input.maxLength = 120
    const colour = el('select')
    for (const [index, value] of roleColours.entries()) colour.add(new Option(colourNames[index], value))
    colour.value = session.colour
    form.append(field('Session name', input), field('Colour', colour))
    surface.body.append(form)
    accept(surface, form, 'Save session', () => {
      if (!input.value.trim()) { showError(surface, 'Enter a session name.'); input.focus(); return }
      void submit(surface, { kind: 'editSession', workspaceId, id: session.id, name: input.value, colour: colour.value as RoleColour },
        () => dismiss(surface))
    })
    show(surface, input)
    input.select()
  }

  function confirmSessionRemoval(workspaceId: string, session: Session): void {
    if (busy) return
    const state = getState()
    const clearData = !sessionDataShared(state, workspaceId, session.id)
    const surface = makeSurface('workspace-remove-session', `Remove “${session.name}”?`)
    surface.body.append(el('p', 'lo-ws-warning', clearData
      ? 'This signs you out of sites in this session and clears its cookies, site storage and caches. This cannot be undone.'
      : 'This removes the session from this workspace only. Another workspace uses the same login, so its sign-ins and site data are kept there.'))
    if (state.workspaces.find(item => item.id === workspaceId)?.links.some(link => link.session === session.id))
      surface.body.append(el('p', 'lo-ws-muted', 'Saved links keep their addresses but no longer open in this session.'))
    const back = cancel(surface)
    surface.footer.append(back, button('Remove session', () => {
      void submit(surface, { kind: 'removeSession', workspaceId, id: session.id, clearData }, () => dismiss(surface))
    }, 'lo-ws-danger'))
    show(surface, back)
  }

  function showInfo(id: string): void {
    const workspace = getState().workspaces.find(item => item.id === id)
    if (busy || !workspace) return
    const surface = makeSurface('workspace-info', `Workspace info · ${workspace.name}`, 'lo-ws-info')
    const edit = button('Edit info', () => editInfo(id), 'primary')
    const view = el('div', 'lo-ws-box lo-ws-info-text')
    surface.body.append(view)
    surface.footer.append(button('Done', () => dismiss(surface)), edit)
    surface.refresh = () => {
      const info = getState().workspaces.find(item => item.id === id)?.info ?? ''
      view.replaceChildren()
      view.classList.toggle('lo-ws-muted', !info)
      if (!info) { view.textContent = 'No info yet. Add a project directory, repo, environments or useful links.'; return }
      let cursor = 0
      for (const match of info.matchAll(/(?<![\w:/])https?:\/\/[^\s<>"'`]+/gi)) {
        const start = match.index!
        let text = match[0].replace(/[.,;!?]+$/, '')
        if (info[start - 1] === '(' && text.endsWith(')')) text = text.slice(0, -1)
        let url: string
        try { url = pageUrl(text) } catch { continue }
        const link = el('a', '', text)
        link.href = url
        link.title = 'Open in a new pane'
        link.setAttribute('aria-description', link.title)
        link.addEventListener('auxclick', event => event.preventDefault())
        link.addEventListener('click', event => {
          event.preventDefault()
          const owner = getState().workspaces.find(item => item.id === id)
          if (owner) openWorkspace(surface, owner, () => openInfoLink(url))
        })
        view.append(info.slice(cursor, start), link)
        cursor = start + text.length
      }
      view.append(info.slice(cursor))
    }
    surface.refresh()
    show(surface, edit)
  }

  function editInfo(id: string): void {
    const workspace = getState().workspaces.find(item => item.id === id)
    if (busy || !workspace) return
    const surface = makeSurface('workspace-info-editor', `Edit info · ${workspace.name}`, 'lo-ws-info')
    const form = el('form', 'lo-ws-form')
    const input = el('textarea')
    input.rows = 9
    input.maxLength = WORKSPACE_INFO_LIMIT
    input.value = workspace.info ?? ''
    const hint = el('p', 'lo-ws-muted', infoWarning)
    hint.id = 'workspace-info-warning'
    input.setAttribute('aria-describedby', hint.id)
    form.append(field('Workspace info', input), hint)
    surface.body.append(form)
    accept(surface, form, 'Save', () => {
      void submit(surface, { kind: 'setInfo', id, info: input.value }, () => dismiss(surface, false))
    })
    show(surface, input)
  }

  function exportFile(scope: WorkspaceFileScope, name: string): void {
    const surface = makeSurface('workspace-file-export', `Export ${scope.kind}`)
    const form = el('form', 'lo-ws-form')
    const included = el('ul', 'lo-ws-file-list')
    for (const detail of ['Pane names, start URLs, context and widths', 'Layout and parked panes', 'Saved links, workspace info, session names and colours', 'Workspace and pane tags'])
      included.append(el('li', '', detail))
    if (scope.kind === 'folder') included.append(el('li', '', 'This folder and its subfolders and workspaces'))
    const include = el('input')
    include.type = 'checkbox'
    const choice = el('label', 'lo-ws-check')
    const count = inScope(getState(), scope).length
    choice.append(include, el('span', '', `Include findings and screenshots (${countText(count, 'finding')})`))
    form.append(el('strong', 'lo-ws-file-name', name), el('p', 'lo-ws-caption', 'Always included'), included, choice,
      el('p', 'lo-ws-warning', 'Page addresses, pane context, workspace info and notes are exported as written.'),
      el('p', 'lo-ws-warning', 'Not included: logins, finding threads, agent data or history.'))
    surface.body.append(form)
    accept(surface, form, 'Choose save location…', () => {
      let saved: string | null = null
      void submitAction(surface, async () => {
        const result = await window.review.exportWorkspaceFile(scope, include.checked)
        if (!result.ok) throw new Error(result.error)
        saved = result.value
      }, () => {
        if (saved === null) return
        dismiss(surface, false)
        options.status(`Workspace file saved to ${saved}`)
      })
    })
    show(surface)
  }

  async function chooseImport(destination: string | null): Promise<void> {
    if (busy) return
    busy = true
    try {
      const result = await window.review.previewImport()
      if (!result.ok) throw new Error(result.error)
      if (!result.value) return
      const preview = result.value
      const surface = makeSurface('workspace-file-import', 'Preview workspace import')
      const form = el('form', 'lo-ws-form')
      const details = [countText(preview.folders, 'folder'), countText(preview.workspaces, 'workspace'),
        countText(preview.panes, 'pane'), countText(preview.sessions, 'session'),
        countText(preview.findings, 'finding'), countText(preview.screenshots, 'screenshot'),
        countText(preview.tags, 'tag'), countText(preview.links, 'link')]
      const select = folderSelect(getState().folders, destination)
      form.append(el('strong', 'lo-ws-file-name', preview.name), el('p', 'lo-ws-caption', 'Will create'),
        el('p', 'lo-ws-box', details.join(' · ')), field('Destination folder', select),
        el('p', 'lo-ws-muted', `Existing items stay unchanged. If a name is already in use, Lookover adds a number.${
          preview.tags ? ` Tags merge with yours by name${preview.newTags ? `; ${countText(preview.newTags, 'new tag')} will be added` : ''}.` : ''}`))
      if (preview.droppedTags.length) {
        const dropped = el('ul', 'lo-ws-file-list')
        dropped.setAttribute('aria-label', 'Tags that will not be imported')
        for (const { item, tag, kept } of preview.droppedTags) dropped.append(el('li', '', `${item} loses ${tag} and keeps ${kept}.`))
        form.append(el('p', 'lo-ws-caption', 'Not imported'),
          el('p', 'lo-ws-muted', 'Your tags make these namespaces exclusive, so each item keeps its first value from the file.'), dropped)
      }
      form.append(el('p', 'lo-ws-warning', 'Every session starts signed out. Imported workspaces stay closed until you open them.'))
      surface.body.append(form)
      accept(surface, form, 'Import', () => {
        let imported: string
        void submitAction(surface, async () => {
          const result = await window.review.commitImport(preview.token, select.value || null)
          if (!result.ok) throw new Error(result.error)
          imported = result.value
        }, () => { dismiss(surface, false); options.status(`Imported ${imported}.`) })
      })
      show(surface, select)
    } catch (error) {
      const surface = makeSurface('workspace-file-error', 'Could not import workspace file')
      surface.body.append(el('p', '', 'Nothing was added to the Library.'))
      showError(surface, error instanceof Error ? error.message : 'The workspace file could not be opened.')
      const done = button('Done', () => dismiss(surface), 'primary')
      surface.footer.append(done)
      show(surface, done)
    } finally { busy = false }
  }

  function makeManageSurface(id: string, name: string, anchor: HTMLElement, height: number): Surface {
    const surface = makeSurface(id, name, 'lo-ws-manage')
    const rect = anchor.getBoundingClientRect()
    const left = Math.max(6, rect.right + 4 + 230 <= innerWidth - 6 ? rect.right + 4 : innerWidth - 236)
    surface.dialog.style.left = `${left}px`
    surface.dialog.style.top = `${Math.max(6, Math.min(rect.top, innerHeight - height))}px`
    return surface
  }
  function manageFolder(folder: WorkspaceFolder, anchor: HTMLElement): void {
    if (busy) return
    const surface = makeManageSurface('workspace-folder-manage', folder.name, anchor, 140)
    const actions = el('div', 'lo-ws-actions')
    const exportButton = button('Export…', () => {
      dismiss(surface, false)
      exportFile({ kind: 'folder', id: folder.id }, folder.name)
    })
    actions.append(exportButton, button('Import into this folder…', () => {
      dismiss(surface, false)
      void chooseImport(folder.id)
    }))
    surface.body.append(actions)
    show(surface, exportButton)
  }

  function manageWorkspace(id: string, anchor: HTMLElement): void {
    if (busy) return
    const state = getState()
    const workspace = state.workspaces.find(item => item.id === id)
    if (!workspace) return
    const origin = top()
    const surface = makeManageSurface('workspace-manage', workspace.name, anchor, 385)
    const actions = el('div', 'lo-ws-actions')
    const next = (action: () => void): (() => void) => () => { dismiss(surface, false); action() }
    const running = state.liveWorkspaceIds.includes(id)
    const current = state.activeWorkspaceId === id
    const open = button('Open', next(() => { if (origin) openWorkspace(origin, workspace) }))
    const sleep = button('Put to sleep', next(() => confirmSleep(workspace)))
    sleep.disabled = !running || current
    if (sleep.disabled) sleep.title = current ? 'Switch to another workspace before putting this one to sleep' : 'This workspace is already asleep'
    actions.append(
      open,
      button('Info…', next(() => showInfo(id))),
      button('Sessions…', next(() => showSessions(id))),
      button('Export…', next(() => exportFile({ kind: 'workspace', id }, workspace.name))),
      button('Rename', next(() => namePrompt('workspace-rename', 'Rename workspace', 'Workspace name', workspace.name, 'Rename', name => ({ kind: 'rename', id, name })))),
      button('Tags…', next(() => tags.openPicker({ kind: 'workspace', id }, anchor, workspace.name))),
      button('Duplicate', next(() => namePrompt('workspace-duplicate', 'Duplicate workspace', 'Workspace name', `${workspace.name} copy`, 'Duplicate', name => ({ kind: 'duplicate', id, name }), duplicateWarning))),
      button('Move to folder', next(() => moveWorkspace(workspace))),
      sleep,
      button('Delete…', next(() => deleteWorkspace(workspace)), 'lo-ws-danger-text')
    )
    surface.body.append(actions)
    if (current || !running) surface.footer.append(el('small', 'lo-ws-muted', sleep.title))
    show(surface, open)
  }

  function moveWorkspace(workspace: Workspace): void {
    const surface = makeSurface('workspace-move', `Move ${workspace.name} to folder`)
    const form = el('form', 'lo-ws-form')
    const select = folderSelect(getState().folders, workspace.folderId)
    form.append(field('Destination', select))
    surface.body.append(form)
    accept(surface, form, 'Move', () => {
      const folderId = select.value || null
      if (folderId === workspace.folderId) { dismiss(surface); return }
      void submit(surface, { kind: 'move', id: workspace.id, folderId }, () => {
        if (folderId) collapsed.delete(folderId)
        dismiss(surface)
      })
    })
    show(surface, select)
  }

  function confirmSleep(workspace: Workspace): void {
    const surface = makeSurface('workspace-sleep', `Put ${workspace.name} to sleep?`)
    surface.body.append(el('p', 'lo-ws-warning', sleepWarning))
    const back = cancel(surface)
    surface.footer.append(back, button('Put to sleep', () => {
      void submit(surface, { kind: 'sleep', id: workspace.id }, () => dismiss(surface))
    }, 'primary'))
    show(surface, back)
  }

  function deleteWorkspace(workspace: Workspace): void {
    const state = getState()
    const { id } = workspace
    const surface = makeSurface('workspace-delete', `Delete “${workspace.name}”?`)
    const form = el('form', 'lo-ws-form')
    const removed = el('div', 'lo-ws-box')
    removed.append(el('p', 'lo-ws-caption', 'Removed'), el('p', '', `Its pane setup (${pluralPanes(workspace)}), ${countText(workspace.links.length, 'saved link')}${workspace.info ? ' and workspace info' : ''}.`))
    if (state.liveWorkspaceIds.includes(id) && workspace.panes.length) removed.append(el('p', 'lo-ws-muted', 'Running panes close. Unsaved form input and scroll position are lost.'))
    const choices = el('fieldset', 'lo-ws-choices')
    const findingCount = inScope(state, { kind: 'workspace', id }).length
    choices.append(el('legend', '', `Its ${countText(findingCount, 'note')} and their screenshots`))
    function choice(keep: boolean, title: string, detail: string): HTMLInputElement {
      const radio = el('input')
      radio.type = 'radio'
      radio.name = 'workspace-delete-notes'
      radio.checked = keep
      const row = el('label', 'lo-ws-choice')
      const text = el('span')
      const hint = el('small', 'lo-ws-muted', detail)
      hint.id = keep ? 'workspace-delete-keep-detail' : 'workspace-delete-remove-detail'
      radio.setAttribute('aria-label', title)
      radio.setAttribute('aria-describedby', hint.id)
      text.append(el('strong', '', title), hint)
      row.append(radio, text)
      choices.append(row)
      return radio
    }
    const keep = choice(true, 'Keep them', 'They move to Unfiled notes. Their active, archived and sent status stays the same.')
    choice(false, 'Delete them too', 'Permanently removes the notes and their captured screenshots. This cannot be undone.')
    form.append(removed, choices, el('p', 'lo-ws-box', 'Existing exports, logins and browser site data are not touched.'))
    surface.body.append(form)
    accept(surface, form, 'Delete workspace', () => {
      void submit(surface, { kind: 'delete', id, keepNotes: keep.checked }, () => dismiss(surface))
    }, 'lo-ws-danger')
    show(surface, surface.footer.querySelector('button') ?? keep)
  }

  return { openSwitcher, openLibrary, render: refresh, refresh, isOpen: () => surfaces.some(surface => surface.dialog.open), showBudget: () => {
    if (busy || top()?.dialog.id === 'workspace-budget') return
    if (!top()) beforeOpen()
    budget()
  }, openWorkspace(id: string, afterOpen?: () => void) {
    const workspace = getState().workspaces.find(item => item.id === id)
    if (workspace) openWorkspace(undefined, workspace, afterOpen)
  }, showInfo }
}
