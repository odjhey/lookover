# Intent: live multi-role web review

## Product problem

Reviewers need to compare a live web app across roles without sharing one login session between panes. Findings should accumulate for a deliberate batch hand-off, rather than triggering code edits and hot reloads while the reviewer is still browsing. A separate desktop review window keeps browsing and implementation independent.

## Frame

- **Audience:** reviewers and coding agents working on web applications. No app accounts or cloud service are required.
- **Outcome:** one desktop window shows several live panes of the same web app, each logged in as a different role. The reviewer clicks elements in any pane, writes notes, and the notes queue up with role, URL, element context and a screenshot for deliberate hand-off by copy, export or an approved local connection.
- **Performance:** the app is panes plus a thin shell. No design canvas, no repo copies, no dev-server management, no built-in agent. Keep the renderer light.

## Boundaries

- The app never edits target code and never runs an agent. Output stays on this machine: clipboard text, files and explicitly approved loopback connections.
- No third-party code copied from Onlook or Agentation. Agentation is PolyForm Shield licensed; its output format may inspire ours, its code may not be used.
- No telemetry, no network calls except to the pages the reviewer opens.
- Remote creation and publishing require explicit maintainer authorization.

## Decisions already made

- Stack: Electron + TypeScript + electron-vite, Bun as package manager.
- Session isolation: a workspace owns a list of named browser sessions. A pane uses one persistent Chromium partition for its entire lifetime. Panes in the same session share cookies and site storage; separate sessions keep them isolated.
- Routine implementation choices stay within this document's scope. Maintainers decide remotes, data deletion and scope changes.

## Privacy constraints

- Review targets are HTTP(S) applications chosen by the reviewer. The app does not read pane sign-in fields or cookies. For Chromium HTTP authentication challenges only, the shell may take the reviewer’s input in a prompt and pass it straight to Chromium; it never prints, logs, retains, exports or sends those credentials to agents.
- Login, two-factor enrollment and recovery-code screens must not be captured. Sensitive-path filtering also excludes their element text and attributes.

HTTP authentication decision (2026-12-09, operator):

> feature request. basic auth popup not working

Show a guest-only prompt with pane and challenge identity, an unencrypted-HTTP warning, and retry or cancel. The app clears the fields immediately. Chromium only caches HTTP authentication in the browser session until the app quits.

## Assumptions

- Two to four panes cover real RBAC reviews.
- Copy and file export (Markdown + JSON + PNGs) remain available without connecting an agent.

## Unknowns

- Whether synced navigation (all panes follow one path) is worth its complexity. Deferred by the operator.
- How well selectors stay valid across deploys.

## Terminal acceptance (root)

Using a controlled test application: two panes are logged in as different roles at the same time, both logins survive an app restart, the reviewer annotates elements in both panes, and one exported batch contains both findings with correct role labels, URLs, selectors and screenshots, readable by a coding agent without the app running.

## First slice

1. **Panes and sessions:** add, rename and remove panes. Each has a label (role), a start URL and a persistent browser session. Pane setup survives restart. See [Named browser sessions](#named-browser-sessions) for the current session controls.
2. **Annotate:** toggle pick mode on a pane; hovering highlights elements; clicking captures the element without triggering the page's own click handler; the reviewer writes a note.
   Captured: pane label, page URL and title, a CSS selector, tag, trimmed text, a few identifying attributes (`id`, `data-testid`, `aria-label`, `name`, `role`, `href`), bounding box, viewport size, timestamp.
3. **Screenshot:** each annotation stores a PNG of the pane with the element outlined. Skipped, and recorded as skipped, when the page URL matches the sensitive-path list (default: login, MFA/two-factor, recovery paths; editable).
4. **Queue and export:** a side panel lists pending findings across panes; edit or delete before export. "Export batch" writes one folder with `findings.md`, `findings.json` and the PNGs, shows its path with a copy button, and marks those findings exported.

Deferred at the time: synced navigation, MCP endpoint, [re-locating findings after reload](#locating-findings).

## Second slice: review and hand-off

Reviewers need visible screenshots, quick copying, standalone notes, resizable and hideable panes, and less chrome.

Observed cause of the first item: the screenshot is taken automatically when an element is picked; the card said "Screenshot captured · Pending", where "Pending" meant "not exported yet", and the screenshot itself was never shown.

1. **Visible screenshots, clear status:** each finding card shows a thumbnail of its screenshot (click to view full size); the status reads "Not sent yet" / "Sent <time>" instead of "Pending". Skipped screenshots say why.
2. **Copy for agent:** one click copies all unsent findings (element findings and general notes) as Markdown to the clipboard, with absolute paths to their PNGs so a local agent can open them, and marks them sent. Under the hood it writes the same export folder as "Export batch", so the PNG paths stay valid. Each card also has a "Copy" that copies just that finding without changing its status.
3. **General notes:** add a note not tied to any page or element. It may optionally name a pane (role); it has no URL, selector or screenshot. It queues, copies and exports with the rest.
4. **Hide and resize panes:** hide a pane to a compact strip and restore it later without closing it or losing its session or page. Resize panes by dragging the gap between them; each pane also has width presets for responsive checks (e.g. 390 mobile, 768 tablet, 1280 desktop, fill). Hidden state and widths survive restart.
5. **Hide the chrome:** toggles, with keyboard shortcuts, to hide the findings sidebar, the app top bar, and the per-pane toolbars, so the panes get the whole window.
6. **Open links in a new pane:** right-clicking a link in a pane offers "Open in new pane", "Open in session", "Open here" and "Open in system browser". Links that would open a new window (`target=_blank`, `window.open`) open a new pane instead. Unless the reviewer picks another session, the new pane shares the source's session. It is labelled after the source (e.g. "Admin 2") and tiles beside it when there is room.
7. **Pane context:** each pane has editable free-text context (e.g. "Admin, MFA off, Example Org"), saved with the pane and shown on it. Copy for agent, per-card Copy and Export include it alongside the pane label and session name. Findings whose panes were removed use capture-time snapshots. The field hint says not to put passwords or secrets in it. Panes opened from links start with a copy of their source pane's context.
8. **Filter and select before sending:** the findings list filters by pane/role, status (not sent / sent / all), kind (element / general note) and free-text search over note, text, URL and selector. Each card has a checkbox; "Select all shown" and "Clear selection" act on the filtered list. With a selection, Copy for agent and Export batch act on the selected findings only and their buttons show the count; with no selection they act on all unsent findings, as before. Selecting an already-sent finding is allowed and re-sends it (its sent time updates). Filters and selection are view state and need not survive restart.

## Third slice: archive

After sending a review, reviewers can clear the working queue without losing findings.

1. **Archive:** findings and general notes can be archived from a card, from the current selection, or with "Archive all sent". Archiving hides them from the default list; it does not delete them, their screenshots or any export folder. Unsent findings can be archived too, but only on purpose (per card or in a selection, never by "Archive all sent").
2. **Archived view and restore:** a list filter shows Active (default), Archived or All. Archived cards show when they were archived and can be restored or deleted permanently; permanent delete also removes the finding's capture PNG, but never exported folders.
3. **Sending ignores the archive:** with no selection, Copy for agent and Export batch still take all unsent *active* findings. Archived findings are sent only if explicitly selected in the Archived or All view.
4. Archive state survives restart. Existing findings start active.

## Fourth slice: compact layout

Maximize screen space for opening several browsers, reviewing, adding notes and comparing.

Today the guest pages get about half the window. Target, measured as the summed guest-page area over the window content area at 1440×900 with two Fill panes: at least 0.68 with the findings rail open, at least 0.83 with it collapsed.

Visual reference: `docs/design/compact-layout/` (`a-default`, `b-three-roles-picking`, `c-zen`, each a static `.html`). Reference only: no markup copied into the renderer; page content inside the mocked panes is a stand-in. Where the mockups and this text disagree, this text wins. Existing colours stay.

**Part 1, rearrange only:**

1. **App bar (~38px)** replaces the header, view bar and status line. Left to right: app name; one chip per pane in its role colour (hidden panes as dashed chips, click to restore); "+ Pane"; the status message inline, truncated; Toolbars toggle; Findings toggle with the unsent count; a "more" menu holding Sensitive paths. No subtitle. On macOS the bar merges with the title bar (hidden-inset traffic lights; the bar is the window drag region, its controls are not).
2. **Pane toolbar (~36px)**, one row, replaces the heading row, URL row and context paragraph: role colour dot, label, context as truncated text (full text on hover), back/forward/reload icon buttons, flexible URL field, width preset, Pick, and a menu with Edit, Hide and Remove. In narrow panes (e.g. the 390 preset) context and forward move into the menu, and the URL field widens while focused. A 2px role-colour line sits above the page.
3. **Workspace:** 6px padding and gaps. Hidden panes no longer take a strip in the workspace; their app-bar chip is the way back. Their guests stay alive (offscreen, never `display:none`), as today.
4. **Findings rail (300px):** header (title, unsent count, "+ Note", collapse); "Copy for agent (n)" as the primary button plus Export; one search box with filter chips for archive, status, pane and kind instead of labelled selects; one selection line (count, Select shown, Clear, Archive selection, Archive all sent); compact cards (checkbox, role dot and label, tag, status on the right, note, one-line selector, small thumbnail on the right that opens full size, existing card actions in a compact form); last export as a one-line footer with Copy path. No long hint paragraph; its meaning moves to the Copy button's tooltip.
5. **Collapsed rail:** a 44px strip with expand, unsent count, "+ Note" and Copy for agent.

The role colour comes from the pane's session. The first unused palette colour is assigned to each new session, wrapping after all six are used. Changing a session colour updates all its panes.

**Part 2 (implemented):**

6. **Inline note (done):** after picking, the note box appears next to the picked element (in the shell, overlaid on the pane; nothing injected into the guest) instead of the modal. Cmd/Ctrl+Enter saves; "Keep without note" or Escape closes it and keeps the finding. The box flips/clamps within the pane, including at 390px.
7. **Zen mode (done):** hides the app bar, pane toolbars and rail so panes run edge to edge. Each pane keeps a small floating pill (role, Pick, menu). The corner controls show the unsent count, copy findings, open an overlay rail or exit zen. Enter from More. Escape exits when focus is in the shell, after dismissing any open transient UI; inside a page, Escape stays with the page. With keyboard shortcuts enabled, Cmd/Ctrl+Shift+Enter toggles zen from either surface. The zen preference persists independently of other chrome settings.
8. **Layout switch (superseded by the fifth slice):** Columns, Grid and Focus were CSS layouts that kept existing guests attached.

9. **Opt-in keyboard shortcuts (done; operator, 2026-12-04):**

   > btw, modal keeb shortcust i think should be opt in. probably shortcuts in general. so that its friendly to our usual testers/qa people that is not used to it.

   **More → Keyboard shortcuts** is off by default, including on existing profiles. When off, Lookover does not intercept Cmd/Ctrl+Shift+F/T/B/Enter. When on, these chords toggle findings, the app bar, pane toolbars and zen in the shell or a focused guest. Local controls keep their own keys, including Escape for Pick and note dismissal, Cmd/Ctrl+Enter to save a note, and arrow keys on focused separators. Every chrome action remains reachable by mouse.

Still deferred at the time: synced navigation, MCP endpoint, [re-locating findings after reload](#locating-findings).

## Fifth slice: tiling and workspace mode

Operator brief (2026-12-04):

> New slice for Lookover: tiling and workspace mode.

Decisions, verbatim:

> - Tiling is a split tree; Columns, Grid and Focus become presets in a Layout menu and replace the planned layout switch.
> - Workspace mode is entered with Cmd+J / Ctrl+J or F6, and left with Esc, Enter or the chord again (which also passes the chord to the page). The chord is rebindable. Intercept it with before-input-event, not a global shortcut.
> - The mode stays on until the reviewer leaves it.
> - A pane's width preset belongs to the pane: the page keeps that width inside a wider tile.
> - Minimum tile size 320 x 240; panes that do not fit are parked.

The operator previously said: "modal keeb shortcust i think should be opt in. probably shortcuts in general. so that its friendly to our usual testers/qa people that is not used to it." Workspace mode therefore has its own persisted setting, off by default, separate from Keyboard shortcuts. With workspace mode off, Cmd/Ctrl+J and F6 pass to the page. When enabled, the configured chord and F6 enter workspace mode; normal page-mode input and the independently opted-in chrome shortcuts are otherwise unchanged.

Build and review in order:

1. A saved split tree with mouse splits, drag-to-split or swap, separators, presets, maximise/restore, and pane parking. Migrate prior layouts and preserve pane order, guest widths, sessions and findings. Keep every live guest attached; change only position and size and keep inline notes next to their element.
2. Sticky workspace mode with the rebindable chord, mode badge, focus ring, hint bar, and key map and sheet. Clicking the page returns to it.
3. Go to any pane by letter, including parked panes.
4. Pick an element by letter, behind its own setting, off by default.

Part 1 was reviewed before parts 2–4 began. Chord recording offers the default and two alternatives (Cmd/Ctrl+Shift+L or Shift+Y) without taking the existing chrome shortcuts. Pick by letter labels common visible elements in the current page, then uses the same capture and sensitive-path rules as mouse Pick. The [tiling design](../design/tiling/) is the visual reference. Workspaces and their switcher, import/export, agent access and the icon are not in this slice.

2026-12-09, operator: “the layout behind” is sometimes in the way. Move **Restore layout** and its mini-map from the page overlay to the app bar (zen: corner controls).

## Sixth slice: workspaces

Operator decisions, verbatim:

> lets hold off on this thing where we keep creds, we build this last probably, agents could be the next one

> scenarios is a "usecase" of the subdirs or workspace right.we don't bake in scenarios perse

The [workspace design](../design/workspaces/) is the visual reference. Existing panes and findings become **My workspace** without changing the panes' sessions. Workspaces save their panes, context, URLs, bookmarks, split layout and parked panes. Nested folders organise workspaces. Click the workspace name to open the switcher and Library, or press Space in opt-in workspace mode.

Switching parks live panes. Up to 16 panes can stay live across all workspaces; nothing sleeps automatically to make room. Explicit sleep keeps pane setup, URL and login but loses the live page state. Duplicating a workspace or folder copies pane setup, layout and sessions without copying findings. The copied sessions share the source partitions and stay signed in. Deleting a workspace or sleeping its panes does not clear browser site data.

Folder overviews list their workspaces with pane and active/unsent findings counts. The findings rail and its existing Copy for agent and Export batch actions scope to the workspace or folder. Deleting a workspace removes its pane setup and saved links and closes its running panes. Keep its notes and screenshots under **Unfiled notes**, or permanently delete them. Site data and existing exports remain untouched.

Folders and workspaces are generic: there are no scenario steps, pass/fail results or progress model.

Status: implemented. See [local use](../local-use.md#workspaces-and-folders) and the [capability checklist](../capabilities.md#workspaces-and-folders) for operation and automated proof.

Operator request (2026-12-09):

> feature: workspace level desc/info, we could write directory of the projects and or available links etc

Each workspace has a reviewer-editable plain-text Info note, not a folder note. Workspace and folder duplicates carry it over. HTTP(S) links open in a new pane; local paths are inert. Batch hand-offs include info only for workspaces represented by the findings being sent. Approved agents can read workspace info in scope, never edit it.

## Seventh slice: agent access

Operator decisions, verbatim (2026-12-04):

> - Transport: **MCP plus a small `lookover` CLI** for scripts that speak neither. MCP server bound to 127.0.0.1 only, running only while Lookover runs.
> - Default permission at approval: **read and manage** (take, resolve with reply and link, archive with the "Ask me before an agent archives" switch available); read only selectable per agent.
> - Agents may **not create findings** in this release.
> - Scope: **the reviewer picks a workspace or folder when approving** an agent (default: the current workspace). The agent sees and acts only within that scope.

The first scope is read, write and an append-only audit of findings. Approved agents can list and fetch findings in scope with their approved capture context; manage permission adds take, release, resolve with reply and optional link, and archive. Only the reviewer can reopen, take back, restore or edit the reviewer's note. Reading an unsent finding moves it to Sent; the line is Not sent → Sent → Taken → Resolved, with archive separate. The audit records who, when, what, before and after; the reviewer can inspect a card's history or scoped activity.

Agents never get access to credentials or input values as fields, cookies, live site data, browser sessions or page control. Sensitive-path findings stay minimal. Agents cannot change the reviewer's note text. Copy and export remain available without connecting an agent.

> No masking anywhere; agents see what you see (typed values can show in pixels).

> Remember approvals across restarts instead (revocable in More › Agents)

Creating issues, dispatching work to a fleet and other follow-up work are agent work; Lookover only records what the agent reports back. Agent-created findings, credential storage and cloud services are out of scope.

Existing intent (operator, 2026-12-04):

> yeah, i think the first few features for agents is the management of our items, currently the only usecase i have is for agents to read my stuff and prolly create issues or send the items to my fleet etc. which i think is agent work. we just need to provide a clean interface to make the readwrite and audit of what happened  seamless

Status: implemented. See [local agent access](../local-use.md#agent-access) and the [capability checklist](../capabilities.md#agent-access). Findings, approval identity/permission/scope and archive preference persist. Disconnecting ends a session without forgetting the approval.

Setup feedback from the operator:

> hmmm, isnt this too complex. can't we just have a single button to copy and paste. im not sure which is which

**More → Agents** now remembers the client choice and has one **Copy setup** button. Each copy makes a fresh credential in the chosen client's format. Raw setup, the checkout CLI, and credential and archive options are under **Advanced**. First approval is where the reviewer chooses the scope and permission.

## Named browser sessions

The operator requested panes and links that can open in a chosen session. Sessions belong to one workspace; names and colours belong to the session rather than to individual panes. Duplicated workspaces copy those settings but share the original browser partitions.

- **+ Pane** joins an existing session or creates one; a new session's name defaults to the pane label. **Open copy in session** opens the current address beside the source pane in another or a new session, inheriting its context and viewport width. The source keeps its live page.
- A page link's **Open in session** submenu can open in an existing or a new session. A saved link can remember a session; when set, opening it creates a new pane in that session. Links without a session continue to open in a chosen or current pane.
- **Sessions…** shows each session's name, colour and pane count. Reviewers can rename or recolour a session. Remove is available only when no pane in the workspace uses it, including parked and sleeping panes. Removing it clears its cookies, storage and caches unless another workspace still references the partition. The confirmation explains which applies. The removal is saved before Chromium clears the partition, so a failed save never signs anyone out; a failed clear is reported. Saved links keep their addresses and lose the removed session assignment.
- On upgrade, each workspace gets one session per distinct stored partition. The first pane using that partition supplies the initial name and colour. Partition keys do not change. Exports, copies and scoped finding reads can show the session name, never the partition key or its browser data. Sensitive agent findings still omit pane context.

Lookover does not store target credentials. See [Local use](../local-use.md#browser-sessions).

## Locating findings

The operator asked to find a captured element again in its live pane after a reload, even if its selector has changed. **Locate** only looks in the finding's original pane in the open workspace. It uses the normal layout action to restore a parked pane. If origin, path or query differs, it offers to open the saved URL first. Fragments do not affect the comparison.

The isolated guest tries the saved selector before scoring alternatives. A unique, rendered element with the same tag is exact. When there is saved text and the normalized text similarity falls below 60%, it is likely instead. Fallback compares up to 500 same-tag elements and declines to guess when the set is larger. It awards 8 points for a matching ID or test ID, up to 4 for other identifying attributes (2 each), up to 5 for text similarity, and up to 2 for centre proximity within a quarter of the normalized viewport. A result needs at least 8 points and a 2.5-point lead. Position alone cannot break a tie. Text similarity is the overlap of distinct words after folding case and whitespace, divided by the average word count. The guest skips text entirely on sensitive paths and returns only the confidence and whether it skipped text, not live page data.

Locate scrolls and uses the Pick outline on exact and likely matches. The reviewer must click to navigate. Matching does not save or modify findings, screenshots, layout or history. Restoring a parked pane is the separate, saved layout action. Agents do not get Locate because it reads the live page.

## Tags

Raw (2026-12-09):

> Generic tags with namespaces. One tagging system for findings/notes, panes and workspaces (and later list items). Tags are either plain (`flaky`) or namespaced (`severity:high`, `env:staging`). A namespace can be marked exclusive (one value per item, like GitLab scoped labels): applying `severity:low` replaces `severity:high`. Define namespaces and tags once (with optional colour), apply by mouse from cards, pane menus and the Library; create on the fly while tagging. Filter and sort by tag in the findings rail and Library; include tags in Copy for agent, Export and agent reads (agents read tags; decide conservatively whether Read and manage agents may add or remove tags and say what you chose). Exclusivity is enforced in the shared domain logic, not only the UI. Renaming or deleting a tag or namespace updates every item that uses it, with confirmation.

Decisions:

- **One registry, IDs on items.** `state.json` holds one app-wide registry of namespaces (`{id, name, exclusive, colour?}`) and tags (`{id, namespaceId | null, name, colour?}`). Findings, panes and workspaces store tag IDs in an optional `tags` array, omitted when empty. A rename therefore changes nothing on items; a delete removes the ID from every item. Registry order is the order of chips, picker groups and namespace sorting. `src/shared/tags.ts` holds the rules, main applies every change through `review:tags`, and the stored-state schema rejects unknown IDs, duplicates and two values in an exclusive namespace.
- **Names.** Each part is trimmed and 1–40 characters long, and a name has one colon at most. Uniqueness ignores case: tag names within their namespace, namespace names across the app. Typing a known name in another case reuses the existing tag. Typing an unknown `namespace:value` creates a non-exclusive namespace; making it exclusive is a deliberate choice in the manager.
- **Exclusive conflicts are refused, not resolved.** Making a namespace exclusive while items hold two or more of its values would force Lookover to choose which value to drop, so it refuses and gives the count. Renaming into an existing name is refused rather than merged for the same reason. Delete confirmations carry the use count they showed, and a changed count is refused, so the reviewer never confirms stale numbers.
- **Colour.** A tag uses its own palette colour, otherwise its namespace's colour, otherwise a neutral chip. The palette is the session colour palette.
- **Agents read tags and cannot change them.** The request asked for a conservative choice for Read and manage agents. Tags are reviewer organisation, and an agent re-tagging findings would change what the reviewer filters and hands off without a history entry. Agents therefore get tag names in finding reads (`tags`, `paneTags`), in `get_workspace_info` and in `list_findings` queries, and no tool to change them, whatever their permission. Reversing this would mean adding audited tag tools under Manage.
- **No finding history for tags.** Tag changes do not append finding history events, matching reviewer note edits (`saveReviewerNote` adds no event). History stays the record of hand-off state and agent actions.
- **What carries tags.** Workspace duplicates copy workspace and pane tags, as they copy other setup. New panes and pane copies (**Open copy in session**, splits and link-opened copies) start untagged, because tags describe the reviewed pane rather than its copies. Archived findings can still be tagged.
- **View state.** The rail and Library tag filters (AND, with an "any value" option per namespace) and the rail namespace sort reset at restart, like the other findings filters. Hand-offs carry tag names, never IDs. There are no default keyboard shortcuts; everything works by mouse.

See [Local use](../local-use.md#tags).

## Links on notes

Operator request (relayed, verbatim):

> Links on notes. Reviewers can add any number of links to a finding or general note (for example the Linear or GitHub ticket created for it), with an optional label, and remove them. HTTP(S) only, no credentials in URLs. Show them on the card; clicking opens in the system browser by default (the existing right-click choices may apply). Recognise GitHub issue/PR and Linear issue URLs and show a short label such as `owner/repo#123` or `ABC-123` from the URL alone, with no network calls. Include links in Copy for agent, Export and agent reads. The existing agent resolve link stays as it is and is shown alongside.

Decisions:

- **Stored on the finding.** Element findings and general notes have an optional `links` array of `{id, url, label?}`, omitted when empty, so older state loads with no links. "Any number" is capped at 20 links per finding, URLs at 2,048 characters and labels at 120. `src/shared/links.ts` holds the rules and main applies every change through `review:links`. URLs must be HTTP(S) without a username or password; they are stored in normalised form, and labels have their whitespace collapsed. Adding a URL the finding already has is refused, because a second identical chip adds nothing.
- **Recognition is local.** Only `github.com` issue and pull request paths and `linear.app` issue paths get a short label (`owner/repo#123`, `ABC-123`). Other hosts, including GitHub Enterprise, show their host and a shortened path. Lookover never fetches a link to label it.
- **Opening goes through main.** A chip click sends the finding and link IDs to main, which re-validates the stored URL before `shell.openExternal` or the clipboard; the renderer never passes a URL to the OS. **Open in new pane** opens the link beside the finding's pane in that pane's session, so it shares the sign-in. It is unavailable when that pane is not open in the current workspace, because opening it elsewhere would pick a session the reviewer did not choose.
- **Card only.** Links are added and removed on the card, not in the note editor. They are not note text, can be changed on archived findings like tags, and stay one click away instead of behind a dialog.
- **The agent's link stays the agent's.** The resolution link keeps its data and confirm-before-open behaviour. It moves from the reply block into the link row as a dashed amber **Agent: …** chip, which the reviewer cannot remove. Agents read reviewer links in `get_finding` and `list_findings` and have no tool to change them, whatever their permission, for the same reason as tags: links are reviewer organisation. Reversing this would mean adding audited link tools under Manage.
- **No finding history for links.** Link changes do not append finding history events, following the tags convention, which matches reviewer note edits (`saveReviewerNote` adds no event).
- **Hand-off shape.** Copy, Copy for agent, Export JSON and agent reads carry `{url, label?, shortLabel?}`, never link IDs. Markdown lists them under `Links:` as `label (short label): URL`. Reviewer links are kept on sensitive-path findings, like the note.

See [Local use](../local-use.md#links-on-notes).

## Navigator

Operator request (relayed, verbatim):

> Tree navigator with larger cards. A navigator that shows workspace → panes → findings/notes as a tree (folders above workspaces), with counts, filtering by tag and status, and a larger detail card for the selected item: for a finding, the full note, screenshot, selector/text, tags, links, status and history; for a pane, its role, context, URL, tags and its findings. It complements the findings rail and Library; reuse their actions rather than duplicating behaviour. Mouse-first, keyboard optional, and it must never move, re-create or hide a live webview.

Decisions:

- **An overlay, like the Library drawer.** The Navigator is a modal dialog over the workspace area, opened from the app bar and the workspace switcher's footer. Panes stay where they are underneath, so no guest is moved, re-created or hidden, and closing it returns to the same pages.
- **One tree, built from state.** `src/shared/navigator.ts` builds folders → workspaces → panes → findings with counts from `state.json` alone, so a renderer change cannot make counts disagree with the data. **Workspace notes**, **Removed panes** and **Unfiled notes** appear only when they hold findings, so empty groups do not crowd large trees. Only expanded nodes are rendered; 50 workspaces with a few hundred findings build and render in a few milliseconds.
- **Same filters as the rail, wider tag reach.** Status uses the rail's stage predicate (`matchesStage`) and archive uses `matchesFinding`, so both views mean the same thing by "Sent" or "Archived". Tag conditions use the rail's AND rules, but a finding matches with its own tags plus its pane's and workspace's tags. In a tree, filtering by `env:staging` on a pane is expected to show what was found there; the rail keeps finding tags only. Reversing this means dropping the union in `navigatorTree`.
- **Reused actions.** The detail card calls the rail's own card controls (`findingControls`, shared screenshot viewer, agent status and history) and the Library's open, Info and Tags functions. No action has a second implementation.
- **Leaving the overlay.** **Go to pane** and **Locate** close the Navigator first, because both act on panes it covers. Locate runs from the finding's rail card, revealing it when the rail is hidden or filtered, so its messages and prompts appear where reviewers already see them. Removed panes have no Go to pane.
- **View state.** Filters, expansion and selection reset at restart, like the rail filters. The first open expands the current workspace and its folders and selects the workspace.
- **Keyboard optional.** Tree keys follow the ARIA tree pattern only while the tree has focus, and Escape closes the overlay. There is no global shortcut.
- **Link menus inside the overlay.** The link chip's right-click menu opens inside whichever dialog holds the chip, because a modal dialog makes popovers outside it inert.

See [Local use](../local-use.md#navigator).

## Finding threads

The reviewer and approved agents need a way to discuss a finding before resolution. History remains an audit log; discussion belongs to the finding. Lookover never starts or wakes an agent after an answer. The agent checks back.

- **One chronological list.** Each local entry has an ID, time, author snapshot and a `kind` of `comment`, `question` or `answer`. An optional `replyTo` points to an earlier entry in the same finding. Cards quote that entry rather than nesting it. Older findings have no thread field, and empty threads are not written.
- **One card layout.** The rail and Navigator place the thread below tags and links. The card shows the latest three entries plus unanswered questions and questions being edited, so newer comments do not bury a request. **Show all** reveals the rest. **Add comment** and **Reply** open the same composer at the bottom. Answer controls sit directly under their question. Both cards offer the same mouse actions.
- **A read fixes an answer in place.** Before `get_finding` returns an answer, main saves the first read time for that agent approval in the same state change as the finding read. List results, activity and hand-offs do not return the protocol's live answer entries or lock them. Until the first read the existing entry keeps its ID and time and records an edit time. After a read, only a new answer can change the decision. It points to the earlier answer with `supersedes`; no earlier answer is removed. Both changes append to history.
- **Choices and limits.** Single choice uses radios, multiple choice uses checkboxes, and yes/no supplies fixed Yes and No choices. Choice indices are stable because agents cannot edit the options. Other is a separate text value, and it can accompany checked options for multiple choice. Only single choice can recommend an option, and a recommendation is never preselected. At 200 entries the thread refuses new entries without dropping old ones; an unread answer can still change in place. The shared schemas trim and bound text, and main enforces references and the thread size.
- **Scope and waiting.** Comments and questions reuse the finding read scope and the existing Manage and Pause checks. They do not require a claim or change its stage. Badge counts apply to active findings in the rail scope, not individual questions, and ignore other rail filters. Archived discussions remain readable. The per-approval unread filter checks all retained answers, including superseded ones an agent has not read.
- **Two kinds of sharing.** Finding hand-offs use author names, answer labels and numbered thread references, not local thread IDs or read receipts. Markdown keeps the conversation in its plain-text JSON block. Thread prose and markup stay literal and are kept on sensitive paths, like the finding note. Version 1 `.lookover` files do not take threads, history or agent data; imported findings start unsent and have no conversation.

See [Local use](../local-use.md#finding-threads).

## Workspace files

The operator asked for Postman-style sharing: one file that a reviewer can send to a peer, containing a workspace or a folder tree with pane setup, layout, saved links and Info. Session names and colours carry over, but browser partitions and logins never do. Findings and screenshots are optional and off by default. Reviewer-written text is exported as written; Lookover does not scan it for secrets.

Import previews the contents and destination before making changes. It always creates separate, closed workspaces and new sessions. Name clashes add a numeric suffix. It never opens guests or merges with an existing workspace. Findings come in unsent and keep their archive flag.

The [file format](../workspace-file.md) uses strict per-version schemas. Version 1 was extended with tags and finding links before its first release, so it remains version 1. After a version ships, new fields or meanings require a new version and explicit parser support. Unsupported versions fail before anything is imported.

Tags travel by name, not by ID, because IDs are local to one Library. A file defines only the tags its items use, so exporting one workspace does not publish the whole registry. Import merges by name, ignoring case, and never changes an existing tag's colour or exclusivity: the receiving reviewer's registry wins. When a local exclusive namespace conflicts with the file, the item keeps the file's first value and the preview lists every dropped tag, because a silent drop would lose reviewer data without notice. Finding links travel as reviewer links and pass the same checks as **Add link…**; the agent's resolve link is agent state and stays out.

Page addresses are written as stored. An earlier draft removed queries and fragments from saved links and finding URLs, but that broke Locate on imported findings and dropped addresses reviewers had saved on purpose. Findings on sensitive paths are already reduced when they are captured, and the export dialog says that page addresses are exported as written.

## Backlog (not scheduled)

Raw (2026-12-04):

> timing and keyboard driven modal vim like navigation of a workspace. workspace grouping where we can gather pages/links etc. and create workspace subdirs to organize works/scenarios and notes. usueful for the manual parts of the testing. and then import export ala postman type of work

("timing" means "tiling", operator correction.)

Interpretation, to be confirmed before building:

- **Workspaces:** see the [sixth slice](#sixth-slice-workspaces); no longer backlog.
- **Import/export (Postman-style):** see [Workspace files](#workspace-files); no longer backlog.

Raw (2026-12-04):

> lets add a backlog if we need to rearchitect our dirs code management. we want to atleast have a central interface/domain and the intent is we can easily rewrite the parts as long as we have this interface. also good place to make our app easily pluggable/modifiable by maintaining sane seams/ports etc. so as long as a tool/library meets a list of items we can easily create a swap for it. maintain a capability list as well.

- **Core domain with ports (re-architecture):** a central domain (panes, sessions, findings, notes, exports, workspaces) with no Electron or UI imports, reached only through named ports. Each port lists the capabilities an implementation must provide, so a part can be rewritten or swapped (for example the browser engine, capture, storage, clipboard, export format, picker) by writing a new adapter that meets that list and passes the same contract tests. Candidate ports to validate: browser surface (create/park/resize a pane, isolated and shared sessions, navigation, new-window handling), element picker, page capture, state store, capture store, clipboard, export writer, app shell/IPC. The directory layout follows the seams (`domain/`, `ports/`, `adapters/<tech>/`, `app/`).
- **Capability list:** [docs/capabilities.md](../capabilities.md) now exists as the first step of the core-domain work above. It maps current behavior to its implementation, candidate port and automated proof, and is the checklist a replacement adapter must meet.

## Maintained area

One app area, maintained with this product contract. Entry points are listed in `AGENTS.md`.
