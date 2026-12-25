# Plugin architecture

The Paseo client displays and edits artifacts. The plugin server resolves workspace paths, validates changes and records revisions.

## From a brief to a saved artifact

1. The Artifacts sidebar item opens a library screen on the selected host. Show the project and workspace that own each result. Starting from an agent panel uses that agent's workspace.
2. The client sends the requested format and either a workspace ID or a project with a one-time key to the plugin server. For a key, the server makes a workspace in the project’s folder. Repeating the same key finds that workspace again. The server resolves the workspace directory through Paseo, initializes the chosen artifact and returns a reference. Keep directory resolution on the daemon.
3. Use the selected agent for an in-chat request. For a new library brief, create an agent in that workspace on explicit submission. Give it the relevant instructions and scoped tools. Show which agent will receive edits.
4. Reveal the workspace’s single Artifacts tab alongside chat. As the agent writes, refresh the relevant files. Preserve the last good view during a partial write. A draft that differs from disk requires an explicit resolution.
5. Reopening a saved item depends on its files. If the original agent is unavailable, let the user reopen the work and explicitly choose another agent for subsequent requests.

Keep artifact identity scoped to the selected host, workspace, format and relative artifact key. An agent ID records authorship or a conversation target. It cannot be the sole way to find the file.

Register the editor with `addWorkspacePanel`. Use one stable panel identity per workspace on the selected host. Pass the artifact key as a selection parameter and use `workspaceLayout.open` with reveal intent. Place a new tab beside chat and respect an existing tab’s position. Store each artifact’s editor state separately so switching files cannot overwrite another file’s draft.

For **Ask**, resolve the intended agent’s native composer by ID with `useComposers`. Add removable selection context and focus that composer. Preserve its existing draft. Keep the agent tab as the sole conversation UI.

## Workspace files

Use one `artifacts/` root under the selected workspace. For a trip example, the intended layout is

```text
artifacts/
  designs/
    travel-planner/
      design.json
      state.json
      trips.html
      itinerary-list.html
      itinerary-map.html
      place.html
    ferry-pitch/
      design.json
      intro.html
  documents/
    packing-list.md
  spreadsheets/
    fares/
      spreadsheet.json
      fares.jsonl
```

Each artifact is a self-contained file or folder. Keep asset paths relative. Design and spreadsheet IDs live in their manifests. Markdown identity lives in the local store.

A design manifest describes artboards, variant groups, dimensions, positions, controls and pins. Stable `data-art-id` values identify elements for edits and feedback. A spreadsheet manifest names its JSON Lines sheets and holds formatting. The Library discovers files added outside the UI without rewriting them.

Each workspace has its own working copy. Removing a Git worktree can discard uncommitted files. Artifacts uses `artifacts/` and leaves Design Canvas files in `design/` alone.

## Stable identifiers (from 0.1.0)

Renaming any of these requires a migration for existing files, history or chats. Keep old names readable until migration is complete.

- The manifest `paseo-plugin.json` identifies the plugin as `paseo-artifacts`. Its store is `$PASEO_HOME/plugin-data/paseo-artifacts/`. Preserve artifact IDs, project and workspace hashes, `log.json`, `objects/`, `archived/` markers and `personal.json`.
- The workspace root `artifacts/` contains `designs/`, `documents/` and `spreadsheets/`. Designs and decks use `design.json` and the `.html` filenames it references. Documents are plain `.md` files. Workbooks use `spreadsheet.json` and the referenced `.jsonl` files, with one line per row. Keep filenames and manifest references in sync.
- The agent tool prefix is `paseo_artifacts_`. Designs and decks use `paseo_artifacts_render`, `paseo_artifacts_read`, `paseo_artifacts_patch` and `paseo_artifacts_resolve`. Documents use `paseo_artifacts_write_document` and `paseo_artifacts_read_document`. Sheets use `paseo_artifacts_read_spreadsheet`, `paseo_artifacts_edit_spreadsheet`, `paseo_artifacts_import_spreadsheet` and `paseo_artifacts_export_spreadsheet`.
- Paseo stores agent metadata under `paseo-artifacts.enabled`, `paseo-artifacts.format` and `paseo-artifacts.latest`. Pending Ask requests use `paseo-artifacts.request` and `paseo-artifacts.document-request`. Preserve the `artifact-feedback` attachment source, `paseo-artifacts://` URLs and the `paseo-artifacts` brief provider. The attachment lookup RPC is `artifacts.context`. RPC calls are transient. Chat links rely on metadata and attachment identifiers.

## Revisions and storage

### Storage contract for v0.1.0

The workspace is the editable copy. The daemon owns the plugin’s writes to the workspace and history. Keep the plugin ID `paseo-artifacts` stable across releases and installations. The `location` constant in `server/revisions.ts` selects `$PASEO_HOME/plugin-data/paseo-artifacts/` for the active daemon profile. Tests and QA set an isolated home.

The six durable JSON formats use a top-level integer `version`. Their first version is **1**. A missing version also means 1. Each format has a single reader built with `storedFile` in `server/storage-format.ts`.

| File | Contents | Reader |
| --- | --- | --- |
| Workspace `design.json` | Design or deck metadata, board filenames and artifact ID | `designFile` |
| Workspace `spreadsheet.json` | Workbook metadata, sheet filenames and artifact ID | `spreadsheetFile` |
| Workspace `state.json` beside `design.json` | [Data saved by interactive boards](#board-data) | `stateFile` in `server/board-data.ts` |
| `<project hash>/<artifact UUID>/log.json` | Revision entries, per-workspace heads and snapshot references | `logFile` in `server/revisions.ts` |
| `<project hash>/archived/<workspace hash>` | Archive marker with project, workspace hash, display name and optional per-copy snapshot, key and ownership record | `markerFile` in `server/revisions.ts` |
| `personal.json` | `{version, records}` with stars, seen revisions and opening times per artifact | `personalFile` in `server/personal.ts` |

Check the version before interpreting the payload. Migrate supported older data in memory, then validate it. An unwrapped personal record map becomes `records`. Preserve original file bytes for revision checks and atomic replacement. Stamp the current version when writing a file. Reading a workspace or changing only a sheet’s rows leaves its existing manifest untouched. HTML, Markdown, JSON Lines rows, generated exports and derived caches do not acquire version envelopes.

A newer version raises **Made with a newer Artifacts**. Leave that file untouched. The Library keeps readable neighbors available and warns about skipped archived data. Unreadable preferences disable stars and visit tracking until recovery. A failed star write leaves the original preferences in place. Markdown has no embedded ID. If the project has a newer log, the reader can still find documents with a known history. It refuses to assign a fresh ID to an unmatched filename because that could split the document’s history.

### Identity and snapshots

Hash the Paseo project ID (falling back to the workspace directory) and the absolute workspace directory separately with SHA-256. Entries in an artifact log distinguish workspaces by that directory hash. Moving a project detaches its earlier history even when the artifact UUID travels with it.

A plugin save records before and after indexes in `objects/`. An index maps relative source names to SHA-256 hashes of the exact file bytes, with null for a missing source. Preserve existing objects on upgrade. Undo, Redo and Continue validate snapshots through the same readers as working files. Retain roughly 100 recent revisions and the latest state for every workspace. Collect unreferenced objects after the log is durable. Generated Word, Excel and PowerPoint exports stay outside history.

The SDK provides `workspace.archive.after` only. Capture sources at write time and record the marker on archive. The Library combines a live scan with snapshots from archived workspaces. Open an archive read-only or use **Continue in…** to create an editable working copy.

The Library checks snapshot references without unpacking workbook rows. If reading a saved file fails its integrity check, the card shows **Damaged archived copy**. Its size includes history shared with other workspaces. For copies with an unreadable log, Delete requires an independent archive marker recording sole ownership and a matching inventory of object names. Older markers lack that evidence, so those copies stay protected.

For format changes, keep the frozen [v0.1.0 fixture](../fixtures/v0.1.0/README.md) intact. Extend the relevant reader and exercise the original bytes with `npm test -- tests/upgrade.test.ts` and `npm run check`.

**Delete** removes the selected copy and its history after confirmation. Other workspaces, other archived copies and Git commits are unaffected. A star remains until the last copy is gone. If the files have changed since the confirmation dialog opened, the server refuses the deletion. It never follows redirected paths or removes a directory recursively.

### Current limitations

- History is local to the daemon. Git can share the working files. There is no global storage limit.
- The archived listing shows artifacts Artifacts has saved at least once; a design or sheet never changed through Artifacts doesn't appear after its workspace is archived. Saving or deleting board data counts as a change.
- Archived snapshots can miss external changes made after the last save. Deleting a worktree outside Paseo leaves no archive marker. Copies that diverge remain independent.
- Each sheet is limited to 2 MB. The row count depends on the data.
- Markdown stays plain. History is keyed by workspace and filename. Renaming a document can detach its history.
- Changes made inside a running interactive preview are temporary unless the page saves them as [board data](#board-data).

## Board data

A running interactive board can remember what someone enters. Before the page’s scripts run, Artifacts defines `boardData`:

```js
const done = (await boardData.get("done")) ?? [];
await boardData.set("done", [...done, "water"]);
await boardData.delete("done");
const keys = await boardData.list();
```

Every call returns a promise. Values are JSON, and a missing key reads as `null`. A refused or failed call rejects with a message the page can show. Inspect removes page scripts, so `boardData` exists only while a board runs in the studio, **Preview** or **Present**.

- **Path:** the page posts `{type: "artifact-data", id, op, key, value}` to its frame. `client/board-data.ts` adds the workspace, design and board, sends requests for one design in order and posts the reply with the same `id`. The page can’t name a design or a path. `server/board-data.ts` checks that the board exists and is interactive.
- **Storage:** all boards of a design share `state.json`, stored as `{"version": 1, "data": {…}}` with one line per key. Writes use the design’s lock and the last write to a key wins. A file that can’t be read is left alone and its error reaches the page. Git sees this file, so ignore it if the data shouldn’t be committed.
- **Limits:** 128 characters per key, 1,000 keys and 256 KB for the file. A refused write changes nothing. The page’s own script refuses a key or value that is too large, because Paseo drops messages over 4 MB without an answer.
- **Other windows:** a page reads when it asks. Nothing is pushed to a board that is already open.
- **History:** saved data has no revisions and Undo never changes it. The plugin store keeps the latest copy per workspace under `state/<project hash>/`, updated on each request, so **Continue in…** can bring it back after archiving. If the workspace has no history for the design, the first request that changes `state.json`, including by deleting a key or putting the stored copy back, also records a snapshot of its files, which isn’t an undo step. Changes made to `state.json` outside a board, including removing it, reach that copy the next time a board asks for data. If the workspace folder was removed and recreated at the same path, the first request or **Continue in…** puts the stored copy back, or removes `state.json` if the copy records that it was removed. It replaces or removes an existing `state.json` only if Git has the same file from before the copy was saved. Otherwise the board uses the existing file, and the older copy stays in the store until **Delete**. A folder that was never removed always uses its own `state.json`.
- **Read-only:** the server lets an archived copy read its data and refuses writes. The archived viewer and the phone show stills and run no page scripts.
- **Stills:** a board takes a new still after each answered request, also in Present. It waits until the page has settled, at most 1.5 seconds. While a board keeps saving, a still can lag behind the data if the board draws more than 50 ms after a reply, or saves more often than every 50 ms without settling. A still of a page that uses `boardData` records the hash of the data that run had seen, and only counts as current while `state.json` has that hash. Undo, a sibling board’s save or an edit on disk therefore hides it, and the focused board runs again to take a new one. A run saves no still once it has missed a change from another window, or a write or a valid read has failed, including a write the page’s own `boardData` refused. It also skips a still when it can’t find out which data is current. Inline **Stop**, leaving a slide in Present and every way out of full **Preview** (**Stop**, **Canvas**, **Back**, Escape, switching screens or hiding the tab) wait up to two seconds for a change that was just made, and for a pending request, because a board can save what it just read. Otherwise, leaving before a board has changed any data doesn’t wait. In Present, only one move waits at a time: another press replaces it instead of adding a slide, and Escape or **Exit** always wins. Everywhere else, a second press leaves at once. Stills leave out typed text.
- **Delete** removes `state.json` and every stored copy for that workspace with the design.

A page can’t send requests, but it can still send saved data out in DNS lookups and connection attempts to host names it makes up. The [limits on what to open](#boundaries-to-test) apply.

## Slides

Decks use ordered 16:9 boards in a design manifest with `kind: "deck"`. Ask can target a whole slide or an element. The manifest stores speaker notes alongside each slide. **Present** displays one slide at a time. **Export** writes a `.pptx` with one image per slide and its speaker notes. Edit the source deck in Artifacts.

## Format boundary

The internal registry pairs server operations and client editors by format key. Shared code contains runtime-neutral keys and metadata. The server never imports client components. The Markdown editor does not depend on artboard geometry.

| Shared behavior | Owned by each format |
| --- | --- |
| Library, workspace selection and recent items | Discover files and describe an entry for the list |
| Create from a brief and select a conversation | Initialize files, supply agent guidance and expose editing tools |
| Open and restore an artifact | Render the preview and editor, implement format-specific interactions |
| Report save status and changes | Validate edits, check revisions and persist the affected files |

## Editing and feedback

- Load metadata for the list and content for the open item separately. Route all filesystem reads and writes through the plugin server, including on a local desktop. Use typed RPCs for actions and a scoped change subscription or revision check for refresh. Re-read current state after reconnecting.
- Compare each edit with the revision it was based on. Serialize plugin writes per item, write atomically and recheck on-disk content before replacing it. On a mismatch keep both the local draft and new disk state accessible. Undo must respect external edits too.
- Link feedback to the artboard and stable element ID, with a location for display. A missing target should be visible to the user. Only mark pending comments as sent after the agent accepts the batch. Track resolution separately and allow reopening.
- Prefix all agent tool names with `paseo_artifacts_`. Attach them to relevant interactive sessions through the public session-open hook. Keep existing Canvas tool names, slash commands and workspace markers free of collisions.

## Boundaries to test

Resolve and validate all artifact paths on the daemon, including symlinks and nested asset references. Reject escapes, including a redirected artifact root. Verify the target workspace before writing or sending feedback.

The SDK’s `HtmlFrame` isolates agent-authored HTML. Validate messages against the active board and allowed actions. Never expose general filesystem, shell or RPC access to a page. A live page never goes into `HtmlFrame` directly. Pass it through `interactiveDocument`, which adds the guard scripts, and then `contained`, which puts it one frame deeper, where Paseo’s `frame-src 'none'` stops it from navigating. Treat the shell’s `leftMessage` as the page having tried to leave. The page can still make the browser look up and connect to an address, without a request. Only open interactive designs you trust. See the [interactive preview limits](../README.md#run-the-lisbon-interactive-preview).

This release supports local workspaces. Keep absolute filesystem paths on the daemon.
