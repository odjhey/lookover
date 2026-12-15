# Local use

Run `bun install`, then `bun run dev`. Choose **+ Pane**, enter a role label and an HTTP(S) start URL, then pick a session. Sign in directly inside the pane. Editing a start URL navigates that pane; ordinary navigation does not replace its saved start URL. Removing a pane keeps its session and findings.

An HTTP authentication challenge (such as Basic auth) opens an **HTTP authentication** dialog naming the pane, server or proxy, host and port, scheme, and realm. Check the destination before signing in. Plain HTTP sends credentials unencrypted; HTTPS on the page does not by itself secure the proxy connection. **Cancel** or Escape dismisses the challenge, and the server can show its 401 response. If the server rejects the credentials, the prompt returns with a retry message. Prompts are shown one at a time; navigating, closing a pane or sleeping its workspace cancels its open and queued challenges.

Lookover passes the entered credentials straight to Chromium, clears both fields immediately, and does not retain, log, export or give them to agents. Chromium can reuse successful HTTP auth from its in-memory cache for the rest of the app run. A pane that shares the partition also shares this cache; an independent pane does not. Quitting and restarting clears HTTP auth even though the partition's cookies and site storage persist.

If an address cannot load, Lookover names the pane and reports a short error in the app bar (or zen status) without replacing Chromium’s error page. An interrupted load, such as when you enter another address before the first one finishes, does not show an error.

Toggle **Pick** in a pane toolbar, hover to see the orange outline, then click. The click is intercepted before page handlers. Escape cancels picking. A finding and its screenshot are saved immediately, and a shell-owned note box opens beside the element, flipping or clamping inside the visible pane, including at 390px. While the note is open, it follows the same element as the pane resizes or scrolls; the saved screenshot and element geometry still describe the original capture. **Save note** or **Cmd/Ctrl+Enter** saves the note. **Keep without note** or **Escape** closes the box and keeps the already-saved finding. Navigating, hiding or removing its pane closes the draft without saving it. Card **Edit note** still opens a dialog. Each captured PNG has a small thumbnail on the right of its card; click it to inspect the full-size image. Skipped screenshots explain why. Cards say **Not sent yet** or **Sent <time>**: this is the local hand-off status, not screenshot progress. Edit or delete unsent notes before handing them off.

While a screenshot is being captured, wheel, touch-scroll and keyboard input are blocked until capture finishes. If the page moves or resizes programmatically, capture is rejected; pick the element again. In-page navigation also cancels pick mode.

## Find an element again

Click **Locate** on an element finding to look in the pane where you captured it. Locate restores a parked pane without reloading it and saves the restored layout as usual. If the pane was removed or belongs to another workspace, Locate is unavailable. General notes have no Locate button.

If the pane's origin, path or query differs from the finding's URL, choose **Open finding URL in this pane** to navigate and locate after loading, or **Cancel** to stay put. A different `#fragment` does not require navigation. Sensitive findings use their saved URL, which has no query or fragment.

- **Located exactly:** the saved selector points to one element with the saved tag.
- **Likely match:** the selector still works but the text changed substantially, or one same-tag element scored well ahead of the others.
- **Not found on this page:** no match was strong enough, or several candidates were too close. The pane does not scroll or outline anything.

Exact and likely matches scroll into view with the orange Pick outline. A page click, Escape, navigation or the next Locate clears it. Matching creates no finding, screenshot or activity entry and does not change saved state. The only saved change is the normal layout restore if the pane was parked.

The status says when Locate skips text on a sensitive path. Locate is a reviewer action only. Agents cannot read or control the live page.

## General notes and pane context

**+ Note**, available in either the expanded or collapsed findings rail, creates a standalone note, optionally associated with a pane/role. General notes never collect a page URL, selector, screenshot or other page data. They queue and copy/export alongside element findings.

Each pane has editable **Context** in its **Edit** dialog, shown as truncated toolbar text with its full value on hover. In a narrow pane, the full text is available in the pane menu. Use it for reviewer-supplied facts such as the test identity, organization and feature settings; do not put passwords or secrets in it. Copies and exports include a **Panes** section with the referenced panes' current labels, contexts and session names. Removed panes use capture-time snapshots. Separate snapshots are kept when fields differ, with `findingIds` identifying which findings go with each snapshot.

## Workspaces and folders

Existing panes, layout and findings move into **My workspace** on upgrade. The migration leaves pane IDs and Chromium partitions unchanged. Click the workspace name in the app bar to search by name, folder or saved link, then choose an item. In opt-in Workspace mode, Space opens the same switcher. In page mode, Space still goes to the page.

Choose **Open Library** to create or organise workspaces and nested folders. A workspace's **⋯** menu opens, renames, duplicates, moves, sleeps or deletes it, and opens its **Info…**, **Sessions…** and [**Tags…**](#tags) dialogs. Drag a workspace onto a folder to move it, or use **Move to folder**. Add a nested folder from the parent folder's menu and name it inline. Click a folder name for its overview, including workspaces in subfolders and their pane, active finding and unsent finding counts. **Duplicate folder** copies the full subtree.

**Info…** in the workspace-name menu opens the current workspace's note. Right-click a workspace in the switcher or use its Library menu to open another workspace's note. Use **Edit info** for project directories, repositories, environments and links (up to 10,000 characters). **ⓘ** marks a workspace with info. Notes are plain text: HTTP(S) links open in a new pane with its own session, and file URLs and local paths stay inert. Keep passwords and other secrets out of workspace info; it is included in batch hand-offs and visible to approved agents in scope.

Use saved links to bookmark non-sensitive pages. Bookmarks omit query parameters and fragments. By default, a link opens in the current pane or a pane you choose. To always open it in a new pane in a particular session, open its **⋯** menu in the Library, pick a session and click **Save link session**. Choose **No session** to restore the default.

A switch parks the old workspace's guests offscreen. They stay live, with the same page state, until you explicitly put them to sleep or quit. There is no limit on how many *saved* workspaces you can have; the one-window budget is **16 live panes total**, including parked panes in other workspaces. If an opening would exceed the budget, choose which workspace or workspaces to sleep. You can also sleep a background workspace from its menu. Sleep closes its webviews, so unsaved form input and scroll position are lost, but site data and setup stay. Waking reopens the last safe page where available and otherwise uses the saved start URL. On relaunch only the selected workspace starts live.

Deleting a workspace removes its pane setup, saved links and info and closes its guests, but never clears Chromium site data. **Keep them** retains its findings and screenshots under **Unfiled notes**, with their sent and archive status. **Delete them too** permanently removes the findings and their local captures. Neither choice changes previous exports.

The **Findings scope** selector switches between a workspace, a folder and its subfolders, all workspaces, or Unfiled notes. The folder overview also has **View folder findings**. Folder and all-workspaces views group cards by workspace. Changing scope clears the selection. New notes always belong to the open workspace. Copy for agent, Export, and Archive sent respect the chosen scope even when filters hide some of its findings. The hand-off identifies its scope in the output.

## Navigator

Click **Navigator** in the app bar, or in the footer of the workspace-name menu, to see every folder, workspace, pane and finding in one tree. It covers the panes until you close it with **×**, Escape or a click outside it. Your pages stay live behind it, on the same document and scroll position.

Each workspace lists its panes with their findings. **Workspace notes** holds general notes written without a pane, and **Removed panes** holds findings whose pane is gone, under the pane's saved label. **Unfiled notes** at the root holds findings kept from deleted workspaces. The number beside each item counts the findings under it that match the filters. Click an item's arrow, or double-click the item, to expand or collapse it. Expansion, selection and filters reset when Lookover restarts.

**Filters.** Choose Active, Archived or both, and a status (Unsent, Sent, Taken or Resolved). **Filter by tag** works like the findings rail: a finding must match every condition. In the Navigator a finding also carries its pane's and workspace's tags, so filtering by a pane or workspace tag shows the findings under it. Items with no matching findings are hidden while a filter is on.

**Details.** Click an item to see it on the right:

- A finding shows its full note, a large screenshot (click it for full size), page title, URL, selector, text, attributes, tags, links, status, thread, agent replies and history. Findings on sensitive paths show none of the page text, attributes or screenshot. Use the same actions as the rail card, including replying in the thread and answering questions.
- A pane shows its session and colour, context, start URL, current URL when it is running, tags and its findings. Click a finding in the list to select it.
- A workspace or folder shows its info, tags and finding counts, with **Open workspace**, **View findings**, **Info…** and **Tags…**.

**Go to pane** closes the Navigator and brings the pane into the layout, opening its workspace first if needed. **Locate** closes the Navigator, shows the finding's card in the findings rail and locates the element there.

With the tree focused, the arrow keys move and expand, Home and End jump to the first and last item, and Enter selects. There is no shortcut to open the Navigator.

## Workspace files

Open the **Library** and choose **⋯ → Export…** next to a workspace or folder. The file includes pane setup, start URLs, layout, parked panes, saved links, workspace Info, workspace and pane tags, and session names and colours. Exporting a folder also includes its subfolders and workspaces. Leave **Include findings and screenshots** unchecked for a plain JSON `.lookover` file. Check it to include findings, including archived ones, with their tags and links, and available captures in a ZIP with the same extension. Sensitive-path findings have no screenshot or element text and attributes. Page addresses are written as stored, including queries and fragments, so an imported finding can still be located. Tags are written by name, and the file defines only the tags its items use. Workspace file export does not mark anything Sent.

The app never includes finding threads, logins, partition keys, cookies, site storage, HTTP authentication, wake URLs, agent state, finding history or app-managed file paths. Pane context, workspace Info and notes are exported as written. Review those fields, page addresses and any included screenshots before sharing.

To import, choose **Import…** in the Library toolbar, or **Import into this folder…** from a folder's menu. Pick a file, check the preview, choose the destination folder and click **Import**. The preview counts tags and links with the other contents. Nothing is added until you confirm. Imported folders and workspaces are new copies; a name already in use gets a suffix such as ` 2`. Workspaces stay closed until you open them, and their sessions start signed out. Imported findings start unsent, with no thread, and keep their active or archived status.

Imported tags merge with yours by name, ignoring case. Your existing tags and namespaces keep their colours and exclusivity; missing ones are added with the file's settings. If one of your namespaces is exclusive and an imported item has more than one of its values, the item keeps the first one. The preview lists each tag that will not be imported, under **Not imported**, with the item that loses it.

An unreadable file, invalid content or an unsupported version adds nothing to the Library. For an unsupported version, Lookover names the file's version and the supported version. See the [workspace file format](workspace-file.md) for the fields and limits.

## Browser sessions

In **+ Pane**, pick an existing session to share its sign-in and site data. Choose **New session** to start signed out. Leave the new session name blank to use the pane label. A workspace or folder duplicate copies its session names and colours and shares the original Chromium partitions, so logins carry over. Lookover does not save passwords.

A pane's session never changes. To open its current page under another login, open the pane's **⋯ → Open copy in session** menu and choose another session or **New session…**. The copy inherits the pane context and viewport width. It tiles beside the original when there is room; the original stays live.

Click the workspace name and choose **Sessions…**, or use a workspace's **⋯** menu in the Library. The dialog lists session names, colours and pane counts, including parked or sleeping panes. Use **Edit** to rename or recolour a session. All its panes update colour without reloading.

Close all panes that use a session in that workspace before choosing **Remove…**. The confirmation says whether Lookover will clear its cookies, site storage and caches (including HTTP auth), or leave the data alone because the same partition is still used by another workspace. Saved links to the removed session keep their addresses and return to **No session**.

On upgrade, existing pane partitions and sign-ins stay intact. The first pane in each existing partition supplies its new session's name and colour.

## Tags

Tags label findings, panes and workspaces. A tag is plain, such as `flaky`, or belongs to a namespace, such as `severity:high` or `env:staging`. There is one set of tags for the whole app, shared by every workspace.

**Apply tags.** Click **Tags…** on a finding card, choose **Tags…** in a pane's **⋯** menu, or open a workspace's **⋯** menu in the Library and choose **Tags…**. Tick or untick tags in the picker, or type to search. If no tag matches what you typed, click **Create “…”** or press Enter to create it and apply it. Typing `namespace:value` with a new namespace creates that namespace too; it starts out non-exclusive. Names are trimmed, each part can be up to 40 characters, and a name may contain one colon at most. Names are unique regardless of case, so typing `Severity:HIGH` reuses `severity:high`.

**Define tags.** Click **Tags…** next to **Filter by tag** in the findings rail or in the Library. The Tags manager lists namespaces and their values in definition order, with how often each is used. Use **New tag…** and **New namespace…** to define tags ahead of time. Use **Edit…** to rename a tag or namespace, give it a colour, or make a namespace exclusive. A tag without its own colour uses its namespace's colour.

**Exclusive namespaces.** Each item can have only one value in an exclusive namespace, like GitLab scoped labels. Applying `severity:low` to a finding that has `severity:high` replaces it. Lookover refuses to make a namespace exclusive while any item has two or more of its values, and says how many items need fixing first. The rule is enforced in the app's shared logic, not only in the picker.

**Rename and delete.** Renaming updates every finding, pane and workspace that uses the tag, because items store the tag, not its name. Lookover refuses to rename a tag to a name that already exists; it does not merge tags. **Delete…** asks for confirmation and gives the number of findings, panes and workspaces that will lose the tag. Deleting a namespace deletes all its values. Tag changes are not added to a finding's history, just as note edits are not.

**Where tags appear.** Finding cards show their tags. A pane's toolbar shows up to two tags, then `+N`, and its **⋯** menu shows them all; narrow panes and zen hide the toolbar tags. Library rows show the first tag, then `+N`. New panes and pane copies start untagged. Duplicating a workspace copies its workspace and pane tags.

**Filter and sort.** **Filter by tag** in the findings rail shows findings that have every tag you tick. A namespace's **any** option, such as `severity: any`, matches any of its values. Remove a condition with its chip under the filters. **Sort by** a namespace orders findings by that namespace's values in the order they are defined, with findings that have none of its values last. The Library has the same **Filter by tag**. Tag filters and sorting reset when Lookover restarts.

**Hand-offs and agents.** Card **Copy**, **Copy for agent** and **Export** include tag names: a `Tags:` line and a `tags` field per finding, pane tags in the **Panes** section, and workspace tags in the workspace info block. Approved agents can read the same tag names and search them with `list_findings`, but cannot add, remove, rename or delete tags, even with **Read and manage**.

## Links on notes

Attach the pull request, issue or document a finding relates to. Click **Add link…** on an element or general finding card, paste an `http://` or `https://` URL, and optionally give it a label. A finding can have up to 20 links; a URL can be up to 2,048 characters and a label up to 120. Lookover refuses other schemes, URLs with a username or password in them, and a URL the finding already has.

**Chips.** Each link shows as a chip on the card. The chip shows your label if you gave one. Otherwise GitHub issue and pull request URLs on `github.com` show as `owner/repo#123` and Linear issue URLs show as `ABC-123`; Lookover recognises these from the URL alone, without contacting the services. Any other link shows its host and a shortened path. Hover a chip to see the full URL. Click **×** on a chip to remove it; there is no confirmation. Adding or removing a link is not added to the finding's history, just as tag and note edits are not.

**Open a link.** Click a chip to open it in your system browser. Right-click it for **Open in system browser**, **Open in new pane** and **Copy link**. **Open in new pane** opens the link next to the finding's pane, in that pane's session, so it shares the pane's sign-ins. It is unavailable, with the reason shown, when the finding has no pane, its pane was removed, or the pane belongs to another workspace; open that workspace first.

**Agent links.** When an agent resolves a finding with a link, it appears among the chips as **Agent: …** with a dashed amber outline. Clicking it asks before opening it in your system browser. You cannot remove it, and agents cannot add, change or remove your links.

**Hand-offs and agents.** Card **Copy**, **Copy for agent** and Markdown **Export** list each finding's links under `Links:` with the label or short label and the URL. JSON exports, `get_finding`, `list_findings` and the CLI's `show` and `list` include a `links` array of `{url, label?, shortLabel?}`. Link IDs are never included.

## Finding threads

Use **Add comment** on any finding card, including a general note. Use **Reply** on an entry to quote it. The thread shows the author and time, with recent entries and any unanswered questions visible. Click **Show all** for older entries. Comments are plain text. Lookover does not open links in them.

Agents with **Read and manage** can comment and ask questions without taking the finding. Pick an option or type an answer, then click **Post answer**. An agent can mark one single-choice option **Recommended**. Every choice question, including yes/no, offers **Other…**; on a multiple-choice question you can select both options and Other. **Change answer** edits your answer in place until any approved agent reads it through `get_finding` or `lookover show`. After that, your change becomes a new answer and the earlier one stays marked **Superseded**. Posting or changing an answer adds a history entry. It does not launch or wake an agent.

**Waiting on you** marks a finding with an unanswered question. The app bar counts active findings with questions in the selected scope. Turn on **Needs my answer** in the rail to show only those findings. Archiving drops a finding from the count but keeps its thread. Agent comments and questions show in the activity list.

Card **Copy**, **Copy for agent** and findings **Export** include the conversation with options, explanations and all retained answers. Workspace `.lookover` files do not. Thread text stays in the finding even on sensitive paths, so keep credentials and other secrets out of it.

Text is trimmed. Comments, text answers and Other allow up to 4,000 characters; questions allow 2,000. Supply 2–10 options for single or multiple choice. Option labels allow 120 characters and explanations allow 280. Every finding has room for 200 thread entries. Nothing is dropped to make room.

## Pane layout and chrome

The app bar combines the workspace switcher, pane chips, **+ Pane**, inline status, **Layout**, **Toolbars**, **Findings**, and **More app options**. Its More menu contains **Sensitive paths** and the top-bar toggle. On macOS this bar shares the native hidden-inset title bar; its blank space drags the window, while controls do not.

Use the **Layout** menu to split, move, swap, equalise, park, or maximise the current pane (outlined in its session colour). The pane's own menu also offers those actions, plus **Edit** and **Remove**. A split can take a new pane in a session you choose, a copy that opens the source's saved start URL and shares its login, or a parked pane. Drag from a pane's toolbar to another tile: drop on an edge to split or in the middle to swap. A split is refused if either tile would be smaller than 320 × 240 CSS pixels. To make more room, park a neighbour or maximise the pane first.

Drag a separator to resize the tiles on either side. When a separator has focus, its arrow keys resize in 10px steps (50px with Shift). A pane's **390**, **768**, **1280**, or **Fill** selection controls its page, not the outer tile. A fixed-width page has gutters in a wider tile and scrolls horizontally inside a narrower one.

The **Columns**, **Grid**, and **Focus** presets are in **Layout**. Columns arranges the panes side by side, Grid uses two columns, and Focus arranges them in columns and maximises the current one. Click **Restore layout** just before **Layout** to bring back the split tree. Narrow windows show only its mini-map icon; in zen it sits with the corner controls. Parked panes have dashed chips with a small pane icon. Hover for the parked status or click the chip to restore the pane. You can also use **Layout → Go to pane…**. A pane that no longer fits can reappear when the window grows or you choose a roomier layout. If a manually parked pane cannot be added alongside the visible panes, it takes over the current tile.

Each workspace retains its split tree, separator sizes, pane widths, current pane, and parking. Existing layouts and hidden panes migrate automatically. Layout and parking never reload a live guest. Ordinary navigation does not change the saved start URL.

The session colour appears in each of its panes' app-bar chips, page edges and finding markers. The palette, in order, is blue `#82bdff`, orange `#ffb37a`, violet `#c9b3ff`, green `#7fdcaa`, pink `#ff9fc6`, yellow `#f2d675`. New sessions take the first unused colour, wrapping after all six. Workspace files retain session colours; findings batch exports do not include them. Removed or unassociated panes use a neutral finding marker.

**Findings** collapses the 300px rail to a 44px strip with expand, unsent count, **+ Note**, and **Copy for agent**. The expanded rail has compact dropdown filters and all card/selection/archive actions. The Copy tooltip explains selection/default-send scope. **Toolbars** hides/shows the one-row pane toolbars. A **Show top bar** control remains reachable while the app bar is hidden.

Choose **More app options → Enter zen** to hide the bars and rail. The floating role pill keeps **Pick** and the pane menu reachable. The corner controls let you copy findings, open the rail over the pages, change the **Layout**, or **Exit zen**. Parked pane chips remain reachable in zen. **Escape** exits from the shell after it dismisses any open overlay, but stays with the page when a guest is focused. Zen persists and restores your separate bar/rail preferences on exit.

**More app options → Keyboard shortcuts** is off by default, including on upgraded profiles. Turn it on to use **Cmd/Ctrl+Shift+F** (findings), **Cmd/Ctrl+Shift+T** (app bar), **Cmd/Ctrl+Shift+B** (pane toolbars) and **Cmd/Ctrl+Shift+Enter** (zen) in the shell or a focused pane. The choice persists. When off, Lookover leaves those chords to the page. Local keys such as Escape to cancel Pick, Cmd/Ctrl+Enter in the inline note and separator arrows still work.

**More app options → Workspace mode (vim-style keys)** is a separate opt-in and starts off. Cmd/Ctrl+J or F6 enters the mode from the shell or a page; the first chord is changeable from the same menu. The badge, white pane outline and bottom hint bar show that keys now control Lookover. Press `?` for the complete key map, `h`/`j`/`k`/`l` or arrows to move focus, `v`/`s` to split, or `z` to maximise or restore a pane. The mode stays on until you leave: `Esc` returns to the pane you started in, `Enter` or `i` types in the current pane, and clicking a page returns to it. Press the configured chord again to leave and send that chord to the page. With the opt-in off, both entry keys go straight to the page.

In Workspace mode, `1`–`9` follows chip order and the backtick returns to the previous pane. `g` opens a letter sheet for all panes, including parked panes. Choosing a parked pane takes the current tile without reloading either page. `x` opens the same sheet to swap panes. You can click the choices or open them from Layout.

**More app options → Pick by letter** is off by default. With both opt-ins enabled, press `f` in Workspace mode or choose **Pick by letter** from a pane menu. Press the letter on a highlighted element to capture it and open the usual inline note. `Esc` clears the hints without leaving Workspace mode; `p` switches to mouse Pick. Hints label up to 25 visible elements and follow them as the page moves. To label a new set after scrolling, press `Esc` then `f`. Sensitive paths skip the same fields and screenshot as mouse Pick.

## Opening links

Right-click a page link for **Open in new pane**, **Open in session**, **Open here**, or **Open in system browser**. Choose a named session or **New session…** in the session submenu. Links using `target=_blank` or `window.open` open another pane instead of a native popup. A link-opened pane appears after the source in the app bar and tiles beside it if possible, elsewhere if there is room, or starts parked. It inherits the source context and viewport width, gets the next available numbered label, and uses the source session unless you choose another. The app refuses additional panes at the 16-live-pane limit. Only HTTP(S) URLs may open in the system browser.

## Agent access

In **More app options → Agents**, pick a client and click **Copy setup**. The client choice is remembered. Each copy includes the current loopback URL and a fresh secret; keep the setup private. Unapproved setups do not survive a Lookover restart.

| Client | Where to paste |
| --- | --- |
| Claude Code | A terminal. Run the copied command, then start Claude Code from any folder (`--scope user`). The command contains the secret and your shell may keep it in its history. If Lookover is already registered, remove that entry before adding it again. |
| Codex | `~/.codex/config.toml` (or under your custom `CODEX_HOME`), then start Codex. Add or replace the `[mcp_servers.lookover]` table. The static bearer header lives in the config, not an environment variable or shell history. |
| Cursor | `~/.cursor/mcp.json`, then restart Cursor. If the file already contains other servers, merge only the `lookover` entry under `mcpServers`. |
| Other MCP client | The client's local MCP configuration. It must accept Streamable HTTP with a custom `Authorization` header; adapt the `mcpServers` wrapper if the client uses a different schema. |

On first connection, check the client-reported identity (not OS-verified). The scope starts at the current workspace; you can choose another workspace or a folder, including its descendants. **Read and manage** is the default; choose **Read only** to disallow changes. **Refuse** gives no session or saved approval. An approved secret reconnects with the saved identity, permission and scope, even after restart. Only one live session is kept per approval; a new session replaces the previous one. Sessions without an open event stream expire after about 15 minutes of inactivity.

In **More → Agents**, **Disconnect** ends that agent's session; **Revoke** also invalidates its credential. The ◆ chip adds **Pause changes** and **Disconnect all**. If a disconnect or restart leaves findings Taken, release them to Sent or leave them assigned to the approved agent so it can finish after reconnecting. **See all agent activity** opens the full activity log.

**Advanced** has the raw setup, **Copy CLI command**, and a **Reveal secret** control. Select a saved credential here to recover its setup if the endpoint changes. **Rotate secret…** revokes every approval and invalidates all old configurations. **Ask me before an agent archives** lets you allow or refuse individual archive requests; the setting persists.

An agent reading a finding counts as **Sent**; it never changes the reviewer note. A **Taken** finding can be released or resolved by the approved agent that took it. **Resolved** includes the agent's reply and optional HTTP(S) link, which Lookover does not open automatically. **Archived** is separate from the state line. **Reopen**, **Take back** and **Restore** are reviewer actions and append to **History**. If a finding becomes resolved while you are typing, the editor keeps the draft and lets you save it with the resolution or save and reopen. The activity overlay shows changes since you last looked by default; filter by workspace or folder, then **Mark all as seen**. Events stay with findings until permanent deletion, and retained events are included in finding hand-offs.

### MCP tools

| Tool | Arguments | Permission |
| --- | --- | --- |
| `list_findings` | Optional `status` (`unsent`, `sent`, `taken`, `resolved`, `all`), `archive` (`active`, `archived`, `all`), `paneId`, `kind` (`element`, `general`, `all`), `query` (matches note, role, URL, selector and tags), `limit`, `offset`, `answeredSinceRead` and `unanswered`. `answeredSinceRead: true` finds answers this approval has not read. `unanswered: true` finds findings with an unanswered question. Defaults: all stages, active archive view, limit 50. | Read |
| `get_finding` | `id`. Returns the finding, its `thread`, tag names in `tags`, and reviewer links in `links` (`url`, optional `label` and `shortLabel`). Non-sensitive findings also include pane tag names in `paneTags` and the available PNG as MCP image content, never a file path. This call records a read for each answer; `list_findings` and `get_activity` do not return answers or record their reads. | Read |
| `get_activity` | Optional `cursor` and `limit`; returns `{events, cursor}` in sequence order. Start at `0`; pass back the returned cursor to read later events. | Read |
| `get_workspace_info` | Optional `workspaceId`, `limit`, `offset`. Returns `{workspaces: [{id, name, info, tags?}]}` for the approved workspace or folder, including nested workspaces with no findings. `tags` lists tag names and is omitted when there are none. A requested ID must be in scope; workspace info and tags cannot be changed through MCP. | Read |
| `take_finding` | `id` of a Sent finding. | Manage |
| `release_finding` | `id` of a finding this agent holds. | Manage |
| `resolve_finding` | `id`, `reply`, optional `link`. | Manage |
| `archive_finding` | `id`; may wait for reviewer approval. | Manage |
| `comment_on_finding` | `id`, `text`, optional `replyTo` with an earlier thread entry ID. Returns the posted `entry`. | Manage |
| `ask_about_finding` | `id`, `text`, `type` (`single`, `multiple`, `yes-no`, `text`), optional `replyTo`. Supply `options` as `{label, explanation?, recommended?}` objects for `single` and `multiple` only. Returns the new `entry`. | Manage |

Pagination limits are 1–100, defaulting to 50. List filters are applied before reading; a page of `unsent` findings returned by a request will already show Sent, and subsequent `unsent` requests should start at offset zero. Page offsets suit stable filters; activity cursors continue even when findings are filtered out of the approved scope. For CLI command syntax run `bun run lookover --help`. Use `LOOKOVER_SESSION_FILE` in an existing private directory for a multi-command workflow. That private file caches the opaque session ID, not the bearer. `LOOKOVER_AGENT_NAME` is optional. Do not commit the snippet, bearer or session file.

Use `bun run lookover workspace-info` to read the same records through the CLI. Add `--workspace ID` to read one in-scope workspace or `--limit N --offset N` to page through a folder. If an ID is given, pagination does not apply. Reading workspace info does not mark any findings Sent.

Use `lookover comment ID --text TEXT` or `lookover ask ID --type yes-no --text TEXT`. Both accept `--reply-to ENTRY_ID`. Use `--options '[{"label":"Save","recommended":true},{"label":"Continue"}]'` for a single-choice question. Use `lookover list --answered-since-read` to find new answers and `lookover show ID` to read one thread. `lookover list --unanswered` lists findings with questions still open. The default archive filter is active only; `--archive all` includes archived findings.

`get_finding` and `lookover show` return entries as `comment`, `question` and `answer`. `replyTo` identifies an earlier entry (the question for an answer), `supersedes` identifies the previous answer, and `updatedAt` means an in-place edit. An answer's `value` carries `text`, zero-based `choices` in option order, and/or `other`. Yes/no uses `0` for Yes and `1` for No. Read receipts stay local. To get the current answer, use the last answer that replies to a question.

The desktop endpoint uses the official `@modelcontextprotocol/sdk` for Streamable HTTP, tool schemas and session protocol handling, with application-owned loopback, approval and scope enforcement. It rejects Origin and browser site/destination headers and validates the exact `Host` and bearer. Guest sessions also cancel loopback requests to the agent port. Do not expose or tunnel this endpoint.

## Storage and exports

All app-owned data lives under Electron's `app.getPath('userData')`, in the product-name directory under the platform's application-data location (see [README](../README.md#data-and-privacy)): `state.json`, `agent-access.json` (connection settings, saved approvals and their secrets), `captures/`, browser session data, and `exports/`. To isolate a development or test run:

```sh
REVIEW_USER_DATA=/absolute/path/to/disposable-data bun run dev
```

Do not share the same user-data directory between running app instances. E2E always creates and removes its own temporary directory and does not use real accounts.

**Export batch** writes `exports/<timestamp>/findings.json`, `findings.md`, and `NN-<role-and-tag>.png`. JSON is authoritative and includes findings, a `panes` section, and a `workspaceInfo` array of `{id, name, info}` entries. Markdown begins with the corresponding **Workspace info** blocks and uses relative screenshot paths. Only non-empty info from workspaces represented by the actual findings sent is included. **Copy for agent** writes the same durable export folder, then copies Markdown with absolute PNG paths. Both actions mark the chosen findings **Sent**; neither contacts or runs an agent. The folder path is shown with **Copy path**. A card's **Copy** copies just that finding and its pane context, using absolute paths in `captures/`, without workspace info or any change to sent status. Such paths remain valid while that finding is retained.

Filter findings by pane/role, archive view, status, kind and note/text/URL/selector search. Check cards individually or use **Select shown**; **Clear** clears chosen cards. With a selection, both batch buttons show its count and act only on those findings, including previously sent findings (re-sending updates their sent time). Without a selection, they act on all unsent **active** findings in the current scope, even if some are filtered out. Archived findings require explicit selection. Scope, filters and selection are view state and reset on restart.

State changes are published only after the state file is successfully replaced. Failed writes leave the previous panes, settings, notes and queue intact; export failures leave sent timestamps unchanged and report an error in the status bar. An incomplete export folder may remain for diagnosis. If copying succeeded but the state write failed, the clipboard may contain the batch while its findings remain unsent. Existing slice-one state loads automatically without dropping findings; old exported findings display as **Sent**.

Pane-list writes use a state revision so a delayed edit cannot silently overwrite a new pane opened by a guest page. A stale edit is refused with “Panes changed in another action. Try again.”; the latest panes are shown before retrying.

## Archive and permanent deletion

The archive filter defaults to **Active**; choose **Archived** or **All** to see archived notes. **Archive** on a card and **Archive selection** deliberately archive the chosen findings, including unsent ones. **Archive all sent** archives only active sent findings, never unsent ones. Archiving keeps notes, screenshots and exports, preserves sent status, and saves an archive timestamp. Archive and restore actions clear the selection so hidden cards are not accidentally sent.

Archived cards show **Archived <time>**, **Restore**, and **Delete permanently**. Restore returns a finding to the active list without changing its sent time. Permanent deletion asks for confirmation, removes the finding and its local capture PNG (if any), and never alters existing export folders. State is saved before any PNG is removed: a failed state write leaves both intact. If subsequent PNG cleanup fails, the removed finding stays deleted and the app reports the cleanup error; a missing PNG is already considered removed.

Archive state persists across restart. Existing findings load as active. The badge counts unsent active findings; an archived unsent note is excluded from default copies and exports until it is restored or explicitly selected in Archived/All. Per-card **Copy** remains a deliberate single-finding copy without changing sent or archive status.

## Sensitive content and browsing boundaries

**Sensitive paths** is an editable, case-insensitive list of whole path segments (or sequences), matched anywhere in the decoded URL path, including descendants. Queries are not matched. Defaults cover login/sign-in, MFA/2FA/two-factor, recovery/backup codes and password reset. A matching element finding stores only its ID, pane/role and reviewer context snapshot, URL without query or fragment, title, tag, selector, bounding box, viewport, timestamp, note and `screenshot: skipped: sensitive path` (plus sent timestamp once exported). Element text and attributes are not collected or retained on those pages. JSON, Markdown and per-card copies use the same minimal record. Existing skipped findings are scrubbed when app state is next loaded; already-created export folders are not rewritten. Changes to the sensitive-path list affect future captures only. Do not write secrets into notes/context or use secret-bearing titles/selectors. Input values are never collected by the picker. URLs with embedded credentials are refused.

Guest pages have no Node integration, use context isolation and sandboxing, and cannot invoke the shell's privileged IPC. Browser permission requests are denied. No certificate bypass is installed. Chromium maintains each session without Lookover reading its cookies or sign-in fields. The shell's only target-credential handling is the temporary HTTP authentication prompt described above. Thumbnail/full-size images are served by a local `review-capture:` protocol limited to known PNG files in `captures/`, never base64 in state or IPC. Screenshots and selected page text can contain sensitive application data on non-excluded paths, so keep user data and exported files private.

Agents can see session names on ordinary pane-associated findings, but get no partition keys, browser data or page control. Finding URLs omit queries and fragments; captured text, attributes, titles and input values stay out of agent finding fields. Sensitive-path findings include only reviewer notes, finding identifiers and activity/state. Screenshots are sent unmasked and can show anything visible on the page, including typed values. Avoid annotating sensitive screens or add them to **Sensitive paths**. Never place secrets in review notes, workspace info or pane context.

No synced navigation or agent execution is included. Frames can be selected as outer elements. Picking and Locate cannot inspect inside cross-origin iframes or closed shadow roots. The local fixture proves the flow with synthetic roles, not compatibility with every target application. Distribution builds are unsigned by a trusted publisher; see the [first-launch instructions](../README.md#first-launch).
