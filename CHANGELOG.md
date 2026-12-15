# Changelog

All notable changes to Lookover are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Named browser sessions per workspace. Add panes to a session, open a page or pane copy in another session, and set a session for a saved link. Rename, recolour or remove unused sessions from **Sessions…**.
- Finding exports, **Copy for agent**, and approved agent reads include session names without exposing browser data or partition keys.
- **Locate** on element findings scrolls to and outlines an exact or likely match in the original pane. It asks before opening a different URL and leaves the saved finding and screenshot unchanged.
- **Tags** for findings, panes and workspaces. Tags are plain (`flaky`) or namespaced (`severity:high`), with optional colours, and are defined once in the **Tags…** manager or created while tagging. Apply them from a finding's **Tags…**, a pane's menu or a workspace's Library menu. In an exclusive namespace, applying a value replaces the item's previous value. Renaming or deleting a tag updates every item that uses it, after a confirmation that gives the counts.
- **Filter by tag** and **Sort by** namespace in the findings rail, and **Filter by tag** in the Library.
- Card **Copy**, **Copy for agent**, **Export** and agent reads include tag names. Agents can read tags but cannot change them, even with **Read and manage**.
- **Links on notes.** **Add link…** on a finding or general note card attaches an HTTP(S) link with an optional label; click **×** on its chip to remove it. GitHub issue and pull request links and Linear issue links show short labels such as `owner/repo#123` and `ABC-123`, worked out from the URL alone. Click a chip to open it in your system browser, or right-click it for **Open in new pane** (in the finding pane's session) and **Copy link**. Links with a username or password are refused.
- Card **Copy**, **Copy for agent**, **Export** and agent reads include each link's URL, label and short label. Agents can read links but cannot change them.
- Import and export `.lookover` workspace and folder files from the Library. Preview imports before creating copies with fresh, signed-out sessions. Export findings and screenshots only when selected. Workspace, pane and finding tags travel by name and merge with your tags on import; the preview lists any tag an exclusive namespace drops. Finding links and page addresses carry over as stored.
- **Navigator** in the app bar and the workspace switcher shows folders, workspaces, panes and findings as a tree, with **Workspace notes**, **Removed panes** and **Unfiled notes** groups and a count on every item. Filter it by archive state, status and tag; a pane or workspace tag matches the findings under it. Select an item for a large detail card with the full note, screenshot, page details, tags, links, status and history, and the same actions as the findings rail. **Go to pane** and **Locate** close the Navigator and act in the workspace. Open pages stay live underneath.
- Finding threads on rail and Navigator cards. Reviewers can comment and reply; approved agents with **Read and manage** can also ask single-choice, multiple-choice, yes/no and free-text questions. Reviewers can change an answer in place until an agent reads it. Later changes leave the earlier answer marked **Superseded**.
- **Waiting on you** badge and count, **Needs my answer** filter, and agent activity entries for new comments and questions.
- MCP `comment_on_finding` and `ask_about_finding`, CLI `comment` and `ask`, and filters for unanswered questions and answers an agent has not read. Finding copies and JSON and Markdown batch exports include threads. `.lookover` files omit them.

### Changed

- Pane colours come from their sessions. Existing panes keep their Chromium partitions and sign-ins on upgrade.
- Parked pane chips use a small icon instead of the parked text, including in zen. Hover for the explanation or click to restore.
- An agent's resolution link now appears on the finding card among the link chips, as **Agent: …** with a dashed outline, instead of an **Open link** button in the reply. It still asks before opening.

### Fixed

- Visible tiles no longer stay 36 pixels short after leaving zen. The tile layout now measures the workspace after hiding the pane strip.

## [0.4.0] - 2026-12-09

### Added

- Guest panes show an **HTTP authentication** prompt for Basic and other HTTP authentication challenges. It names the pane, host, scheme and realm, retries after rejected credentials, and can be cancelled. Lookover passes what you type straight to Chromium and keeps no copy; Chromium's auth cache lives in memory and clears on restart.
- Workspace **Info**: a plain-text note per workspace for its project directory, repo, environments and links, opened from the workspace-name menu or the Library. HTTP(S) links in it open new panes.
- **Copy for agent** and **Export** include the info of the workspaces whose findings are sent.
- Approved agents can read workspace info within their scope through the MCP tool `get_workspace_info` and the CLI command `workspace-info`. They cannot change it.

### Changed

- **Restore layout** moved from a mini-map over the page into the app bar, next to **Layout**. In zen it sits with the corner controls.

### Fixed

- A guest page that fails to load now shows a status naming its pane, instead of an unhandled `GUEST_VIEW_MANAGER_CALL` error in the log.

### Removed

- PNG exports of the design mockups and icon concepts are no longer in the repository. The mockups remain as static HTML and the icons as SVG.

## [0.3.0] - 2026-12-04

### Added

- Local agent access over MCP on `127.0.0.1` while Lookover runs, plus a `lookover` CLI for source checkouts.
- **More → Agents** with **Copy setup** for Claude Code, Codex, Cursor or another MCP client. Each copied setup carries the local URL and its own secret.
- On first connect you check the client name, choose a workspace or folder and a permission, then allow or refuse. Approvals are remembered across restarts. **Disconnect** keeps an approval, **Revoke** blocks the client, and **Advanced → Rotate secret…** revokes every approval.
- Finding states **Sent**, **Taken** and **Resolved**, with an append-only **History** of agent and reviewer actions. Agents can take, release and resolve findings with a reply and an optional link; they cannot create findings or change the reviewer's note.
- The desktop shows agent state on each card, an activity view, and a conflict notice when an agent resolves a finding you are editing. **Reopen**, **Take back** and **Restore** undo agent actions.

### Changed

- Agents receive in-scope screenshots unmasked. Sensitive-path findings are still shared without page details or imagery.

## [0.2.0] - 2026-12-04

### Added

- Pane tiling with splits, drag and drop, and **Columns**, **Grid** and **Focus** layout presets. Panes can be parked offscreen and maximised without reloading the page.
- Workspaces and nested folders holding pane layouts, saved links and findings. Switching workspaces keeps open pages alive. Export and **Copy for agent** work on a workspace or a folder.
- Inline note box beside a picked element, which follows the element as the pane scrolls or resizes.
- Zen mode, with **Pick** and findings actions kept within reach.
- Opt-in Workspace mode for arranging panes with vim-style keys, entered with Cmd/Ctrl+J (rebindable) or F6. It jumps to, swaps and restores panes by letter or chip order.
- Opt-in element picking by letter.
- The "L of tiles" app icon.

### Changed

- App-wide keyboard shortcuts are off by default; keys reach the page unless you turn shortcuts on.

### Fixed

- Inline notes stay beside the live picked element.
- The README's Linux download names match the release assets.

## [0.1.0] - 2026-12-04

### Added

- First public release.
- Side-by-side panes, each with its own persistent login session. Links opened in a new pane share the source pane's login.
- **Pick** an element to record its page context, a selector and an outlined screenshot, then annotate it. General notes without an element.
- Filter and select findings, copy a Markdown batch for an agent, or export JSON, Markdown and PNGs.
- Resize and hide panes, and archive completed reviews without losing their captures.
- Login, MFA and recovery pages skip screenshots and element text by default.
- Unsigned builds for macOS (arm64 and x64), Windows x64 and Linux x64, published by the release workflow.

[Unreleased]: https://github.com/odjhey/lookover/compare/v0.4.0...HEAD
[0.4.0]: https://github.com/odjhey/lookover/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/odjhey/lookover/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/odjhey/lookover/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/odjhey/lookover/releases/tag/v0.1.0
