import { describe, expect, test } from 'bun:test'
import { buildSelector, cssEscape, defaultSensitivePaths, findingsToSend, initialState, isSensitive, matchesFinding, nextRoleColour, pageUrl, prepareExport, redactSensitiveFinding, renderMarkdown, screenshotName } from '../src/shared/logic'
import { DEFAULT_WORKSPACE_ID, storedState } from '../src/shared/library'
import { roleColours, type ElementFinding, type GeneralFinding, type Pane } from '../src/shared/model'
import { chromeSchema, stateSchema } from '../src/shared/schema'

const { workspaces: _workspaces, folders: _folders, activeWorkspaceId: _active, liveWorkspaceIds: _live, ...legacyState } = initialState()

const finding = {
  kind: 'element', id: 'test', workspaceId: DEFAULT_WORKSPACE_ID, paneId: 'admin', role: 'Admin', url: 'http://localhost/settings', title: 'Settings',
  selector: '#save', tag: 'button', text: 'Save', attrs: { id: 'save', role: 'button' },
  bbox: { x: 1, y: 2, width: 50, height: 30 }, viewport: { width: 600, height: 800 },
  timestamp: '2026-12-04T00:00:00.000Z', note: 'Use clearer copy', screenshot: '01-admin-button.png'
} satisfies ElementFinding
describe('selectors', () => {
  test('uses nearest stable identifier with descendant path', () => {
    expect(buildSelector([{ tag: 'div', id: 'root', nth: 1 }, { tag: 'button', nth: 2 }])).toBe('#root > button:nth-of-type(2)')
    expect(buildSelector([{ tag: 'div', id: 'root', nth: 1 }, { tag: 'button', id: 'save', nth: 2 }])).toBe('#save')
  })
  test('escapes IDs and test identifiers', () => {
    expect(cssEscape('1:a.b')).toBe('\\31 \\:a\\.b')
    expect(cssEscape('-')).toBe('\\-')
    expect(buildSelector([{ tag: 'button', testId: 'save "now"', nth: 1 }])).toBe('[data-testid=save\\ \\"now\\"]')
  })
  test('falls back to full nth-of-type path', () => {
    expect(buildSelector([{ tag: 'html', nth: 1 }, { tag: 'body', nth: 1 }, { tag: 'p', nth: 3 }])).toBe('html:nth-of-type(1) > body:nth-of-type(1) > p:nth-of-type(3)')
  })
})
describe('sensitive paths', () => {
  test('matches segments case-insensitively, decoded and nested', () => {
    for (const path of ['/login', '/auth/LOGIN/callback', '/%6cogin', '/account/two-factor/enroll', '/recovery-codes'])
      expect(isSensitive(`https://example.test${path}`, defaultSensitivePaths)).toBe(true)
  })
  test('does not match substrings or query strings', () => {
    for (const path of ['/login-help', '/reports?returnTo=/login', '/blog/mfabulous'])
      expect(isSensitive(`https://example.test${path}`, defaultSensitivePaths)).toBe(false)
  })
  test('allows editable multi-segment entries and fails closed on malformed URLs', () => {
    expect(isSensitive('https://example.test/a/security/setup/step', ['/security/setup'])).toBe(true)
    expect(isSensitive('https://example.test/a/security', ['/security/setup'])).toBe(false)
    expect(isSensitive('not a URL', [])).toBe(true)
  })
  test('recovery container text, attributes and reset-token URLs never reach state or export', () => {
    const legacy = {
      ...finding, id: '7fb965d6-9ce0-48a0-afc6-89a5f08bc606',
      tag: 'div', selector: '#recovery-codes',
      url: 'https://example.test/recovery-codes?reset_token=SYNTHETIC-RESET-TOKEN#SYNTHETIC-FRAGMENT',
      text: 'SYNTHETIC-RECOVERY-CODE-ONE SYNTHETIC-RECOVERY-CODE-TWO',
      attrs: { 'aria-label': 'SYNTHETIC-ATTRIBUTE-SECRET' }, screenshot: 'skipped: sensitive path'
    } satisfies ElementFinding
    const minimal = redactSensitiveFinding(legacy)
    const state = stateSchema.parse({ ...initialState(), findings: [legacy] })
    expect(state.findings[0]).toEqual({ ...minimal, paneSnapshot: { id: 'admin', label: 'Admin', context: '' } })
    expect(minimal.url).toBe('https://example.test/recovery-codes')
    expect(Object.keys(minimal).sort()).toEqual([
      'kind', 'id', 'workspaceId', 'paneId', 'role', 'url', 'title', 'tag', 'selector', 'bbox',
      'viewport', 'timestamp', 'note', 'screenshot'
    ].sort())
    const exported = JSON.stringify({ findings: state.findings })
    const markdown = renderMarkdown([legacy], finding.timestamp)
    for (const output of [JSON.stringify(state), exported, markdown]) {
      for (const secret of ['SYNTHETIC-RECOVERY', 'SYNTHETIC-RESET', 'SYNTHETIC-FRAGMENT', 'SYNTHETIC-ATTRIBUTE'])
        expect(output).not.toContain(secret)
    }
    const rendered = JSON.parse(markdown.split('```json\n')[1].split('\n```')[0])
    expect(rendered).toEqual(minimal)
  })
})
describe('export rendering', () => {
  test('includes every captured field and the screenshot reference', () => {
    const output = renderMarkdown([finding], finding.timestamp)
    for (const value of ['Admin', 'http://localhost/settings', '#save', 'Use clearer copy', '01-admin-button.png', 'viewport', 'bbox', 'attrs', 'timestamp']) expect(output).toContain(value)
    const block = output.split('```json\n')[1].split('\n```')[0]
    expect(JSON.parse(block)).toEqual(finding)
  })
  test('keeps notes with code fences valid and sensitive skips explicit', () => {
    const output = renderMarkdown([{ ...finding, note: '```danger\n# heading', screenshot: 'skipped: sensitive path' }], finding.timestamp)
    expect(output.match(/```/g)?.length).toBe(2)
    expect(output).toContain('skipped: sensitive path')
    expect(JSON.parse(output.split('```json\n')[1].split('\n```')[0]).note).toBe('```danger\n# heading')
  })
  test('makes safe numbered screenshot names and rejects credential URLs', () => {
    expect(screenshotName({ ...finding, role: '../../Admin' }, 1)).toBe('02-admin-button.png')
    expect(() => pageUrl('https://user:secret@example.test')).toThrow()
    expect(() => pageUrl('file:///etc/passwd')).toThrow()
  })
})

describe('role colours', () => {
  test('assigns the first unused palette colour and wraps after all six', () => {
    expect(roleColours).toEqual(['#82bdff', '#ffb37a', '#c9b3ff', '#7fdcaa', '#ff9fc6', '#f2d675'])
    expect(nextRoleColour([])).toBe(roleColours[0])
    expect(nextRoleColour([roleColours[1], roleColours[0], roleColours[3]])).toBe(roleColours[2])
    expect(nextRoleColour([...roleColours])).toBe(roleColours[0])
    expect(nextRoleColour([...roleColours, roleColours[0]])).toBe(roleColours[1])
  })

  test('migrates missing colours in order while preserving explicit colours', () => {
    const legacy = Array.from({ length: 8 }, (_, index) => ({
      id: `pane-${index}`, label: `Pane ${index}`, startUrl: 'http://localhost/',
      ...(index === 1 ? { colour: roleColours[3] } : {})
    }))
    const state = stateSchema.parse({ ...legacyState, panes: legacy })
    expect(state.workspaces[0].sessions.map(session => session.colour)).toEqual([
      roleColours[0], roleColours[3], roleColours[1], roleColours[2],
      roleColours[4], roleColours[5], roleColours[0], roleColours[1]
    ])
    expect(state.panes.map(pane => pane.session)).toEqual(legacy.map(pane => pane.id))
    expect(() => stateSchema.parse({ ...legacyState, panes: [{ ...legacy[0], colour: '#000000' }] })).toThrow()
  })
})

test('nested legacy workspaces keep distinct partition keys and take names and colours from their first panes', () => {
  const initial = storedState(initialState())
  const [owner] = initial.workspaces
  const { sessions: _sessions, ...legacy } = owner
  const pane = { id: 'admin', label: 'Admin review', session: 'LegacyAdmin', startUrl: 'https://app.example.test/', colour: roleColours[3] }
  const loaded = stateSchema.parse({ ...initial, workspaces: [
    { ...legacy, panes: [pane, { ...pane, id: 'admin-copy', label: 'Reports', colour: roleColours[1] }] },
    { ...legacy, id: 'duplicate', panes: [{ ...pane, id: 'other-admin', label: 'Other admin', colour: roleColours[2] }] }
  ] })
  expect(loaded.workspaces.map(item => item.sessions)).toEqual([
    [{ id: 'LegacyAdmin', name: 'Admin review', colour: roleColours[3] }],
    [{ id: 'LegacyAdmin', name: 'Other admin', colour: roleColours[2] }]
  ])
  expect(loaded.workspaces.flatMap(item => item.panes.map(pane => pane.session))).toEqual(['LegacyAdmin', 'LegacyAdmin', 'LegacyAdmin'])
  expect(loaded.panes[0]).not.toHaveProperty('colour')
  const saved = storedState(loaded)
  expect(stateSchema.parse(saved)).toEqual(loaded)
  expect(() => stateSchema.parse({ ...saved, workspaces: [{ ...saved.workspaces[0], sessions: [] }, saved.workspaces[1]] })).toThrow()
})

describe('zen chrome state', () => {
  test('starts outside zen and migrates state without chrome', () => {
    const expected = { sidebarHidden: false, topBarHidden: false, toolbarsHidden: false, zen: false, keyboardShortcuts: false, workspaceShortcuts: false, workspaceChord: 'J', pickByLetter: false }
    expect(initialState().chrome).toEqual(expected)
    const { chrome: _chrome, ...legacy } = legacyState
    expect(stateSchema.parse(legacy).chrome).toEqual(expected)
  })

  test('migrates missing zen without changing existing chrome preferences', () => {
    const chrome = { sidebarHidden: true, topBarHidden: false, toolbarsHidden: true }
    const migrated = { ...initialState().chrome, ...chrome }
    expect(chromeSchema.parse(chrome)).toEqual(migrated)
    expect(stateSchema.parse({ ...initialState(), chrome }).chrome).toEqual(migrated)
  })

  test('round-trips zen on and off independently of other chrome preferences', () => {
    for (const zen of [true, false]) {
      const state = { ...initialState(), chrome: { ...initialState().chrome, topBarHidden: true, zen } }
      expect(chromeSchema.parse(state.chrome)).toEqual(state.chrome)
      expect(stateSchema.parse(JSON.parse(JSON.stringify(state)))).toEqual(state)
    }
  })

  test('rejects non-boolean zen values at chrome and stored-state boundaries', () => {
    for (const zen of [null, 'true', 'false', 0, 1, [], {}]) {
      const chrome = { ...initialState().chrome, zen }
      expect(() => chromeSchema.parse(chrome)).toThrow()
      expect(() => stateSchema.parse({ ...initialState(), chrome })).toThrow()
    }
  })
})

test('keyboard shortcuts default off in legacy profiles and persist when enabled', () => {
  const initial = initialState()
  const { keyboardShortcuts, ...legacyChrome } = initial.chrome
  expect(keyboardShortcuts).toBe(false)
  expect(stateSchema.parse({ ...initial, chrome: { ...legacyChrome, zen: true } }).chrome).toEqual({ ...initial.chrome, zen: true })
  const enabled = { ...initial, chrome: { ...initial.chrome, keyboardShortcuts: true } }
  expect(stateSchema.parse(JSON.parse(JSON.stringify(enabled)))).toEqual(enabled)
  expect(() => chromeSchema.parse({ keyboardShortcuts: 'true' })).toThrow()
})

test('workspace mode is a separate opt-in and preserves a supported chord', () => {
  const { workspaceShortcuts, workspaceChord, ...legacy } = initialState().chrome
  expect([workspaceShortcuts, workspaceChord]).toEqual([false, 'J'])
  expect(chromeSchema.parse({ ...legacy, keyboardShortcuts: true }).workspaceShortcuts).toBe(false)
  const enabled = { ...initialState(), chrome: { ...legacy, workspaceShortcuts: true, workspaceChord: 'Shift+L' } }
  expect(stateSchema.parse(JSON.parse(JSON.stringify(enabled)))).toEqual(enabled)
  expect(() => chromeSchema.parse({ workspaceChord: 'Shift+F' })).toThrow()
  expect(chromeSchema.parse(legacy).pickByLetter).toBe(false)
  expect(chromeSchema.parse({ ...enabled.chrome, pickByLetter: true }).pickByLetter).toBe(true)
})

test('defaults legacy profiles without panes to an empty split tree and rejects corrupt layout fields', () => {
  const { tiling, ...legacy } = legacyState
  expect(tiling).toEqual({ root: null, current: null, maximised: null })
  expect(stateSchema.parse(legacy)).toEqual(initialState())
  expect(() => stateSchema.parse({ ...legacy, layout: 'custom' })).toThrow()
  expect(() => stateSchema.parse({ ...legacy, focusPaneId: '../pane' })).toThrow()
})

describe('slice two export and migration', () => {
  const pane: Pane = { id: 'admin', label: 'Current admin', startUrl: 'http://localhost/', session: 'admin', width: 'fill', context: 'current context' }
  const general = { kind: 'general', id: 'general', workspaceId: DEFAULT_WORKSPACE_ID, note: 'General observation', timestamp: finding.timestamp } satisfies GeneralFinding

  test('migrates legacy panes and findings including sent time', () => {
    const { kind: _kind, workspaceId: _owner, ...oldFinding } = finding
    const exportedAt = '2026-12-04T01:00:00.000Z'
    const state = stateSchema.parse({
      panes: [{ id: 'admin', label: 'Admin', startUrl: 'http://localhost/' }],
      findings: [{ ...oldFinding, id: '7fb965d6-9ce0-48a0-afc6-89a5f08bc606', screenshot: '7fb965d6-9ce0-48a0-afc6-89a5f08bc606.png', exportedAt }],
      sensitivePaths: [], lastExport: null
    })
    expect(state.panes[0]).toEqual({ id: 'admin', label: 'Admin', startUrl: 'http://localhost/', session: 'admin', width: 'fill', context: '' })
    expect(state.workspaces[0].sessions).toEqual([{ id: 'admin', name: 'Admin', colour: roleColours[0] }])
    expect(state.findings[0]).toMatchObject({ kind: 'element', workspaceId: state.activeWorkspaceId, exportedAt,
      paneSnapshot: { id: 'admin', label: 'Admin', context: '', sessionName: 'Admin' } })
    expect(state.findings[0].archivedAt).toBeUndefined()
    expect(state.chrome).toEqual(initialState().chrome)
  })

  test('round-trips general notes without page data and writes absolute screenshot paths', () => {
    const valid = { ...general, id: '7fb965d6-9ce0-48a0-afc6-89a5f08bc606' }
    const state = stateSchema.parse({ ...initialState(), findings: [valid] })
    expect(state.findings).toEqual([valid])
    expect(() => stateSchema.parse({ ...initialState(), findings: [{ ...valid, url: 'http://localhost/' }] })).toThrow()
    const output = renderMarkdown([general, finding, { ...finding, screenshot: 'skipped: sensitive path' }], finding.timestamp, '/tmp/review/captures')
    expect(output).toContain('General observation')
    expect(output).toContain('/tmp/review/captures/01-admin-button.png')
    expect(output).toContain('Screenshot: skipped: sensitive path')
    expect(output).not.toContain('/tmp/review/captures/skipped:')
    const first = JSON.parse(output.split('```json\n')[1].split('\n```')[0])
    expect(first).toEqual(general)
    for (const field of ['url', 'selector', 'screenshot']) expect(first).not.toHaveProperty(field)
  })

  test('exports current pane context and session name and groups removed snapshots by both', () => {
    const snapshot = { id: 'admin', label: 'Old admin', context: 'old context', sessionName: 'Old session' }
    const first = { ...finding, paneSnapshot: snapshot }
    const second: GeneralFinding = { ...general, id: 'second', paneId: 'admin', paneSnapshot: snapshot }
    const third = { ...second, id: 'third', paneSnapshot: { ...snapshot, context: 'different context' } }
    const fourth = { ...second, id: 'fourth', paneSnapshot: { ...snapshot, sessionName: 'Renamed session' } }
    const owner = { ...initialState().workspaces[0], panes: [pane], sessions: [{ id: pane.session, name: 'Admin session', colour: roleColours[0] }] }
    const live = prepareExport([first, second], [owner], initialState().tagRegistry)
    expect(live.panes).toEqual([{ id: 'admin', label: 'Current admin', context: 'current context', sessionName: 'Admin session', findingIds: ['test', 'second'] }])
    expect(live.findings.every(record => !('paneSnapshot' in record))).toBe(true)
    const removed = prepareExport([first, second, third, fourth], [], initialState().tagRegistry)
    expect(removed.panes).toEqual([
      { ...snapshot, findingIds: ['test', 'second'] },
      { ...snapshot, context: 'different context', findingIds: ['third'] },
      { ...snapshot, sessionName: 'Renamed session', findingIds: ['fourth'] }
    ])
    expect(JSON.parse(JSON.stringify(removed)).panes).toEqual(removed.panes)
    const markdown = renderMarkdown(removed.findings, finding.timestamp, undefined, removed.panes)
    expect(markdown).toContain('## Panes')
    expect(markdown).toContain('## Findings')
    expect(JSON.parse(markdown.split('```json\n')[1].split('\n```')[0])).toEqual(removed.panes)
  })

  test('filters by pane, sent status, kind and case-insensitive searchable fields', () => {
    const all = { archive: 'active' as const, status: 'all' as const, kind: 'all' as const, query: '' }
    expect(matchesFinding(finding, { ...all, paneId: 'admin', status: 'unsent', kind: 'element', query: ' #SAVE ' })).toBe(true)
    for (const query of ['clearer', 'SAVE', 'localhost/settings']) expect(matchesFinding(finding, { ...all, query })).toBe(true)
    expect(matchesFinding(finding, { ...all, paneId: 'viewer' })).toBe(false)
    expect(matchesFinding(finding, { ...all, status: 'sent' })).toBe(false)
    expect(matchesFinding({ ...finding, exportedAt: finding.timestamp }, { ...all, status: 'sent' })).toBe(true)
    expect(matchesFinding({ ...finding, exportedAt: finding.timestamp }, { ...all, status: 'unsent' })).toBe(false)
    expect(matchesFinding(general, { ...all, kind: 'general', query: 'observation' })).toBe(true)
    expect(matchesFinding(general, { ...all, kind: 'element' })).toBe(false)
    expect(matchesFinding(general, { ...all, query: '#save' })).toBe(false)
  })
})

describe('archive', () => {
  const timestamp = '2026-12-04T02:00:00.000Z'
  const activeSent = { ...finding, id: 'active-sent', exportedAt: timestamp }
  const archivedUnsent = { ...finding, id: 'archived-unsent', archivedAt: timestamp }
  const archivedSent = { ...finding, id: 'archived-sent', exportedAt: timestamp, archivedAt: timestamp }
  const general: GeneralFinding = { kind: 'general', id: 'general', workspaceId: DEFAULT_WORKSPACE_ID, note: 'General observation', timestamp }
  const findings = [finding, activeSent, archivedUnsent, archivedSent, general]

  test('default sends include only unsent active findings of either kind', () => {
    expect(findingsToSend(findings).map(finding => finding.id)).toEqual(['test', 'general'])
    expect(findingsToSend(findings, []).map(finding => finding.id)).toEqual(['test', 'general'])
    expect(findingsToSend([activeSent, archivedUnsent, archivedSent])).toEqual([])
  })

  test('explicit sends can include archived sent or unsent findings and keep selection order', () => {
    expect(findingsToSend(findings, ['archived-sent', 'archived-unsent', 'test']).map(finding => finding.id))
      .toEqual(['archived-sent', 'archived-unsent', 'test'])
    expect(() => findingsToSend(findings, ['test', 'missing'])).toThrow('no longer exists')
  })

  test('archive view composes with status, kind, pane and text filters', () => {
    const filter = { archive: 'active' as const, status: 'all' as const, kind: 'all' as const, query: '' }
    expect(findings.filter(finding => matchesFinding(finding, filter)).map(finding => finding.id)).toEqual(['test', 'active-sent', 'general'])
    expect(findings.filter(finding => matchesFinding(finding, { ...filter, archive: 'archived' })).map(finding => finding.id))
      .toEqual(['archived-unsent', 'archived-sent'])
    expect(findings.filter(finding => matchesFinding(finding, { ...filter, archive: 'all' }))).toEqual(findings)
    expect(matchesFinding(archivedUnsent, { ...filter, archive: 'archived', status: 'unsent', kind: 'element', paneId: 'admin', query: '#SAVE' })).toBe(true)
    expect(matchesFinding(archivedSent, { ...filter, archive: 'archived', status: 'unsent' })).toBe(false)
    expect(matchesFinding({ ...general, archivedAt: timestamp }, { ...filter, archive: 'archived', kind: 'general' })).toBe(true)
  })

  test('archive timestamps survive state migration and sensitive redaction', () => {
    const sensitive = { ...archivedSent, id: '7fb965d6-9ce0-48a0-afc6-89a5f08bc606', url: 'http://localhost/login?token=SECRET', screenshot: 'skipped: sensitive path' }
    const general: GeneralFinding = { kind: 'general', id: '02a51b8a-0b88-4bdf-8f32-3937d2d2079c', workspaceId: DEFAULT_WORKSPACE_ID, note: 'Archived general', timestamp, archivedAt: timestamp }
    const state = stateSchema.parse({ ...initialState(), findings: [sensitive, general] })
    expect(state.findings.map(finding => finding.archivedAt)).toEqual([timestamp, timestamp])
    expect(JSON.stringify(state)).not.toContain('SECRET')
    expect(redactSensitiveFinding(sensitive).archivedAt).toBe(timestamp)
  })
})
