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

## From an ordinary chat

Paseo attaches tools only when a chat opens, so every interactive workspace chat gets `paseo_artifacts_create`, `paseo_artifacts_revise` and `paseo_artifacts_inspect` then. No brief, Ask or reload is needed. `server/submission.ts` holds the shared lifecycle and `server/submission-formats.ts` the part each format owns. Both use the same validation, storage and history as the editors. The other spreadsheet tools stay available.

- **Create** sends a complete artifact with a request ID chosen by the agent. The chat ID and request ID decide the end of its name. Repeating a request finds that artifact again, including after a restart, and never writes over later edits.
- **Revise** needs an artifact ID and the revision its changes are based on. All changes in a call are saved together or not at all. Nothing falls back to the latest artifact.
- The tools that briefs and Asks name (`render`, `patch`, `write_document` and `edit_spreadsheet`, with their readers) stay. They go through the same record of what a chat has read (`server/guarded.ts`), so every tool an agent has follows that rule. Other chats are pointed to **Inspect** and **Revise**, which find an artifact by its title.
- **Inspect** lists artifacts, 100 at a time, or reads one, whole or in part. A read that’s too long is refused with a way to read less.
- The chat shows a card for what it made (`card` in `paseo-artifacts.latest`). That card is never an edit target. `paseo_artifacts_render` and `paseo_artifacts_read` fall back only to `paseo-artifacts.attached`, the design of the last brief or read Ask, and `render` refuses another design’s title.
- A **rejected** call saved nothing. It lists up to 40 problems, each with a code, its place, an explanation and a fix, and says when there are more. `board.ts` holds one set of HTML rules. Editing stops at the first broken rule, while create and revise collect them.
- A **conflict** means the artifact changed after the given revision. The reply names the current one. Pins and the end of a brief also change `design.json`, so a design is compared without them, and an earlier revision still counts if nothing else changed. A spreadsheet edit that only sets cells is still saved on a newer revision when nobody else changed the rows it writes, the rows its formulas refer to, the header or the header of another sheet its formulas read, and no formula someone else wrote refers to the rows it writes. The header is everything through the first row with two cells, both in the given revision and now. The reply then says that other rows changed. The host remembers in memory which rows each save wrote and where the headers ended before it. An insert, an undo, a change on disk or a restart breaks that record, and then it’s a conflict. The studio’s cell edits follow the same rule. The tools of a brief or an Ask also return a `sourceRevision`, which belongs to one screen. **Revise** and **Check** refuse that one with `screen-revision` and name the revision they need.
- A change may only replace content that the chat has seen. `server/seen.ts` keeps, for each chat, a hash of every part it last read or wrote: a screen, a slide’s notes, the slide order, a sheet row or a document. A part that was read in pieces is known only in those places. If someone changed a part since, or the chat never read it, the call is refused with `read-first` and says what to read. A revision copied from another reply doesn’t help. The record is in `seen/` in the plugin’s storage, so it survives a restart. If it can’t be read, the agent has to read again.
- Repeating a revision whose reply was lost returns the saved result while the daemon keeps running. After a restart the same call is a conflict.
- A deck can arrive in several calls. `planned` in `design.json` keeps the intended number of slides until they’re all there, and every reply says how many are missing. An added slide starts a new undo history, so a call that also changes another slide is refused and has to be sent as two.
- A formula that can’t be read rejects the call. A formula that calculates to an error is saved and listed in `formulaErrors`.
- **Import image** copies one PNG, JPEG, WebP or GIF of up to 5 MB from the workspace into `images/` in the plugin’s storage, named by the hash of its content. Its type comes from its bytes, not its name. A cut-off file is refused, and so is a damaged PNG, which is decoded for that. A JPEG, WebP or GIF with damage in the middle is imported, and Chrome reports it as loaded, so only looking at the picture finds it. A GIF with a frame larger than its header says is refused, because a browser would show it at the frame’s size. A picture takes up to 25 megapixels and all pictures of a design together up to 100, since each pixel takes 4 bytes of memory once it’s shown. A page holds only `artifact-image:<hash>.<type>`. The viewer fetches the bytes with `artifacts.image`. History, copies and archives need nothing more on the same host. Pictures aren’t removed, and a workspace copied to another host shows them as missing.
- **Check** draws up to six screens of one exact revision with the Chrome, Chromium or Edge that’s installed, or the one in `CHROME_PATH`. `server/browser.ts` starts it headless with a throwaway profile and no network, one job at a time, with limits on time and memory, and stops it after every job. A design has the status `preview-checked` only when all its screens were drawn from the revision that’s still saved. Otherwise it’s `validated`, with the reason there’s no preview, or `stale`. A screen that fails later on the same revision takes that status away again. Memory is measured twice a second, so a shorter peak goes unseen, and the limits on pictures keep them from causing one. The memory limit doesn’t apply on Windows.
- An agent can open a picture only as a file in its workspace. Those files go in `artifacts/.previews/`, which Git ignores. The newest 12 for each artifact stay, along with every one of the revision being checked, and they go when it’s deleted. The reply gives their full paths, because file searches skip ignored and hidden folders.
- A saved result says that its appearance wasn’t checked. Passing the rules says nothing about how a page looks.
- With automatic creation off, a valid create call saves nothing until the user has replied to the offer.

## Workspace files

Use one `artifacts/` root under the selected workspace. For a trip example, the intended layout is

```text
artifacts/
  designs/
    travel-planner/
      design.json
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
- The agent tool prefix is `paseo_artifacts_`. Every interactive workspace chat has `paseo_artifacts_create`, `paseo_artifacts_revise` and `paseo_artifacts_inspect`. Designs and decks use `paseo_artifacts_render`, `paseo_artifacts_read`, `paseo_artifacts_patch` and `paseo_artifacts_resolve`. Documents use `paseo_artifacts_write_document` and `paseo_artifacts_read_document`. Sheets use `paseo_artifacts_read_spreadsheet`, `paseo_artifacts_edit_spreadsheet`, `paseo_artifacts_import_spreadsheet` and `paseo_artifacts_export_spreadsheet`.
- Paseo stores agent metadata under `paseo-artifacts.enabled`, `paseo-artifacts.format`, `paseo-artifacts.latest` and `paseo-artifacts.attached`. Paseo stores the plugin’s host setting `creating` with its value `automatic`. Pending Ask requests use `paseo-artifacts.request` and `paseo-artifacts.document-request`. Preserve the `artifact-feedback` attachment source, `paseo-artifacts://` URLs and the `paseo-artifacts` brief provider. The attachment lookup RPC is `artifacts.context`. RPC calls are transient. Chat links rely on metadata and attachment identifiers.

## Revisions and storage

### Storage contract for v0.1.0

The workspace is the editable copy. The daemon owns the plugin’s writes to the workspace and history. Keep the plugin ID `paseo-artifacts` stable across releases and installations. The `location` constant in `server/revisions.ts` selects `$PASEO_HOME/plugin-data/paseo-artifacts/` for the active daemon profile. Tests and QA set an isolated home.

The five durable JSON formats use a top-level integer `version`. Their first version is **1**. A missing version also means 1. Each format has a single reader built with `storedFile` in `server/storage-format.ts`.

| File | Contents | Reader |
| --- | --- | --- |
| Workspace `design.json` | Design or deck metadata, board filenames and artifact ID | `designFile` |
| Workspace `spreadsheet.json` | Workbook metadata, sheet filenames and artifact ID | `spreadsheetFile` |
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
- The archived listing shows artifacts Artifacts has saved at least once; a design or sheet never changed through Artifacts doesn't appear after its workspace is archived.
- Archived snapshots can miss external changes made after the last save. Deleting a worktree outside Paseo leaves no archive marker. Copies that diverge remain independent.
- Each sheet is limited to 2 MB. The row count depends on the data.
- Markdown stays plain. History is keyed by workspace and filename. Renaming a document can detach its history.
- Changes made inside a running interactive preview are temporary.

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

The SDK’s `HtmlFrame` isolates agent-authored HTML. Validate messages against the active board and allowed actions. Never expose general filesystem, shell or RPC access to a page. Network access is restricted, but a running page can still send a request by navigating itself. Only open interactive designs you trust. See the [interactive preview limits](../README.md#run-the-lisbon-interactive-preview).

This release supports local workspaces. Keep absolute filesystem paths on the daemon.
