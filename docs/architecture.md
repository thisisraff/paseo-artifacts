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
- An **App** is a screen with `source` instead of `html`, in format `app` or added to a design. It passes the same `checkApp` as in a brief. `mode: "component"` is set on the way to storage, so agents never send it. A page can’t become an App or the other way round, and slides can’t be Apps.
- **Check** opens an App in the runtime the studio uses and draws it at its own width and at 480px, the panel beside a chat. It grows the picture to the App’s full length, up to 4,000px. The App starts with no saved data, and nobody clicks in it. The runtime reports a crash in a message, which the page throws again so that the check lists it. An App that never ends its first render fails after 10 seconds.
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
- The workspace root `artifacts/` contains `designs/`, `documents/` and `spreadsheets/`. Designs and decks use `design.json` and the `.html` or, for Apps, `.tsx` filenames it references. Documents are plain `.md` files. Workbooks use `spreadsheet.json` and the referenced `.jsonl` files, with one line per row. Keep filenames and manifest references in sync.
- The agent tool prefix is `paseo_artifacts_`. Every interactive workspace chat has `paseo_artifacts_create`, `paseo_artifacts_revise` and `paseo_artifacts_inspect`. Designs and decks use `paseo_artifacts_render`, `paseo_artifacts_read`, `paseo_artifacts_patch` and `paseo_artifacts_resolve`. Documents use `paseo_artifacts_write_document` and `paseo_artifacts_read_document`. Sheets use `paseo_artifacts_read_spreadsheet`, `paseo_artifacts_edit_spreadsheet`, `paseo_artifacts_import_spreadsheet` and `paseo_artifacts_export_spreadsheet`.
- Paseo stores agent metadata under `paseo-artifacts.enabled`, `paseo-artifacts.format`, `paseo-artifacts.latest` and `paseo-artifacts.attached`. Paseo stores the plugin’s host setting `creating` with its values `automatic` and `pill`. Pending Ask requests use `paseo-artifacts.request` and `paseo-artifacts.document-request`. Preserve the `artifact-feedback` attachment source, `paseo-artifacts://` URLs and the `paseo-artifacts` brief provider. The attachment lookup RPC is `artifacts.context`. RPC calls are transient. Chat links rely on metadata and attachment identifiers.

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

Check the version before interpreting the payload. Migrate supported older data in memory, then validate it. An unwrapped personal record map becomes `records`. Preserve original file bytes for revision checks and atomic replacement. Stamp the current version when writing a file. Two formats have a version **2**, written only for a design that holds an App: its `design.json` and its `log.json`. The log needs it because an older Artifacts would read a `.tsx` name in a snapshot as damage. Reading a workspace or changing only a sheet’s rows leaves its existing manifest untouched. HTML, App source, Markdown, JSON Lines rows, generated exports and derived caches do not acquire version envelopes.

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

A running interactive board can remember what someone enters. Apps use the same data through [`useBoardData`](#saved-data-in-an-app). Before the page’s scripts run, Artifacts defines `boardData`:

```js
const done = (await boardData.get("done")) ?? [];
await boardData.set("done", [...done, "water"]);
await boardData.delete("done");
const keys = await boardData.list();
```

Every call returns a promise. Values are JSON, and a missing key reads as `null`. A refused or failed call rejects with a message the page can show. Inspect removes page scripts, so `boardData` exists only while a board runs in the studio, **Preview** or **Present**.

- **Path:** the page posts `{type: "artifact-data", id, op, key, value}` to its frame. `client/board-data.ts` adds the workspace, design and board, sends requests for one design in order and posts the reply with the same `id`. The page can’t name a design or a path. `server/board-data.ts` checks that the board exists and is interactive or an App.
- **Storage:** all boards of a design share `state.json`, stored as `{"version": 1, "data": {…}}` with one line per key. Writes use the design’s lock and the last write to a key wins. A file that can’t be read is left alone and its error reaches the page. Git sees this file, so ignore it if the data shouldn’t be committed.
- **Limits:** 128 characters per key, 1,000 keys and 256 KB for the file. A refused write changes nothing. The page’s own script refuses a key or value that is too large, because Paseo drops messages over 4 MB without an answer.
- **Other windows:** a page reads when it asks. Nothing is pushed to a board that is already open.
- **History:** saved data has no revisions and Undo never changes it. The plugin store keeps the latest copy per workspace under `state/<project hash>/`, updated on each request, so **Continue in…** can bring it back after archiving. If the workspace has no history for the design, the first request that changes `state.json`, including by deleting a key or putting the stored copy back, also records a snapshot of its files, which isn’t an undo step. Changes made to `state.json` outside a board, including removing it, reach that copy the next time a board asks for data. If the workspace folder was removed and recreated at the same path, the first request or **Continue in…** puts the stored copy back, or removes `state.json` if the copy records that it was removed. It replaces or removes an existing `state.json` only if Git has the same file from before the copy was saved. Otherwise the board uses the existing file, and the older copy stays in the store until **Delete**. A folder that was never removed always uses its own `state.json`.
- **Read-only:** the server lets an archived copy read its data and refuses writes. The archived viewer and the phone show stills and run no page scripts.
- **Stills:** a board takes a new still after each answered request, also in Present. It waits until the page has settled, at most 1.5 seconds. While a board keeps saving, a still can lag behind the data if the board draws more than 50 ms after a reply, or saves more often than every 50 ms without settling. A still of a page that uses `boardData` records the hash of the data that run had seen, and only counts as current while `state.json` has that hash. Undo, a sibling board’s save or an edit on disk therefore hides it, and the focused board runs again to take a new one. A run saves no still once it has missed a change from another window, or a write or a valid read has failed, including a write the page’s own `boardData` refused. It also skips a still when it can’t find out which data is current. Inline **Stop**, leaving a slide in Present and every way out of full **Preview** (**Stop**, **Canvas**, **Back**, Escape, switching screens or hiding the tab) wait up to two seconds for a change that was just made, and for a pending request, because a board can save what it just read. Otherwise, leaving before a board has changed any data doesn’t wait. In Present, only one move waits at a time: another press replaces it instead of adding a slide, and Escape or **Exit** always wins. Everywhere else, a second press leaves at once. Stills leave out typed text.
- **Delete** removes `state.json` and every stored copy for that workspace with the design.

A page can’t send requests, but it can still send saved data out in DNS lookups and connection attempts to host names it makes up. The [limits on what to open](#boundaries-to-test) apply.

## Slides

Decks use ordered 16:9 boards in a design manifest with `kind: "deck"`. Ask can target a whole slide or an element. The manifest stores speaker notes alongside each slide. **Present** displays one slide at a time. **⋯ → Export to PowerPoint** writes a `.pptx` with one image per slide and its speaker notes. Edit the source deck in Artifacts.

## Apps

An App is one React component that runs in an interactive board’s frame. It opens running and fills the studio’s tab, with a read-only Code view beside the preview.

### When an artifact is an App

**App** is a type in New artifact, stored as a design. **Auto** looks at what the description asks for, which is the part before its first “for”, “with”, “about” or similar word. It picks App when that part names something that works: dashboard, calculator, converter, tracker, timer, quiz, game, kanban, simulator, estimator, interactive, charts, React or Recharts. After such a word they count only if nothing else is asked for: “something with charts” is an App, “a privacy policy for a habit tracker” isn’t. “App” and “tool” count only when they are the thing to make, as in “a to-do app” or “build a tool that renames photos”. They don’t count in “a README for our tool” or “app icon”. A word for another kind in the same part wins, such as mockup, wireframe, poster, prototype, slides, report or spreadsheet. “Tracker” beside spreadsheet words such as budget or CSV stays a spreadsheet unless the description asks for charts. Everything else follows the older rules, with Design as the default. `suggestFormat` in `shared/new-artifact.ts` holds the rule and its tests list the examples.

The chosen type decides what the agent makes first. In later requests the agent may add an App to a design when the request needs one. The Library labels a design **App** when its first screen is one, since that screen is also the card’s picture.

### Source and saving

An App is a design board with `mode: "component"`. Its TypeScript source is `<id>.tsx` beside `design.json`. History, Undo, archives and **Continue in…** treat that file like a board’s HTML.

Agents pass `source` instead of `html` to the render tool and change it with exact find and replace. `checkApp` in `server/app.ts` checks the source before anything is written, and a refused save leaves the last version in place. It refuses:

- syntax errors, with line and column
- imports other than `react`, `recharts` and `artifacts`
- names those modules don’t export, with the list of names they do
- a missing default export
- names that are used but never defined, all in one message with their lines
- source over 100,000 characters, about what one tool call can carry
- code nested so deep that the parser runs out of stack, or that takes over 2 seconds to check

The check for undefined names uses the scopes Sucrase already records and the browser names in `exports.json`, which come from TypeScript’s library files. It doesn’t check types, so those mistakes fail when the App runs. Only the source is stored.

A board can’t switch between HTML and App, because Undo restores contents but never adds or removes a file. Apps have no slides, controls or element edits.

### Runtime

`server/app-runtime/runtime.js.gz` holds React, Recharts and Tailwind’s browser build, 1.2 MB unpacked. `scripts/app-runtime.mjs` builds it and `exports.json`, the names an App may import, from the pinned packages. After changing the script or those packages, run `node scripts/app-runtime.mjs` and `node scripts/notices.mjs`, then commit the results. A test fails if a built file is out of date.

- The server bundle contains the file, because Paseo’s plugin compiler inlines it as bytes. It stays compressed until the first App opens. The client asks for it by hash through `artifacts.app.runtime` once per page load, so the client bundle doesn’t grow.
- Sucrase compiles the component on the server, in a worker thread. Its time can double with each nested level, so `server/app.ts` stops the worker after 2 seconds and other workspaces stay responsive. Answers are cached by source hash. A timeout is tried again after a minute. The worker’s code is `server/app-check.ts`, which `scripts/app-runtime.mjs` builds into `check.js.gz`.
- The sandbox has no `allow-forms`, so the browser drops a submission before the page hears of it. `scripts/app-forms.mjs` sends the `submit` event itself, after the usual validity check, so `onSubmit` and form actions work. Nothing is navigated.
- A still leaves out what only works while an App runs: forms become plain elements, and outside links, remote images, SVG animations and repeated IDs are dropped. The rules for boards then apply to what is left.
- An App runs in the same shell, sandbox and network policy as other interactive boards, with the same [limits](../README.md#run-the-lisbon-interactive-preview). Links, frames and plugins it draws become empty elements that report `error` once they’re in the page, because React waits for a stylesheet before it draws. Only one runs at a time, and none starts while its tab is hidden. One that already runs keeps its state there, until another preview starts.

### Saved data in an App

```tsx
import { useBoardData } from "artifacts";
const [items, setItems, status] = useBoardData("items", []);
setItems((items) => [...items, "Towel"]);
```

`useBoardData` works like `useState` on one key of the design’s [board data](#board-data), with the same storage, limits and rules. It has a module of its own because React doesn’t export it. An App that is copied elsewhere then fails on that import and not later.

- **Status:** `status.state` is `loading`, `saving`, `saved` or `refused`. `status.message` holds the text to show for a refusal, such as a full store or a read-only copy, and is empty otherwise. A refused value stays on screen, and the next change saves it too.
- **Early changes:** a change made before the saved value has loaded never replaces it unseen. A function is applied to the saved value when it arrives. A plain value is dropped if something was saved, with a message when loading had failed. That change also retries the load.
- **Values:** plain JSON. A `Map` or `Set` throws, because JSON would turn it into `{}`. `setItems(undefined)` deletes the key. `setItems(null)` counts as nothing saved too, so it reads back as the initial value. To remember “none”, save something else, such as `""` or `{ choice: null }`. Components that use the same key share one value.
- **Requests:** the frame gets `boardData` only if the compiled App names `useBoardData`. Other Apps ask for nothing. The studio looks at the App’s own code, because React’s `clipboardData` contains the word `boardData`.
- **Stills** carry the hash of the data they show and count only while it matches, as on boards. A broken App keeps its last still whatever the data is.
- **Loading:** when a read takes longer than 0.4 seconds, the studio shows **Loading saved data…** over the App, which looks empty until then.
- **Clear saved data** is in the App’s **⋯** menu, with a confirmation. It’s for an App that fails on every open because its saved data has an older shape. The studio closes the App first, waits for its last changes and then removes `state.json` and empties its stored copy, for every screen of the design. It also removes a file that can’t be read, but refuses one from a newer Artifacts. The same App open in another window can save its own data again. A page can’t ask for this.
- **Old data in a crash:** **Fix with agent** says that saved data may not match the code. It lists the keys that appear in the App’s source and only counts the others, because a key made from data can hold what someone typed. It never includes values.
- **Read-only copies:** the archived viewer and the phone show the still and don’t run the App.

`scripts/app-data.mjs` is the hook. It’s bundled into the App runtime.

### Pins

Choose **Comment** above a running App to pin its parts. The App keeps running, but clicks, touches, the wheel, keys and focus changes no longer reach its code: pointing outlines a part and a click opens a new pin. Choose **Comment** again or press Escape to use the App. Scrolling works in both. While you comment, Tab also reaches parts that aren’t controls, such as charts, and Enter pins them.

A part is an element with a `data-art-id`. `scripts/app-inspect.mjs` runs in the App’s frame before the App. It reports where the parts are and which one was clicked, and `client/app-pins.web.tsx` draws the markers over the frame. App code can forge those messages, so they only place markers and open an empty pin. It can’t keep its clicks while **Comment** is on: the frame obeys only what the shell passes on, which is only what the studio sent, and uses the browser’s own event methods. An App’s own messages reach the studio only through the shell. It can still switch **Comment** off for itself by sending `app-exit`, which affects only that App. The server checks that the source can have the ID before it saves one. When several parts share an ID, only the first can be pinned. The frame reports at most 500 parts. A part after those can still be pinned and sent, but it gets no marker and says **Not showing**.

Pins are stored, sent and restored like a design’s. Each new pin has a `draft` ID, so one that is sent again after a lost reply isn’t saved twice. **Ask** adds what the part showed, its lines in the source and the names it uses. `server/app-blocks.ts` finds those in Sucrase’s tokens, in the same worker as the checks above:

- A pin is **Resolved** only if the part’s code changed, or code in the same file that it draws from: components, data, state and values passed to it. Later writes to those count too: an assignment, a method that changes a list, map or set, such as `push` or `sort`, and a call of a state setter. Imports, types, comments and spacing don’t count, but spaces inside text and strings do.
- For a part inside a component, only the props it draws count, and only when read as `{ title }`, `{ title: name }` or `props.title`. Props read in other ways, such as `...rest`, aren’t followed. Values passed as `<Card {...data} />` count as a whole, unless the prop is named after them.
- Tokens can’t show everything that may change a part, such as a write through another name, what decides if a write runs, or a condition around the part. Such a change never makes a pin **Resolved**. When the agent finishes, the pin says **Check result**, that it may have changed. It says **Not done** only if the App’s source is still the same.
- IDs made in code, such as `{"kpi-" + id}`, can’t be told apart in the source. Pins on them share one answer. The same goes for IDs in an object, such as `<p {...attrs}>` or `createElement`.
- A change elsewhere in the same data counts too, such as another key of one object, another row of one list, or `Card.Row` for a part that draws `Card`. The pin then says **Resolved** although its own part looks the same.
- **Element removed** means the source can no longer have the ID. **Not showing** means the running App doesn’t have the part on screen, such as on another tab.

### Errors

The runtime posts `app-started` after React’s first render. The frame’s own load event comes earlier, so it can’t tell a start from a loop.

Previews share a browser process, so one frozen App would block all others, even from a hidden tab. The studio sends a running App `app-ping` every second and removes it once the first unanswered ping is 4 seconds old. An App can work for up to 4 seconds at a time, and a frozen one goes after 4 to 5. The next preview then waits in `client/recovery.web.tsx` until the process is free.

The frame reports a problem as `{type: "app-error"}`. App code can forge that message, so `shared/app-error.ts` checks its shape and size and accepts one report of each kind per run.

| What failed | What the studio shows |
| --- | --- |
| A click handler or promise | The App keeps running under a banner |
| A stylesheet React waits for | The App draws without it, under a banner that points to Tailwind |
| Rendering, after something was drawn | The last screen, dimmed, under a banner |
| The first version | An empty state that points to **Fix with agent** and **Show code** |
| A first render that takes over 6 seconds, such as an endless loop | The last good still under a banner |
| Nothing: it runs but its screen is empty | A quiet note, until something is drawn |
| Opening another page | The last good still under a banner. No request leaves |
| Freezing later, such as an endless loop in a click handler | The last good still under a banner. A hidden App stops quietly and restarts when its tab is back |
| Compiling, after an edit on disk | The newest version in History that compiles, with a note saying so |

`scripts/app-error.mjs` turns the error into a message, line and component. React’s production build reports numbered codes, so `scripts/react-errors.json` holds the text for the 85 it can throw. The table adds about 12 KB.

**Fix with agent** attaches the error to the artifact’s chat through the same request as Ask, quoted as data. The person sends it. Text already in the chat box stays, also when attaching fails.

The Library and Quick look never run an App. They show its last good still, tagged **Needs a fix** if the current version crashed, never started or doesn’t compile. The tag shows without a still too.

Run `node --import tsx --import ./tests/bytes.mjs scripts/qa-app.mjs` for a headless check on a disposable Paseo. It writes screenshots to `.qa/app/`. Add `studio`, `errors`, `tabs`, `freezes` or `pins` to run one part. All five can run at once, in about a minute.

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
