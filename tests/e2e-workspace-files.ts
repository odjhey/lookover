import assert from 'node:assert/strict'
import { mkdir, readFile, readdir, rmdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { unzipSync } from 'fflate'
import type { ElectronApplication, Page } from 'playwright'
import { roleColours, type AppState } from '../src/shared/model'
import { tagNames } from '../src/shared/tags'

interface Fixture {
  page(): Page
  app(): ElectronApplication
  data: string
  taggedData: string
  freshData: string
  base: string
  addPaneAt(label: string, url: string): Promise<void>
  guestIds(): Promise<number[]>
  waitRole(id: number, role: string): Promise<void>
  annotate(index: number, selector: string, note: string): Promise<void>
  relaunch(data: string): Promise<void>
}
// Set in Electron's main process when the system browser is stubbed.
declare global { var lookoverOpened: string[] | undefined }

export async function proveWorkspaceFiles(f: Fixture): Promise<void> {
  const { data, base, addPaneAt, guestIds, waitRole, annotate } = f
  let page = f.page()
  let app = f.app()
  const state = (): Promise<AppState> => page.evaluate(() => window.review.load().then(({ state }) => state))
  let library = page.locator('#workspace-library')
  let exportDialog = page.locator('#workspace-file-export')
  let preview = page.locator('#workspace-file-import')
  async function relaunch(next: string) {
    await f.relaunch(next)
    page = f.page()
    app = f.app()
    library = page.locator('#workspace-library')
    exportDialog = page.locator('#workspace-file-export')
    preview = page.locator('#workspace-file-import')
  }
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const screenshot = (name: string) => page.screenshot({ path: join('/tmp/lookover-workspace-files', `${name}.png`), mask: [page.locator('#status')], maskColor: '#141d29' })
  const jsonPath = join(data, 'review-pack.lookover')
  const zipPath = join(data, 'workspace-with-findings.lookover')
  const unsupportedPath = join(data, 'unsupported-version.lookover')

  // Playwright does not operate OS file pickers. Replace only their path choice;
  // the real shell, IPC, parser, capture storage and Chromium guests still run.
  async function chooseNative(mode: 'open' | 'save', file: string) {
    await app.evaluate(({ dialog }, { mode, file }) => {
      if (mode === 'save') {
        const original = dialog.showSaveDialog
        dialog.showSaveDialog = async (_window: unknown, options?: Electron.SaveDialogOptions) => {
          dialog.showSaveDialog = original
          if (!options?.filters?.[0].extensions.includes('lookover')) throw new Error('Missing workspace file filter')
          return { canceled: false, filePath: file }
        }
      } else {
        const original = dialog.showOpenDialog
        dialog.showOpenDialog = async (_window: unknown, options?: Electron.OpenDialogOptions) => {
          dialog.showOpenDialog = original
          if (!options?.filters?.[0].extensions.includes('lookover')) throw new Error('Missing workspace file filter')
          return { canceled: false, filePaths: [file] }
        }
      }
    }, { mode, file })
  }
  async function openLibrary() {
    await page.locator('#workspace-switcher-button').click()
    await button('Open Library').click()
    await library.waitFor()
  }
  async function addFolder(name: string, parent?: string) {
    if (parent) {
      await library.getByRole('button', { name: parent, exact: true }).click()
      await page.locator('#workspace-overview').getByRole('button', { name: 'New subfolder', exact: true }).click()
    } else await button('New folder').click()
    const input = library.getByRole('textbox', { name: parent ? 'New subfolder name' : 'Folder name', exact: true })
    await input.fill(name)
    await library.getByRole('button', { name: 'Create folder', exact: true }).click()
    await input.waitFor({ state: 'hidden' })
    const { folders } = await state()
    const parentId = parent ? folders.find(folder => folder.name === parent)!.id : null
    const added = folders.find(folder => folder.name === name && folder.parentId === parentId)
    assert(added, `Missing new folder ${name}`)
    return added
  }
  async function openFromLibrary(id: string) {
    await library.locator(`[data-ws-focus="open:${id}"]`).click()
    await library.waitFor({ state: 'hidden' })
    const view = page.locator(`.pane[data-pane-id="${(await state()).panes[0].id}"] webview`)
    await view.waitFor({ state: 'attached' })
    await view.locator('..').waitFor({ state: 'visible' })
    await page.waitForFunction(id => {
      const guest = document.querySelector<Electron.WebviewTag>(`.pane[data-pane-id="${id}"] webview`)
      try { return guest && guest.getWebContentsId() > 0 } catch { return false }
    }, (await state()).panes[0].id)
    return view.evaluate(guest => (guest as Electron.WebviewTag).getWebContentsId())
  }

  await addPaneAt('Editor', base)
  const [sourceGuest] = await guestIds()
  await waitRole(sourceGuest, 'anonymous')
  const field = page.locator('.pane.current .page-url')
  await field.fill(`${base}/login?as=admin`)
  await field.press('Enter')
  await waitRole(sourceGuest, 'admin')
  await annotate(0, '#action', 'Review the action label')
  const before = await state()
  const source = before.workspaces.find(workspace => workspace.id === before.activeWorkspaceId)!
  const captured = before.findings.find(finding => finding.kind === 'element')!
  assert(captured.kind === 'element')
  const originalPng = await readFile(join(data, 'captures', captured.screenshot))

  await openLibrary()
  const pack = await addFolder('Review pack')
  const release = await addFolder('Release checks', pack.name)
  const destination = await addFolder('Team reviews')
  await library.getByRole('button', { name: `Manage ${source.name}`, exact: true }).click()
  await button('Move to folder').click()
  await page.getByRole('combobox', { name: 'Destination', exact: true }).selectOption(release.id)
  await button('Move').click()
  await page.locator('#workspace-move').waitFor({ state: 'hidden' })

  await chooseNative('save', jsonPath)
  await button('Manage folder Review pack').click()
  await page.locator('#workspace-folder-manage').getByRole('button', { name: 'Export…', exact: true }).click()
  const checkbox = exportDialog.getByRole('checkbox', { name: 'Include findings and screenshots (1 finding)', exact: true })
  assert.equal(await checkbox.isChecked(), false)
  await exportDialog.getByText('Page addresses, pane context, workspace info and notes are exported as written.').waitFor()
  await exportDialog.getByText('Not included: logins, finding threads, agent data or history.').waitFor()
  await screenshot('01-export-dialog')
  await exportDialog.getByRole('button', { name: 'Choose save location…', exact: true }).click()
  await exportDialog.waitFor({ state: 'hidden' })
  assert.equal(await page.locator('#status').getAttribute('title'), `Workspace file saved to ${jsonPath}`)
  const jsonText = await readFile(jsonPath, 'utf8')
  const json = JSON.parse(jsonText)
  assert.equal(json.version, 1)
  assert(!('findings' in json))
  assert(!jsonText.includes(source.sessions[0].id))

  const sameName = await addFolder('Review pack', destination.name)
  const beforePreview = await state()
  await chooseNative('open', jsonPath)
  await button('Manage folder Team reviews').click()
  await button('Import into this folder…').click()
  await preview.getByText('2 folders · 1 workspace · 1 pane · 1 session · 0 findings · 0 screenshots · 0 tags · 0 links', { exact: true }).waitFor()
  const destinationSelect = preview.getByRole('combobox', { name: 'Destination folder', exact: true })
  assert.equal(await destinationSelect.inputValue(), destination.id)
  await preview.getByText('Every session starts signed out. Imported workspaces stay closed until you open them.').waitFor()
  assert.deepEqual(await state(), beforePreview)
  await screenshot('02-import-preview')
  await preview.getByRole('button', { name: 'Import', exact: true }).click()
  await preview.waitFor({ state: 'hidden' })
  const imported = await state()
  assert.deepEqual(imported.liveWorkspaceIds, beforePreview.liveWorkspaceIds)
  assert.equal(imported.activeWorkspaceId, source.id)
  assert.deepEqual(imported.findings, beforePreview.findings)
  assert.deepEqual(imported.folders.find(folder => folder.id === sameName.id), sameName)
  const copyFolder = imported.folders.find(folder => folder.parentId === destination.id && folder.name === 'Review pack 2')!
  assert(copyFolder)
  const copySubfolder = imported.folders.find(folder => folder.parentId === copyFolder.id && folder.name === release.name)!
  assert(copySubfolder)
  const copy = imported.workspaces.find(workspace => workspace.folderId === copySubfolder.id)!
  assert.equal(copy.name, source.name)
  assert.notEqual(copy.sessions[0].id, source.sessions[0].id)
  assert.equal(copy.panes[0].session, copy.sessions[0].id)
  const importedGuest = await openFromLibrary(copy.id)
  await waitRole(importedGuest, 'anonymous')
  await waitRole(sourceGuest, 'admin')
  console.log('PASS Library folder file previews and imports a new tree with a name suffix and signed-out sessions')

  await openLibrary()
  await chooseNative('save', zipPath)
  await library.locator(`[data-ws-focus="manage:${source.id}"]`).click()
  await page.locator('#workspace-manage').getByRole('button', { name: 'Export…', exact: true }).click()
  await checkbox.check()
  await exportDialog.getByRole('button', { name: 'Choose save location…', exact: true }).click()
  await exportDialog.waitFor({ state: 'hidden' })
  const zip = unzipSync(await readFile(zipPath))
  const entry = Object.keys(zip).find(path => path.startsWith('screenshots/'))!
  assert(entry)
  assert.deepEqual(Buffer.from(zip[entry]), originalPng)
  await chooseNative('open', zipPath)
  await library.getByRole('button', { name: 'Import…', exact: true }).click()
  await preview.getByText('0 folders · 1 workspace · 1 pane · 1 session · 1 finding · 1 screenshot · 0 tags · 0 links', { exact: true }).waitFor()
  assert.equal(await destinationSelect.inputValue(), '')
  await destinationSelect.selectOption(destination.id)
  const importButton = preview.getByRole('button', { name: 'Import', exact: true })
  const beforeWrite = await state()
  const captureNames = await readdir(join(data, 'captures'))
  const tempState = join(data, 'state.json.tmp')
  await mkdir(tempState)
  try {
    await importButton.click()
    await preview.getByRole('alert').filter({ hasText: 'Nothing was added to the Library.' }).waitFor()
    assert.deepEqual(await state(), beforeWrite)
    assert.deepEqual(await readdir(join(data, 'captures')), captureNames)
  } finally { await rmdir(tempState) }
  await importButton.click()
  await preview.waitFor({ state: 'hidden' })
  const withFinding = await state()
  assert.equal(withFinding.workspaces.length, beforeWrite.workspaces.length + 1)
  assert.equal(withFinding.findings.length, beforeWrite.findings.length + 1)
  const zippedCopy = withFinding.workspaces.find(workspace => workspace.folderId === destination.id && workspace.name === source.name)!
  assert(zippedCopy)
  const copiedFinding = withFinding.findings.find(finding => finding.workspaceId === zippedCopy.id)!
  assert(copiedFinding.kind === 'element')
  assert.notEqual(copiedFinding.id, captured.id)
  assert.equal(copiedFinding.paneId, zippedCopy.panes[0].id)
  assert.equal(copiedFinding.note, captured.note)
  assert.equal(copiedFinding.sentAt, undefined)
  assert.equal(copiedFinding.archivedAt, undefined)
  assert.deepEqual(await readFile(join(data, 'captures', copiedFinding.screenshot)), originalPng)
  await openFromLibrary(zippedCopy.id)
  await page.locator(`#queue img[src$="${copiedFinding.screenshot}"]`).waitFor()
  await page.waitForFunction(filename => {
    const image = document.querySelector<HTMLImageElement>(`#queue img[src$="${filename}"]`)
    return image?.complete && image.naturalWidth > 0
  }, copiedFinding.screenshot)
  console.log('PASS opt-in workspace ZIP round-trips an unsent finding and its PNG in the Library')

  await openLibrary()
  await writeFile(unsupportedPath, JSON.stringify({ ...json, version: 2 }))
  const beforeError = await state()
  const stored = await readFile(join(data, 'state.json'), 'utf8')
  const captures = await readdir(join(data, 'captures'))
  await chooseNative('open', unsupportedPath)
  await library.getByRole('button', { name: 'Import…', exact: true }).click()
  const error = page.locator('#workspace-file-error')
  await error.getByRole('alert').filter({ hasText: 'Unsupported workspace file version 2. Supported version: 1.' }).waitFor()
  await error.getByText('Nothing was added to the Library.').waitFor()
  await screenshot('03-import-error')
  await error.getByRole('button', { name: 'Done', exact: true }).click()
  assert.deepEqual(await state(), beforeError)
  assert.equal(await readFile(join(data, 'state.json'), 'utf8'), stored)
  assert.deepEqual(await readdir(join(data, 'captures')), captures)
  console.log('PASS unsupported workspace file version explains the rejection and imports nothing')

  // Tags and links: export from one Library and import into a fresh one with its own tags.
  const taggedPath = join(f.taggedData, 'tagged-workspace.lookover')
  const pr = 'https://github.com/example-org/example-app/pull/12'
  const issue = 'https://linear.app/example/issue/ABC-123/fix-checkout-total'
  const stockUrl = `${base}/relocate?tab=stock`
  await relaunch(f.taggedData)
  await addPaneAt('Stock', stockUrl)
  await waitRole((await guestIds())[0], 'anonymous')
  await annotate(0, '#stock', 'Find the stock details again')
  const tagged = await state()
  const taggedWorkspace = tagged.workspaces.find(workspace => workspace.id === tagged.activeWorkspaceId)!
  const stockFinding = tagged.findings[0]
  assert.equal(stockFinding.kind === 'element' && stockFinding.url, stockUrl)
  // Tagging and link UIs have their own proofs; set up through the same shell API they use.
  await page.evaluate(async ({ workspace, pane, finding, colours, links }) => {
    await window.review.changeTags({ kind: 'create', text: 'severity:high', colour: colours[1], target: { kind: 'workspace', id: workspace } })
    await window.review.changeTags({ kind: 'create', text: 'severity:low', target: { kind: 'finding', id: finding } })
    await window.review.changeTags({ kind: 'create', text: 'severity:high', target: { kind: 'finding', id: finding } })
    await window.review.changeTags({ kind: 'create', text: 'flaky', colour: colours[4], target: { kind: 'pane', id: pane } })
    await window.review.changeTags({ kind: 'create', text: 'unused' })
    await window.review.changeLinks({ kind: 'add', findingId: finding, url: links[0] })
    await window.review.changeLinks({ kind: 'add', findingId: finding, url: links[1], label: 'Checkout issue' })
  }, { workspace: taggedWorkspace.id, pane: taggedWorkspace.panes[0].id, finding: stockFinding.id, colours: roleColours, links: [pr, issue] })
  const taggedState = await state()
  assert.deepEqual(tagNames(taggedState.tagRegistry, taggedState.findings[0].tags), ['severity:high', 'severity:low'])
  await openLibrary()
  await chooseNative('save', taggedPath)
  await library.locator(`[data-ws-focus="manage:${taggedWorkspace.id}"]`).click()
  await page.locator('#workspace-manage').getByRole('button', { name: 'Export…', exact: true }).click()
  await exportDialog.getByRole('checkbox', { name: 'Include findings and screenshots (1 finding)', exact: true }).check()
  await exportDialog.getByRole('button', { name: 'Choose save location…', exact: true }).click()
  await exportDialog.waitFor({ state: 'hidden' })
  const taggedText = new TextDecoder().decode(unzipSync(await readFile(taggedPath))['lookover.json'])
  const taggedJson = JSON.parse(taggedText)
  assert.deepEqual(taggedJson.tags, {
    namespaces: [{ name: 'severity', exclusive: false }],
    tags: [{ namespace: 'severity', name: 'high', colour: roleColours[1] }, { namespace: 'severity', name: 'low' }, { namespace: null, name: 'flaky', colour: roleColours[4] }]
  })
  assert.deepEqual(taggedJson.workspaces[0].tags, ['severity:high'])
  assert.deepEqual(taggedJson.workspaces[0].panes[0].tags, ['flaky'])
  assert.deepEqual(taggedJson.findings[0].tags, ['severity:high', 'severity:low'])
  assert.deepEqual(taggedJson.findings[0].links, [{ url: pr }, { url: issue, label: 'Checkout issue' }])
  assert.equal(taggedJson.findings[0].url, stockUrl)
  for (const local of [...taggedState.tagRegistry.tags, ...taggedState.tagRegistry.namespaces, ...taggedState.findings[0].links!].map(item => item.id))
    assert(!taggedText.includes(local), 'Tag and link IDs stay out of the file')
  assert(!taggedText.includes('unused'), 'Unused tags stay out of the file')

  await relaunch(f.freshData)
  await page.evaluate(colour => window.review.changeTags({ kind: 'createNamespace', name: 'Severity', exclusive: true, colour }), roleColours[2])
  await openLibrary()
  await chooseNative('open', taggedPath)
  await library.getByRole('button', { name: 'Import…', exact: true }).click()
  await preview.getByText('0 folders · 1 workspace · 1 pane · 1 session · 1 finding · 1 screenshot · 3 tags · 2 links', { exact: true }).waitFor()
  await preview.getByText('Existing items stay unchanged. If a name is already in use, Lookover adds a number. Tags merge with yours by name; 3 new tags will be added.', { exact: true }).waitFor()
  assert.deepEqual(await preview.getByRole('list', { name: 'Tags that will not be imported' }).getByRole('listitem').allTextContents(),
    [`Finding “Find the stock details again” in ${taggedWorkspace.name} loses Severity:low and keeps Severity:high.`])
  await screenshot('04-import-tags-preview')
  await preview.getByRole('button', { name: 'Import', exact: true }).click()
  await preview.waitFor({ state: 'hidden' })
  const fresh = await state()
  assert.deepEqual(fresh.tagRegistry.namespaces.map(({ name, exclusive, colour }) => ({ name, exclusive, colour })),
    [{ name: 'Severity', exclusive: true, colour: roleColours[2] }])
  assert.deepEqual(fresh.tagRegistry.tags.map(tag => [tagNames(fresh.tagRegistry, [tag.id])[0], tag.colour]),
    [['Severity:high', roleColours[1]], ['Severity:low', undefined], ['flaky', roleColours[4]]])
  const copied = fresh.workspaces.find(workspace => workspace.id !== fresh.activeWorkspaceId)!
  const copiedStock = fresh.findings.find(finding => finding.workspaceId === copied.id)!
  assert.deepEqual(tagNames(fresh.tagRegistry, copied.tags), ['Severity:high'])
  assert.deepEqual(tagNames(fresh.tagRegistry, copied.panes[0].tags), ['flaky'])
  assert.deepEqual(tagNames(fresh.tagRegistry, copiedStock.tags), ['Severity:high'])
  assert.deepEqual(copiedStock.links?.map(({ url, label }) => ({ url, label })), [{ url: pr, label: undefined }, { url: issue, label: 'Checkout issue' }])
  assert(copiedStock.links!.every(link => !taggedState.findings[0].links!.some(source => source.id === link.id)))
  assert.equal(copiedStock.kind === 'element' && copiedStock.url, stockUrl)

  await app.evaluate(({ shell }) => {
    const urls: string[] = []
    globalThis.lookoverOpened = urls
    shell.openExternal = async (url: string) => { urls.push(url) }
  })
  const freshGuest = await openFromLibrary(copied.id)
  await waitRole(freshGuest, 'anonymous')
  const card = page.locator(`#queue .finding[data-finding-id="${copiedStock.id}"]`)
  await card.waitFor()
  assert.deepEqual(await card.locator('.tag-chip').allTextContents(), ['Severity:high'])
  await card.getByRole('button', { name: 'example-org/example-app#12', exact: true }).click()
  const deadline = Date.now() + 5000
  while (!(await app.evaluate(() => globalThis.lookoverOpened))?.length && Date.now() < deadline) await delay(50)
  assert.deepEqual(await app.evaluate(() => globalThis.lookoverOpened), [pr])
  await card.getByRole('button', { name: 'Locate', exact: true }).click()
  await page.waitForFunction(() => Array.from(document.querySelectorAll('.locate-message')).some(node => node.textContent === 'Stock: Located exactly.'))
  console.log('PASS a tagged, linked workspace ZIP imports into a fresh Library: tags merge by name, a dropped exclusive value is listed, links open and Locate finds the element')
}
