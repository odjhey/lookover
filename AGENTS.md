# Desktop review app

Desktop app for live, multi-role review of web pages: side-by-side panes with isolated login sessions, click-to-annotate, and batched export of findings for coding agents.

Product authority: [docs/product/intent.md](docs/product/intent.md). Read it before changing behavior.

## Rules

- Never read target-site cookies or sign-in fields inside a pane. Reviewers sign in there directly. For a guest's HTTP authentication challenge only, the shell passes what the reviewer types straight to Chromium, clears the fields immediately, and retains no copy in renderer or main app state after the callback. Never print, log, store, export, or send target-site credentials to agents.
- No telemetry and no outbound network calls of the app's own.
- Guest pages run without Node integration and with context isolation. Expose only narrow IPC.
- Never move a live `<webview>` in the DOM, re-create it, or hide it with `display:none`: that reloads the guest and loses its page state. Lay panes out with CSS only; park hidden panes offscreen.
- Do not copy code from Onlook or Agentation.
- No Git remote and no pushes unless the operator asks.
- Update `docs/`, including [docs/capabilities.md](docs/capabilities.md), in the same change as any behavior change.

## Checks

- `bun install` — install dependencies (Electron is a trusted install dependency).
- `bun run dev` — open the development app.
- `bun run build` — build main, preloads and renderer into `out/`.
- `bun run dist` — build and package the current platform into ignored `dist/`; configuration is in `electron-builder.yml`.
- `bun run typecheck` — TypeScript checks.
- `bun run test` — unit tests for selectors, sensitivity, state migration, filtering/export, tags, links, the Navigator tree and inline note placement.
- `bun run e2e` — run the built app against an ephemeral loopback fixture using temporary user data. Covers sessions, HTTP authentication, inline notes, copy/export, archive, tags, links on notes, the Navigator, guest-area ratios, role colours, zen and layout changes without reloading guests. Saves fixture screenshots in `/tmp/lookover-slice5/`, HTTP authentication screenshots in `/tmp/lookover-basic-auth/`, tag screenshots in `/tmp/lookover-tags/`, link screenshots in `/tmp/lookover-note-links/` and Navigator screenshots in `/tmp/lookover-navigator/`. Pass `--tags`, `--links` or `--navigator` to run only the tag, link or Navigator proof. The link proof stubs `shell.openExternal` in main, so it never opens a real browser. Run `build` first.
  Pass `--threads` for the finding thread proof and screenshots in `/tmp/lookover-threads/`.
  On a 1440×900 macOS display, the e2e's temporary app uses simple fullscreen to obtain a true 1440×900 content viewport rather than losing 25px to the menu bar.

## Entry points

- `src/main/index.ts` — window/guest security, atomic state, capture, safe image protocol, link menus/shared-session panes, clipboard and export.
- `src/preload/index.ts` — narrow shell IPC commands and main-to-shell events.
- `src/preload/guest.ts` — isolated guest picker, input suppression and element context.
- `src/renderer/src/index.ts` — pane layout/context, notes, thumbnails, filtering/selection and chrome controls.
- `src/shared/model.ts` — pane/session, element/general finding and IPC contracts.
- `src/shared/logic.ts` — selectors, sensitive paths, filter predicates and JSON-led export/Markdown preparation.
- `src/shared/schema.ts` — IPC validation and legacy state migration.
- `src/shared/tags.ts` — tag registry, naming, exclusivity, filtering and rename/delete rules; main applies every tag change through it.
- `src/renderer/src/tags.ts` — tag chips, picker, filter popover and Tags manager.
- `src/shared/links.ts` — link URL and label rules, GitHub and Linear short labels, chip text and hand-off shape; main applies every link change through it.
- `src/renderer/src/links.ts` — link chips, **Add link…** dialog and the chip context menu.
- `src/shared/threads.ts` — finding thread commands, validation, answer read locks and export shape; `src/renderer/src/threads.ts` shares the thread card between the rail and Navigator.
- `tests/e2e.ts` — cookie-session fixture and complete local review/export proof.

Storage and operating notes: [docs/local-use.md](docs/local-use.md).
