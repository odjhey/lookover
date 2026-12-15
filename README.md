# Lookover

A small desktop workspace for reviewing live web pages with coding agents.

- Arrange live panes with splits, drag-and-drop, and Columns, Grid and Focus presets. Use named sessions to share a sign-in across panes or keep cookies and site storage separate.
- Keep pane layouts, bookmarks, project info and findings in named workspaces and nested folders. Switch from the workspace name without reloading open pages.
- Share a workspace or folder as a `.lookover` file. Preview before importing; browser sessions start signed out, findings and screenshots are opt-in, and finding threads stay behind.
- Click an element to capture page context, a selector and an outlined screenshot, then annotate it in a note box beside the element.
- Add general notes, filter and select findings, then batch-copy Markdown or export JSON, Markdown and PNGs for a workspace or folder.
- Tag findings, panes and workspaces with plain or namespaced tags such as `flaky` or `severity:high`. Exclusive namespaces keep one value per item. Filter and sort by tag; hand-offs and agent reads include tag names.
- Add links to findings and general notes, such as the GitHub pull request or Linear issue made for them. GitHub and Linear URLs show short labels like `owner/repo#123` and `ABC-123`; click a link to open it in your browser, or right-click to open it in a pane in the finding's session. Hand-offs and agent reads include the links.
- Browse every folder, workspace, pane and finding in the **Navigator** tree, with counts, status and tag filters, and a large detail card that offers the findings rail's actions. Open pages stay live underneath.
- Connect a local coding agent to one workspace or folder, and review what it reads or changes in finding history.
- Discuss findings in threads. Agents with **Read and manage** can comment and ask questions. Answer on the finding card or in the **Navigator**. **Needs my answer** shows what is still waiting. Finding copies and batch exports include the discussion.
- Resize tiles, park panes offscreen without reloading, and maximise a pane without losing the layout behind it.
- Use zen mode for more page space while keeping Pick and findings actions within reach. App-wide keyboard shortcuts are optional and off by default.
- Enable Workspace mode separately to arrange live panes with vim-style keys. Cmd/Ctrl+J (rebindable) or F6 enters; Space opens the workspace switcher, `?` opens the key map, `g` jumps to a pane, and Esc returns to the page. Element picking by letter is another opt-in.

![Two role sessions and screenshot findings in the synthetic review fixture](docs/screenshot.png)

## Download

Get the latest build from [GitHub Releases](https://github.com/odjhey/lookover/releases).

| Platform | Choose |
| --- | --- |
| macOS, Apple silicon | `*-mac-arm64.dmg` (or `.zip`) |
| macOS, Intel | `*-mac-x64.dmg` (or `.zip`) |
| Windows, x64 | `*-windows-x64-setup.exe` to install, or `*-windows-x64-portable.exe` |
| Linux, x64 | `*-linux-x86_64.AppImage`, or `*-linux-amd64.deb` for Debian/Ubuntu |

### First launch

These builds have **no trusted publisher signature or macOS notarization**. Download only from this repository's releases.

- **macOS:** open the DMG and drag the app to Applications, or unzip it there. Right-click the app and choose **Open**. If Gatekeeper reports damage or still blocks it, after checking the download source run `xattr -cr /Applications/Lookover.app`, then open it again. macOS bundles are ad-hoc signed, not Developer ID signed.
- **Windows:** on SmartScreen choose **More info → Run anyway** if you trust the download.
- **Linux:** run `chmod +x ./<download>.AppImage`, then execute it. AppImages may require your distribution's FUSE compatibility package. Alternatively install the Debian package with `sudo apt install ./<download>.deb`. Do not disable Chromium's sandbox to work around an unsupported host.

Choose **+ Pane**, enter a role label and an HTTP(S) URL, then choose an existing session or **New session**. Sign in directly in the pane or answer its HTTP authentication prompt. To open the same page under a different login, choose **Open copy in session** from the pane menu. Use **Sessions…** in the workspace-name menu to rename, recolour or remove unused sessions. Use **Pick** to capture findings, then **Copy for agent** or **Export** when ready. See [local use](docs/local-use.md) for workspaces, shortcuts and storage.

Choose **Info…** from the workspace-name menu or a workspace's Library menu to record its project directory, repo, environments and useful links. Batch hand-offs include info for the workspaces represented in the findings. Keep secrets out of it.

## Connect an agent

With Lookover running, open **More → Agents**, choose Claude Code, Codex, Cursor, or another MCP client, and click **Copy setup**. Paste where Lookover tells you to; the copied setup already contains the local URL and a separate secret for that client. Keep it private.

On first connect, check the reported client name, choose a workspace or folder and permission, then **Allow** or **Refuse**. Once approved, the same setup reconnects after restart. **Disconnect** keeps the approval; **Revoke** blocks future connections. The ◆ chip also lets you pause management. **Advanced → Rotate secret…** revokes all approvals.

From a source checkout with `bun install` done, open **Advanced → Copy CLI command**. Set the URL and secret in your shell, and optionally point `LOOKOVER_SESSION_FILE` at a file in an existing private directory to reuse the live session across commands:

```sh
bun run lookover list --status sent
bun run lookover show "$FINDING_ID" --png
bun run lookover workspace-info
bun run lookover take "$FINDING_ID"
bun run lookover resolve "$FINDING_ID" --reply "Fixed the example form" --link https://app.example.test/issues/42
bun run lookover comment "$FINDING_ID" --text "The banner is ready for review."
bun run lookover ask "$FINDING_ID" --type yes-no --text "Keep the banner after saving?"
bun run lookover list --answered-since-read
bun run lookover activity --cursor 0
```

The CLI prints JSON. Also available: `release`, `archive`, and `--help`. The CLI is not installed by desktop installers. See [local use](docs/local-use.md#agent-access) for permissions, tool arguments and activity cursors.

## Data and privacy

Data stays on your computer: pane settings, browser sessions, `state.json`, `agent-access.json`, `captures/` and `exports/` live under:

| OS | Default directory |
| --- | --- |
| macOS | `~/Library/Application Support/Lookover/` |
| Windows | `%APPDATA%/Lookover/` |
| Linux | `${XDG_CONFIG_HOME:-~/.config}/Lookover/` |

The app has **no telemetry and makes no outbound network calls of its own**; the web pages you open make their normal requests. Local MCP listens only on `127.0.0.1` while Lookover runs. The app has no cloud account, built-in agent or automatic updater. Guests have no Node integration, are blocked from the MCP endpoint, and are denied browser permissions. Sign in directly on the target page. When a guest receives an HTTP authentication challenge, the shell clears what you type as it passes it to Chromium; Lookover does not save, log, export or share it with agents. Chromium's HTTP auth cache is in memory and clears on app restart. Never put credentials in a URL, finding, workspace info or pane context.

Sensitive paths skip screenshots and element text/attributes by default, including login, MFA and recovery pages. Other captures and copied/exported content can still contain private application data: review it before sharing. Removing a pane or workspace does not erase its browser data. Removing an unused session does, unless another workspace still references that session. Deleting a finding does not delete previous exports. To erase everything, quit the app and remove its data directory.

An approved agent receives only in-scope findings and workspace info. Finding data includes reviewer notes, threads, selected capture context, saved PNGs, state and activity. Agents can read workspace info but cannot edit it. They cannot access live pages, cookies, site storage or browser sessions. Finding fields omit input values. Screenshots, including older captures, are sent unmasked and can show anything visible on the page, including typed values. Sensitive-path findings are shared without page details or imagery, but still include anything you or an agent wrote. An agent can retain what it receives, so approve only trusted local clients.

For disposable development or packaged-app runs, set `REVIEW_USER_DATA` to an absolute temporary directory. Never share one directory between running instances. This is a clean product-name cutover; existing development data under the old app name is not moved automatically.

## Build from source

Install [Bun](https://bun.sh) (the pinned version is in `package.json`) and clone this repository. Node.js LTS is also required by the Electron tooling. On Linux, install Electron's system runtime libraries for your distribution.

```sh
bun install --frozen-lockfile
bun run dev
```

Checks and local packaging:

```sh
bun run typecheck
bun run test
bun run build
bun run e2e   # local fixture and temporary user data; requires a desktop session
bun run dist # current OS (and native architecture on macOS)
# For just the local Apple-silicon build:
bun run dist --mac --arm64
# Both macOS architectures:
bun run dist --mac --arm64 --x64
```

`out/` and `dist/` are ignored. `electron-builder.yml` owns platform targets, icon paths, ad-hoc signing and the output allowlist. Production dependencies (Zod, fflate and the official MCP SDK) are packaged with the app; build/test tooling is not. The app uses the [L of tiles icon](docs/design/app-icon/README.md#adopting-it). To regenerate its platform assets from the SVG sources, run `sh build/generate-icons.sh`.

## Release process

1. Bump `version` in `package.json` and run `bun install` to refresh `bun.lock`.
2. In [CHANGELOG.md](CHANGELOG.md), move the **Unreleased** entries under a new `X.Y.Z` heading with today's date and update the compare links.
3. Run the checks above and commit `chore: release X.Y.Z` on `main`.
4. Create the annotated tag with `git tag -a vX.Y.Z -m "Lookover X.Y.Z"`, then `git push origin main` and `git push origin vX.Y.Z`.
5. When the release has all eight assets, replace its generated notes with the version's changelog entry: `gh release edit vX.Y.Z --notes-file <entry.md>`.

CI checks pushes to `main` and pull requests on Ubuntu. A `v*` tag first verifies the package version, then packages macOS arm64/x64, Windows x64 and Linux x64. Only after every build succeeds does one final job create a GitHub Release with all installers/archives and generated notes. No signing credentials are required. Signing/notarization, auto-update and CI end-to-end tests are intentionally out of scope.

## License

[MIT](LICENSE), copyright Odelon Jhey Pacalso.
