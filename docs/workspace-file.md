# Workspace file format

A `.lookover` file holds one workspace or one folder tree. It is separate from the findings batch export. Lookover writes version 1 in one of two containers:

- UTF-8 JSON when **Include findings and screenshots** is off.
- A ZIP with `lookover.json` and, for each non-sensitive element finding, `screenshots/<finding-id>.png` when the option is on. The ZIP still contains `lookover.json` when the findings list is empty. Lookover reads standard ZIP entries stored without compression or compressed with Deflate.

Lookover detects ZIP by its signature, not by the extension. ZIP entry names are never used as local paths. Version 1 allows only `lookover.json` and `screenshots/<finding-id>.png` for a finding in the file, each at most once. Directories, `..`, absolute and backslash names are rejected. Each entry's expanded size and CRC-32 must match the ZIP's records. Lookover stops inflating an entry at its recorded size, so an entry that claims to be small cannot expand further. Entry names are checked after the manifest's version is read, so a newer file reports its version first.

## Manifest

All objects reject unknown fields. Fields are required unless marked optional. Identifiers are file-local strings of 1–80 ASCII letters, digits or hyphens. Dates are ISO 8601 UTC timestamps.

| Field | Version 1 value |
| --- | --- |
| `format` | `"lookover.workspaces"` |
| `version` | Integer `1`, not the string `"1"` |
| `exportedAt` | Time the file was exported |
| `app` | `{ "version": "<Lookover version>" }`. Informational, not the file format version. |
| `root` | `{ "kind": "workspace" or "folder", "id": "<file-local identifier>" }` |
| `folders` | Array of `{ id, name, parentId }`. For a folder export, only the root folder has `parentId: null`. The other entries must form a tree beneath it. For a workspace export this array is empty. |
| `workspaces` | Array of workspace objects. For a workspace export, this array contains exactly the root workspace. |
| `tags` | Optional tag definitions, described in [Tags](#tags). Omitted when no exported item has tags. |
| `findings` | Optional array of finding objects. Required in a ZIP and omitted from plain JSON. |

### Workspace objects

| Field | Value |
| --- | --- |
| `id`, `name`, `folderId` | `folderId` names a folder in the tree, or is `null` for a single-workspace export. |
| `info` | Plain-text workspace Info. May be empty. |
| `tags` | Optional array of tag labels. |
| `sessions` | Array of `{ name, colour }`. `colour` is a Lookover palette value. The array has no session or partition IDs. |
| `panes` | Array of `{ id, label, startUrl, context, width, session, tags? }`. Width is `"fill"` or an integer between 240 and 3840 CSS pixels. `session` is the zero-based index into that workspace's `sessions`. `tags` is an optional array of tag labels. |
| `tiling` | `{ root, current, maximised }`. A tile is `{ paneId }` or `{ axis, ratio, first, second }`, with an `"x"` or `"y"` axis and a ratio between 0 and 1, exclusive. `root` is a tile or `null`. `current` and `maximised` are pane IDs or `null`. Panes absent from the tree are parked. |
| `links` | Array of `{ id, label, url, session? }`. The optional `session` is a zero-based index into the same workspace's `sessions`. |

Structured page addresses must use HTTP(S) without user information. Start URLs, saved links and finding URLs are written exactly as Lookover stored them, including queries and fragments, so an imported finding can still be located. Findings on sensitive paths were already reduced when they were captured. Lookover does not include live page state, wake URLs, browser partitions, cookies, site storage, HTTP authentication, agent approvals or app-managed paths. Reviewer-written text is included as written.

### Tags

Items refer to tags by label, never by ID. A label is `value` for a tag without a namespace, or `namespace:value`. Labels in the file must match the file's definitions exactly, including case. An item lists each tag at most once and has at most 100 tags.

`tags` is `{ namespaces, tags }`:

- `namespaces` is an array of `{ name, exclusive, colour? }`. An exclusive namespace allows one value per item.
- `tags` is an array of `{ namespace, name, colour? }`. `namespace` is a namespace name from the same file, or `null`.

Colours are Lookover palette values. Names are 1–40 characters, contain no `:`, and are unique ignoring case within their scope. The file defines only the namespaces and tags that exported items use. Unused definitions, undefined labels and two values from one exclusive namespace on an item are rejected. Finding tags are written only when findings are included.

Import merges the definitions into the Tags registry by name, ignoring case. An existing namespace or tag keeps its local name, exclusivity and colour. A missing one is created with the file's settings. If a local namespace is exclusive and an item in the file has more than one of its values, the item keeps the first value in the file's order. The preview lists each dropped tag, the item that loses it and the value it keeps. Nothing is dropped without being listed. If your tags change between the preview and **Import**, the import stops and asks you to choose the file again. The merged registry is checked with the same rules as the Tags manager.

### Finding objects

All findings have `id`, `workspaceId`, `kind`, `note`, `timestamp` and boolean `archived`, and optional `tags` and `links`. `kind` is `general` or `element`. General notes may have `paneId` and `role` and contain no page data. Element findings include `paneId`, `role`, `url`, `title`, `tag`, `selector`, `bbox` (`x`, `y`, `width`, `height`), `viewport` (`width`, `height`) and boolean `sensitive`. The optional fields `text` and `attrs` are absent on sensitive findings, which have no attached screenshot. `attrs` can hold `id`, `data-testid`, `aria-label`, `name`, `role` or `href` strings. A `paneId` can refer to a removed pane, scoped to the workspace in the file.

`links` holds up to 20 reviewer links as `{ url, label? }`, with the same rules as **Add link…**: HTTP(S) only, no username or password, normalised URLs, labels up to 120 characters and no URL twice. The agent's resolve link is not a reviewer link and is not written. Import gives each link a new ID.

The manifest does not store finding threads (comments, questions, answers or reads), sent times, agent replies, the agent's resolve link, history, or local capture paths. Import assigns a new ID to every record, preserves notes and archive flags, and starts findings unsent with no thread. The original archive time is not carried over. To share a thread, use card **Copy**, **Copy for agent** or the findings batch **Export** instead.

## Limits and compatibility

Lookover accepts up to 64 MiB per file and 64 MiB of uncompressed ZIP contents, including up to 8 MiB for the JSON. Each screenshot must have a PNG signature and header, fit within 16 MiB and contain at most 32 million pixels. V1 allows up to 500 folders, 500 workspaces, and 1,000 findings. Each workspace can have up to 16 panes, 128 sessions and 500 saved links. Names are at most 120 characters, Info is at most 10,000, and pane context and finding notes are at most 20,000. The 16-live-pane budget applies when opening workspaces, not when importing them.

Import validates the entire file before previewing it. The preview counts folders, workspaces, panes, sessions, findings, screenshots, tags and links. Unknown formats, unsupported versions, invalid references and files over a limit are rejected without creating records. Supported versions each have their own strict schema. After a version ships, a change to the fields or their meaning requires a new integer version and an explicit parser for it. An older app does not guess how to read a newer version.
