# Developing and testing Artifacts

For setup, tests and a disposable Paseo instance, start with [Development](#development). Run commands from the repository root. See [the README](../README.md) for installation and everyday use.

## Read on Android

Connect Paseo to the host with Artifacts installed. Each device needs its own approval. If **Artifacts** is missing from the sidebar or appears blocked, open **Settings → Plugins → Artifacts → Allow on this device**, then return to the sidebar. Paseo controls this permission and does not load the plugin before approval.

Open **Artifacts** in the sidebar and choose a design or Markdown document in the Gallery. Live files open in the workspace’s Artifacts tab. Use the file menu to switch files or the sidebar to return to the Gallery. Archived files open directly from their saved snapshots. Tap **Back to gallery** to return.

The board menu and arrows step through one board at a time. Swipe vertically to read long pages. An interactive page that declares `<meta name="viewport" content="width=device-width">` is laid out at the phone’s width, with its text at the size you gave it. If something in it is wider than the phone, the whole page is zoomed out to fit. Other pages, Apps, boards and slides keep their own width and are scaled to the pane.

Interactive boards and Apps show a saved still and run no page scripts. After a change, the phone keeps the last still, with a line that says when it was saved and that the page has changed since. It is replaced when that version has run on desktop or web. If there is no still at all, open the board on desktop or web to capture it, then tap **Retry** on Android. In a phone browser, a design with one page scrolls by touch in **Inspect** and while it runs. A version archived without a still may have no preview. Creation, editing, feedback and export remain on desktop and web.

## Make an App with a real agent

Start `npm run qa -- --agent`, open the printed URL in a private window and choose **New artifact**. Choose **App** and describe something that works, such as “a loan calculator with a payoff chart”. Click **Create**. The App opens running in the studio beside the chat, and its Library card says **App**.

Choose **Comment**, click a chart and type “Make this a line chart”. Press Enter, choose **Ask** and send the message. Only that chart changes and its pin shows a check mark.

`scripts/qa-app.mjs` checks running, failing, repairing and pinning Apps, and keeping their data, without an agent. See [Errors](architecture.md#errors) for how to run it.

## Run the Lisbon interactive preview

Use `npm ci` and `npm run qa -- --lisbon`. Open the printed loopback URL in a private window. Allow Artifacts, then choose **Artifacts → Travel / Studio → Lisbon workspace**. The itinerary starts automatically on first open. If you return to a saved still in **Inspect**, choose **Run** to make it live. The workspace and its chat inside the frame are a simulation with synthetic data.

1. Select lunch on day two. Choose **Edit stop**, type a draft title and leave it unapplied. Switch the prototype’s file picker to **Budget.xlsx**, edit a planned amount and press Enter. Return to **Lisbon itinerary**.
2. Maximize the real Paseo pane, leave a draft in the simulated composer, switch themes and restore the pane. At compact width use the prototype’s **Chat** and **Artifact** controls. Check the draft and lunch selection.
3. Choose **Ask** on the lunch inspector and send “Move lunch to 13:30.” inside the prototype. Check that the museum stays at 15:00 and try **Undo**.
4. **Stop** removes the running frame and shows a still. **Run** and **Restart** start a fresh session. After a source change, including Undo or Redo, the focused board opens in **Inspect** if a validated still matches that version and its saved data. Otherwise it runs automatically to capture one. In-preview changes are lost unless the page saves them with [`boardData`](architecture.md#board-data). The Lisbon prototype doesn’t. Open the info control beside **Restart** for the navigation warning.

Choose **Preview** for a fresh live session at the board’s authored size. Scroll to see the rest or toggle **Fit width** without restarting. Paseo’s **Maximize pane** gives the preview more room. **Restart** resets the session. **Stop**, **Canvas** and Escape return to the same canvas view in Inspect. In a mixed design, a static screen’s link can open an interactive board live. **Back** stops it and returns to the preceding screen.

After **Stop**, Inspect lays out the latest validated snapshot at the board’s authored size. Page scripts are absent. Finite animations and transitions show their end state. Infinite animations stay paused. Only the static editor’s measurement code runs. An unfocused board without a still shows its title and **Run**. If a capture fails, **Stop** still ends the run.

Click a block in Inspect. Source elements with a stable `data-art-id` support normal editing. Each capture keeps up to five distinct source versions for undo and redo. Hand edits can retain up to 16 previous versions between captures. The combined history is limited to 1.5 MB per board. Generated blocks support **Pin** and **Ask** only. Feedback includes a rendered ID when available, tag, role, short visible text, nearest named ancestor and a zero-based child path. Without a rendered ID, changing the text or removing the element can leave a missing target. For generated pins, resolution checks that the generator script changed. Check the next capture to verify the result.

In the Artifacts toolbar, choose **Ask**. A single interactive board is selected for Ask automatically. For an imported design without a chat, start a chat in the same workspace, choose it in **Ask**, then choose **Ask** again to attach the board and file. Send the request in Paseo. The agent reads the attached board and renders against its current source revision. A successful revision links the replacement chat to the design. If a revision fails validation, focus stays on the affected board with its error.

The Lisbon fixture in `fixtures/lisbon` is a self-contained interactive board. It uses inline CSS and JavaScript and stable `data-art-id` values for feedback.

**Run only trusted, self-contained prototypes with sample data.** Static HTML remains the default. A render must explicitly declare `screen.mode: "interactive"` for a scripted board. This is stored on the board in `design.json`. Opening or focusing an interactive board can execute page scripts immediately if that version has no valid still. So can a change to the focused board’s saved data, unless you pressed **Stop**. The Library and file picker never start a run. Focusing another board returns the previous board to Inspect. One interactive board runs at a time. Switching discards in-preview state the page hasn’t saved. There is no editor runtime inside the running page. Its only bridge is [`boardData`](architecture.md#board-data), which reads and writes that design’s saved data. Both HtmlFrame domain lists are empty. CSP alone does not stop WebRTC, so the preview disables its constructors before page scripts run. It also makes sure the page can’t create `link`, `iframe`, `frame`, `object`, `embed` or `fencedframe` elements: link hints such as `prerender` and `preconnect` escape the CSP, and a child frame has its own WebRTC. The page itself runs one frame inside a small shell, where the browser refuses every attempt to open another page before it sends a request, and the preview stops with “Navigation detected”. One limit remains: **a board can still send data out in DNS lookups and connection attempts to host names it makes up.** Chrome looks up and connects to each address before it refuses to open it. No request is sent, but a page that kept trying made almost 1,000 connections in one burst, each to a host name of about 200 characters. That is about 190 KB of data. This was measured in Chrome 159 with loopback listeners and Chrome’s network log. Blocking elements in inserted HTML relies on Trusted Types, so a browser without it only blocks elements made with `createElement` and the newer HTML methods. Keep secrets out of the page and its inputs.

The Library and file picker show the first interactive board’s latest validated snapshot or an **Interactive** label. Each loaded frame can supply one untrusted still at startup and one after each answered `boardData` request, up to 256,000 characters each. The capture strips scripts, clears typed text and keeps ticked boxes. The daemon checks the board and source hash, validates the snapshot as static HTML and caches it under `$PASEO_HOME/plugin-data/paseo-artifacts/posters/`. On every read the daemon checks the current source hash and validates the still again. If the current version has no valid snapshot, the old one stays hidden. Posters are inert SVG images with no browsing context. They scale from the captured viewport size. Opening a poster or receiving a source or capture change triggers a read. Where directory watches are unavailable, the daemon checks file timestamps locally. Changes after the last capture don’t appear in the still.

A page can supply a misleading but valid snapshot. Treat posters as untrusted illustrations. They do not prove what the program runs.

Run `npm run qa -- --lisbon --smoke` for the Chrome walkthrough, script failure, six-second startup timeout, Retry and loopback HTTP and UDP checks. The smoke also opens six boards with an eight-second startup stall. It accepts blocked `localStorage` and `sessionStorage`, or the empty in-memory copy that Paseo 0.22.0 gives each run, and fails if anything a board writes outlives its run, reaches another board or design, or lands in Paseo’s own storage. Captures are in `.qa/j2a1/`. Chromium can share a renderer across frames. A loop can temporarily stall a static board. Stop or the six-second startup timeout removes all Artifacts board frames. The next board waits for a fresh sandboxed frame to answer a probe before its own startup timer begins. Recovery continues automatically while the host stays responsive. A separate panel retaining a blocked renderer can delay recovery until that panel closes. The startup timeout cannot detect a loop after load, so use **Stop** in that case. Host timers and Stop depend on a responsive host renderer. If the whole renderer blocks, close the disposable browser and reopen QA. Run `npm run qa -- --smoke` separately for static Design and Markdown.

For the hang regression only, run `npm run qa -- --lisbon --smoke --hang-check`. This intentionally loops in a disposable Chrome instance under a separate watchdog. The test holds a blank sandbox open for 10.5 seconds after Stop. Check that a static sibling recovers, then that switching directly to Lisbon recovers, both without Retry.

## Try Markdown Documents

Run `npm ci` and `npm run qa` for a disposable workspace. Under the printed Travel directory, create `artifacts/documents/packing-list.md` with a heading and a few checklist items. Open **Artifacts → Travel / Studio**, refresh and select the document. Choose **⋯ → Edit source** to edit the Markdown on web or desktop. **Preview** shows your draft immediately. Use **Artifact file** to open the design and return. The tab keeps each document’s draft, selection, view and scroll positions.

Choose **Save** or press **Cmd+S** or **Ctrl+S**. The file stays plain UTF-8 Markdown, up to 2 MB. Reopen it from the Library to check your changes. If a save fails, fix the cause and choose **Retry**. In Source, **Cmd+Z** or **Ctrl+Z** undoes a word or typing burst. Use Shift with the shortcut to redo. The toolbar’s **Undo** and **Redo** work on saved revisions when there’s no draft.

For generation, read the [sign-in details](#create-a-design-with-a-real-agent) and start `npm run qa -- --agent` instead. Choose **New artifact → Document**, select a Codex model that supports tools and submit “write a packing list for the trip”. In an existing idle chat, choose **Artifact → Document** to use that chat’s settings. The agent calls `paseo_artifacts_write_document` to create one new file under `artifacts/documents/`. The first level-one heading supplies the new filename and title. Files without a heading appear under their filename in the Library. Revision history lives outside the workspace. To retry a stopped creation, start a new Document brief.

### Request a revision and handle external edits

1. Change a heading and a checklist item, preview the formatting and save. Select a passage while editing the source or a unique phrase in the preview. Use the source for repeated phrases or selections that cross formatting.
2. Choose **Ask**. If the original chat is unavailable, choose an idle chat in this workspace, then choose **Ask** again. Check the removable attachment for the document and line range. Type your request in Paseo’s composer and send once. For example, ask for a section on rainy weather.
3. Watch the document refresh and try **Undo** and **Redo**. The editor checks the file every 1.5 seconds while open. Tool writes show **Updated by agent**. Direct file edits, including an agent writing outside the tool, show **Updated from disk**.
4. Make an unsaved edit and change the same file on disk. **Compare** shows both versions. **Keep editing** leaves the conflict marked and **Review** reopens it. **Keep mine** asks for confirmation before replacing the disk version. **Take theirs** stores your draft in history and keeps the current disk file. **Undo** restores that draft to disk and **Redo** brings back the other version.
5. Return to the Library and reopen the document and the design. In Paseo 0.21.5 ordinary file links in chat open the native file viewer. The plugin SDK has no handler to redirect those links into the workspace panel, so the agent is asked to identify the document by its title in Artifacts.

### Diagrams and SVG

Add these two blocks to a document and open **Preview**.

````md
```mermaid
flowchart LR
  A[Merge] --> B{Checks pass?} -->|Yes| C[Deploy]
```

```svg
<svg viewBox="0 0 320 120"><title>Blue circle</title><circle cx="160" cy="60" r="50" fill="#2563eb"/></svg>
```
````

Both show as pictures in Preview, Quick look and archived copies, on desktop, web and phone. The background is white in both themes. The plugin server draws them to PNG in a worker with its bundled Mermaid, SVG renderer and fonts. Scripts and event handlers in an SVG do nothing, and nothing is fetched.

A picture gets 3 seconds and 1 GB of memory, and a document 15 seconds. One that needs more, or makes the renderer crash, stops there and stays as code with a reason, while the page, other artifacts and the rest of the plugin keep working. If a document runs out of time, choose **Try again** under a picture that had no turn. A PNG is at most 4 million pixels and 3 MB. Preview and Word draw the first 100 pictures in a document and leave the rest as code.

Break either block. A short reason appears below it. An SVG then shows as code. For a diagram, Preview may still show the drawing Paseo makes itself, and the reason says that Word gets the code. If the server can’t be reached in time, Paseo’s own renderer shows the block, with “Couldn’t reach the drawing service.” and **Try again**.

A diagram shrinks to fit a narrow pane, down to 60% of its size, or 80% for a Gantt chart, whose labels are small. Below that it scrolls sideways, with a scrollbar under it. An SVG is always shown whole.

Choose **⋯ → Export to Word**. The `.docx` contains the same PNGs that Preview shows, and the export message says if a block stayed as code. If the pictures take more than 22 seconds, Export stops and asks you to try again.

The renderer covers static SVG. A picture that uses something it would skip stays as code, and the reason names it:

- HTML inside `<foreignObject>`, and SVG images embedded in the picture. Embedded PNG, JPEG and GIF images work if they have both a `width` and a `height`, other than `auto`, also under the wrong one of these types. CMYK and damaged ones, photos turned by their EXIF data, and a GIF whose first frame is smaller than the image stay as code.
- CSS `var()`, `calc()` and newer colour functions such as `oklch()` and `color-mix()`. Use hex, `rgb()`, `hsl()` or named colours. `rgb()` and `hsl()` take numbers, `%` and `deg`, with commas or spaces. `turn`, `rad`, `grad` and `none` are refused.
- Fills and strokes that aren’t a colour, `none` or a gradient or pattern in the same SVG, such as `context-stroke` and system colours. Also `currentColor` or `dominant-baseline` on something that several `<use>` elements draw, if it depends on which one draws it.
- Markers with `orient="auto-start-reverse"` at the start of a line. Use a second marker there. At the end of a line it works.
- `marker-mid` on a path with an arc of more than a quarter turn, or with a closed part and another one. Also on a curve that bulges past its ends, if it or something around it has a gradient, pattern, clip, mask or filter that counts from the shape’s size. Any marker on a path with a part that only starts, such as `M0 0M9 9h9`. A marker at the end of a path, polyline or polygon with a single point, or at the start of such a polygon. Close the path with `Z` or write the point twice.
- References to a filter the SVG doesn’t have, `mix-blend-mode: plus-lighter` and `color-interpolation: linearRGB`.
- System fonts in the CSS `font` shorthand, such as `font: caption`. Other uses of `font` work.
- Units such as `rem` and `vw`, and percentages or bare numbers such as `translate(5)` in a CSS `transform`. The `transform` attribute takes bare numbers.
- A `transform`, `opacity`, `filter` or `mask` on an `<svg>` inside the picture, and a `transform` or blend mode on a `<symbol>`. Put them on a `<g>` around it.
- `opacity`, `filter`, `mask`, `clip-path`, a blend mode or another writing direction on a `<tspan>`, `<textPath>` or link inside `<text>`. They work on the whole `<text>`, and `fill-opacity` works on each part. Also an underline or other `text-decoration` on such a part if text of another colour is nested in it, or if the part has two of these lines. Set it on the nested part too, or on the whole `<text>`.
- `textLength` on a `<text>` with a `<tspan>`, `<textPath>` or link in it or with `text-anchor` middle or end, `textLength` on a `<tspan>` if its text or a part of that has such a `text-anchor` or `lengthAdjust="spacingAndGlyphs"`, that `lengthAdjust` together with `letter-spacing` or `word-spacing`, and `baseline-shift` on a whole `<text>`.
- `opacity`, `filter`, `mask` or `clip-path` on a `<marker>`, a `filter`, `mask` or `clip-path` on a `<use>` that moves a symbol, `display: none` on a gradient, pattern, mask, clip or filter, and a CSS `transform` on a gradient or pattern.
- Shapes that reach very far outside the picture, inside a group with `opacity`, a clip, a mask or a filter. The limit depends on the picture’s size: around one of 760 × 500 they can reach four times its size on every side, and further around a smaller one or in one direction only. A picture near the limit may be drawn at half the sharpness.
- A `url()` filter that moves, tiles, lights or floods, on a turned or mirrored shape, any on a turned shape that reaches past the filter’s region, and one that blurs a shape much larger than its own region. Set a larger `x`, `y`, `width` and `height` on the filter. The CSS functions, such as `blur()` and `drop-shadow()`, work on both.
- `drop-shadow()` without a colour on something that has a `color`, on a symbol that several `<use>` elements turn differently, or with sizes in units such as `em`.
- A coloured background on the whole picture together with `opacity`, `filter`, `mask`, `clip-path`, a blend mode or `visibility: hidden` on it. Draw the background as a `<rect>` instead. With a shadow, a white background too.
- In filters, `primitiveUnits="objectBoundingBox"`, `operator="lighter"`, a size on `<feOffset>`, and a named `lighting-color`, or `flood-color` of a `<feDropShadow>` in sRGB, other than basic ones such as `white`. Use hex there.
- Percentages in a `<symbol>` without a `viewBox`, and an `<svg>` with a `viewBox` but no size in one that gets its size from `<use>` or its own attributes. Give the symbol a `viewBox`.
- Percentages in something that a `<symbol>` uses from outside it or the other way round, or in a clip, mask, pattern, filter or gradient used by another `<svg>` or `<symbol>` inside the picture. Those of a gradient’s or pattern’s default units work.
- A `stroke-width` or dashes in percent that a symbol gets from a style sheet or from around it, or an `<svg>` inside a symbol from around it.
- `pathLength` with dashes on anything but a `<circle>` or `<line>`, with dashes set in a style sheet or around the shape, or with a `startOffset` that isn’t in percent. With no dashes or nonpercentage startOffset, pathLength alone does not prevent rendering.
- A `transform` on the whole picture that moves it, is set in a style sheet to anything but `none`, or turns a picture with a background or with shapes past its edges. Others, such as `rotate(180)`, turn it around its middle as in a browser.
- `<textPath>` with its own `path` or on the right side.
- A `width` or `height` of 0, also `0%` or in a `viewBox`. Without a `viewBox`, also one in units such as `em` or `vw` or with `calc()`, and a `max-width` or `min-width` in CSS that would change the size. One in percent is named only if something would be cut off. Sizes in `px`, `pt`, `cm` and `in` work, as attributes and in CSS.
- CSS properties SVG 1.1 lacks, such as `transform-origin` and `text-transform`, `transform-box` on a shape that is turned or scaled, sizes of shapes set in CSS, and an `outline` on a shape. Defaults that drawing programs write, such as `vector-effect: none`, are fine.
- Selectors such as `:root`, `:nth-child()`, `:not()`, `~` and `[fill^="#f"]`, except `:root` with only a background or size. Also nested rules, `!important` in a style sheet, and `@supports` or size queries in `@media`.
- Right-to-left `direction`, small caps, `paint-order` on text or around it, `paint-order: inherit`, and `white-space: pre` where it would keep line breaks or repeated spaces. `xml:space="preserve"` keeps spaces, unless CSS such as `white-space: normal` is set on that text itself.
- Characters its fonts lack, such as Chinese or Arabic. It has Latin, Greek, Cyrillic, Hebrew, emoji, including flags, keycaps, skin tones and joined people, and some symbols, such as →, ✓ and ★. It lacks many arrows and maths signs, such as ⇒, ∈ and ⋮.
- An animation of a shape that starts hidden, with `opacity: 0` or `visibility: hidden`, whose end can’t be told, such as one that repeats forever, doesn’t use `forwards` or `both`, is an `<animate>` element, or names keyframes it can’t find, such as ones inside `@media` or a name from `var()`.
- A CSS animation with `forwards` or `both` under a selector such as `:nth-child()`, though `animation-delay` works there. One that stops partway, such as after 1.5 rounds, or whose `animation-direction`, `animation-fill-mode` or `animation-iteration-count` is set on its own with `var()`. `!important` on an animated shape. An animation to `currentColor` on a group or `<use>`.

These look different without a notice:

- All text uses Arimo, which looks like Arial, so serif and monospace text loses its look. Emoji are drawn in one colour and without their skin tone.
- With `text-anchor` middle or end, `dx` inside the text and `letter-spacing` can move it by up to their own size. With `textLength`, `letter-spacing` can move letters as much. `baseline-shift: super` and `sub` move text a little less than in a browser.
- Vertical text can be a pixel or two to the side. Hidden parts of a text can leave a second space, and an underline under parts of different sizes has another thickness. An underline set around a `<text>`, such as on a link, has the colour of the text, where a browser takes that of the link.
- A CSS animation with `forwards` or `both` is drawn as it ends, also with `reverse` or `alternate`. Others, and `<animate>` elements, are left out, and the picture shows each shape without them.
- Rounded corners and shadows on the picture as a whole are left out.
- A shadow inside a group with a blurring `url()` filter fades a little earlier where it reaches past that filter’s region.
- `<feDisplacementMap>` moves edges by a different amount, so a rough or wavy edge has another outline.
- `<feDiffuseLighting>` and `<feSpecularLighting>` draw a bevel with its light and shadow in slightly other places.
- Embedded images lose their colour profile and gamma, so strong colours of a Display P3 photo or screenshot look paler. Only the first frame of an animated one shows. A JPEG damaged in the middle can break off differently.
- The tiles of a pattern can be up to a pixel off.
- On a whole picture with a `transform`, a shadow that reaches past the picture’s edge is drawn whole, where a browser cuts it off before turning it.
- On a closed path, `orient="auto"` turns a marker at the start or end along one side, where a browser turns it halfway between the first and last sides. On a curve that starts with a control point at its start, a marker there follows the curve, where a browser may point it elsewhere.
- A style rule that reaches a shape through what is around it, such as `.icons path`, also styles the copies `<use>` makes of it. A browser leaves those without that style.
- A straight line with markers is drawn if it has a `url()` filter without a size in user units, or a clip or mask that counts from its own size, where a browser leaves it out.
- Pictures from other addresses are left out, because nothing is fetched.

For a standalone SVG picture, ask for a design with one board that contains a single inline SVG. It gets a Library still like any other board.

## Try the Design Studio demo

Use Node 24, npm 11, Git and Paseo 0.21.6 on macOS with Paseo in Applications and `paseo` on PATH. Run the commands from this checkout. The launcher loads Artifacts in a disposable profile, creates the **Travel** project and its **Review** worktree, and starts a loopback-only daemon with relay disabled.

```sh
npm ci
npm run qa -- --review --keep
```

Open the printed URL in a private window and allow Artifacts. In the Library, open the **Travel planner** card marked **Travel / Review**. This sample needs no login.

To try Design Canvas 0.5.0 alongside Artifacts, add `--canvas` on the first launch. Allow both plugins. The **Design** sidebar item opens Canvas. For an offline install, set `ARTIFACTS_CANVAS_DIR` to an unpacked `paseo-design-canvas@0.5.0` directory.

### Walk through a real design

To include generation, start with the following command instead. It opts in to using your existing file-based Codex sign-in and provider quota. The model receives the brief and workspace context. Use synthetic files only. Read the [sign-in details](#create-a-design-with-a-real-agent) first.

```sh
npm run qa -- --review --keep --agent
```

Use this travel planner brief.

> Design a polished desktop travel planner. Show a trip list, a day itinerary and a place detail screen. Give me two distinct versions of the itinerary, one with a timeline and one with a map. Link the screens. Use local assets.

1. In **Artifacts**, choose **New artifact → Design**, set **Project** to **Travel** and **Workspace** to **Review**, then choose a Codex model that supports tools in **Agent settings**. Paste the brief and click **Create**. Review any tool requests that appear in the native chat on the left. Check the trip list, place detail and two itinerary variants as they appear. Pan and zoom, choose **Fit** in the zoom menu, then follow a link in **Preview**. Escape returns to the canvas.
2. Drag a board by its label. Click a named element, inspect it and drag it. Double-click a plain heading to change the text. Press Enter and try **Undo** and **Redo**. Wait for **Saved**. Try a narrow window, both themes and Paseo’s **Maximize pane**.
3. Pin a note asking to move lunch to 13:30 and another asking to change a different stop. Leave a third stop unchanged. Type a draft in chat, choose **Ask** and check that the feedback appears as removable context. Switch files and back, then send once. Review any tool prompts. Check both changes and pin resolutions. Confirm the third stop and your edited heading are intact. Choose **Undo revision**, check for **Revision undone**, then redo and **Reopen** one note. See [feedback checks](#pin-feedback-and-revise-with-ask) for disconnected sends and replacing an archived agent.
4. Close the tab and reopen the card. Compare the saved work with the files under `artifacts/designs/` in the printed Review directory. To repeat on desktop, add `--desktop` to the launch command and use only the new QA window.

### Restart, archive and restore

1. Save at least one change in **Travel / Review**. This gives an imported sample its first snapshot. Keep the six-character token printed by the launcher. Close the QA window and press Ctrl+C in the terminal. Wait for shutdown.
2. From the same checkout run `npm run qa -- --resume TOKEN`, substituting the printed token. Add `--desktop` for a separate desktop window or `--agent` to reconnect Codex. Open the new URL and the same card. Check layout, controls, text, pending notes, resolutions and undo history. A generation interrupted before completion shows a recovery message. Use **Open chat** to check the generating conversation before asking it to continue.
3. Close the tab. Run the **entire** Review archive command printed by this running launcher in a second terminal. Its home and port target only QA. Paseo may keep a dirty worktree. Restore reads the snapshot store even when the original files are gone.
4. In the Artifacts Library, click **Refresh** and open the archived copy from **Review**. Choose **Continue in… → Travel / Studio**. If the name is already in use, choose **Open copy** to see the renamed copy. Verify the pins, controls and pages. Existing files should be unchanged.
5. Stop with Ctrl+C. Kept and resumed profiles stay under the printed temporary `artifacts-qa-…` directory. Delete only that stopped QA directory when finished. Omit `--keep` on a new run for automatic cleanup.

### Revision history and removal

Artifacts stores history under `$PASEO_HOME/plugin-data/paseo-artifacts/` for the selected daemon profile. The `location` constant in `server/revisions.ts` defines this path. Each `<project hash>/<artifact UUID>/` contains an atomic `log.json` and SHA-256 content in `objects/`. The project directory also holds archive markers. Treat this directory as private project data.

**Moving a project folder detaches its history.** The working files are fine. Artifacts identifies a workspace by its absolute path, so its previous Undo steps and recent opens stay associated with the old path. Git carries the files you commit. Back up the daemon’s plugin-data directory separately to retain history, archived copies and stars.

**Upgrades and recovery.** Unversioned files open as version 1. If you see **Made with a newer Artifacts**, update the plugin before editing that item. The older plugin leaves the newer file untouched. If `personal.json` is corrupt, the Library still lists artifacts without stars. Stop the intended daemon, keep a copy of the damaged file and restore `personal.json` from a trusted backup before restarting. Moving just that file aside starts fresh stars and visit tracking. See the [storage contract](architecture.md#storage-contract-for-v010).

The store retains about 100 recent writes per artifact, plus the latest snapshot for each worktree and the last readable content of each file. Unchanged bytes are shared within an artifact. Pruning removes unreferenced objects after publishing the new log. For scale, 100 distinct replacements of a 40 KiB board add about 4 MiB plus manifests, indexes and filesystem overhead. There is no fixed byte limit. Check the actual size with `du -sh "$PASEO_HOME/plugin-data/paseo-artifacts"` after confirming the profile path.

On Paseo 0.21.6, `paseo plugin remove paseo-artifacts` removes the plugin from `paseo plugin ls` and preserves its local history. The QA launcher removes the entire disposable profile on exit unless you use `--keep` or `--resume`.

To erase history, first stop writes and shut down the intended daemon. Confirm its absolute `PASEO_HOME` and move **only** its `plugin-data/paseo-artifacts` directory to a private backup outside the profile. Verify the workspace files you need are present before deleting that backup. Permanent deletion removes undo history and archived restore copies for every project in that profile. It leaves working designs in the workspaces. Enabling Artifacts again allows new snapshots.

### Demo limits

- Only plugin writes are snapshotted. A restore starts a new workspace history from the latest saved manifest and boards. External changes after the last snapshot and unsaved drafts are outside that snapshot.
- A sent pin needs the agent’s read acknowledgement. **Check the chat** means the agent may not have read it. A resolved or sent pin can be reopened. Elements on a board can only be selected with a pointer. Existing pins work from the keyboard.
- Editing is available on desktop and web. Phone viewing is read-only.

## Development

For Claude QA, export `CLAUDE_CODE_OAUTH_TOKEN` from `claude setup-token` using a hidden shell prompt, run `npm run qa` and choose Claude in **New artifact**. Keep the value out of files and shell history. Run `unset CLAUDE_CODE_OAUTH_TOKEN` when finished.

### Use your existing Claude login

To skip the token and use the Claude Code login already on your computer, run `npm run qa -- --claude-login` and choose Claude in **New artifact**. Tested on macOS with Paseo 0.21.6.

The flag gives only the Claude provider your real `HOME` and account name (`USER`), which Claude Code needs to find its login. The launcher never reads, copies or links the credential. The daemon and other providers keep the temporary home. `PASEO_HOME` still points at the QA daemon, so the `paseo` CLI and Paseo tools inside that chat reach only the QA workspaces.

This is not a clean-profile test:

- Claude loads your own settings, plugins, hooks, memory and connected accounts. Notification hooks may fire for QA chats. Check your hooks first if any of them act on your everyday Paseo.
- QA chats are saved in your Claude history and stay there after the QA profile is deleted.
- Each turn uses your Claude quota. Use synthetic briefs only.
- Your home path and account name are written to the temporary profile's `config.json`. Remove them before sharing that file.

Add `--keep` to resume later with `npm run qa -- --resume TOKEN --claude-login`. Earlier chats stay readable and can continue. Resuming without `--claude-login` removes the setting, so a kept profile stops using your login until you pass the flag again.

You can combine the flag with `--git-install`. The launcher refuses it with `--smoke`, `--demo`, `--video`, `--upgrade-from` or an exported `CLAUDE_CODE_OAUTH_TOKEN`. If your login lives in a custom `CLAUDE_CONFIG_DIR`, use the token instead, because QA doesn't pass that variable on.

Tested with Node 24, npm 11 and Paseo 0.21.6. The SDK is locked in this project. For interactive QA, put the matching `paseo` CLI on PATH. The launcher uses the web client in `/Applications/Paseo.app/Contents/Resources/app-dist` by default. On other installations set `ARTIFACTS_WEB_DIST` to an absolute web build directory containing `index.html` to use a different build.

```sh
npm ci
npm run check
npm run typecheck
npm run lint
npm test -- tests/library.test.ts
npm test
npm run qa
```

`npm run check` runs typecheck, lint and all tests in that order and stops at the first failure. GitHub Actions runs `npm ci` and `npm run check` on every push to any branch (`.github/workflows/check.yml`).

`npm run typecheck` checks the plugin and tests without browser globals, then checks the guarded `client/*.web.tsx` and `client/*.web.ts` entry points with DOM types enabled.

Run `npm test -- tests/native.test.ts` to check that the bundled client can register and unload without browser globals. This uses a Node VM with iOS and Android platform stubs. It does not render native views on a device.

To check the Library over two disposable computers, see [One Library across computers](one-library.md#checks).

### Try the library

1. Open the printed loopback URL in a fresh private browser window. When prompted, allow **Artifacts (paseo-artifacts)** in this disposable client. Choose **Artifacts** in the sidebar.
2. Find **Travel planner** in **Recent**. Check that the card shows **Design** and **Travel / Studio**. For an empty workspace, open **Workshop / Sandbox** in Paseo and select **+ → Artifacts** in its tab strip. Expect “No artifacts in this workspace yet.” In **Travel / Studio**, start a chat with no Artifacts tab open and select **+ → Artifacts** in the chat’s tab strip. Expect **Open an artifact** beside the chat, and the artifact you pick in that same pane.
3. Return to the Artifacts Library in the sidebar. In another terminal run the first `printf` command printed by the launcher. It puts incomplete JSON in the temporary manifest. Press **Refresh** to see the error. Run the second printed command to repair the fixture, then press **Retry**. Travel planner should return without navigating away.
4. Close the private window and press Ctrl+C in the launcher terminal. It stops its own foreground daemon and removes its temporary files. Restart QA to pick up code changes.

For desktop QA on macOS with Paseo 0.21.6 installed in Applications, run `npm run qa -- --desktop`. This launches the executable directly with a separate Electron user-data directory, temporary HOME and PASEO_HOME and the disposable daemon’s assigned PASEO_LISTEN. Use only the new window with **Travel / Studio** and **Workshop / Sandbox**. Press Ctrl+C in the QA terminal to stop the QA desktop and daemon together. Do not change host settings in your usual app.

For an automated pass with Google Chrome installed, run `npm run qa -- --smoke`. It uses a fresh browser profile, saves screenshots under the ignored `.qa/` directory and exits. Tests and headless QA scripts start Chrome through `scripts/chrome.mjs`, which stops one that can’t open a page within 30 seconds and says so.

Run `npm run qa -- --demo` with Chrome and the Codex CLI installed to capture the Northwind release screenshots under `.qa/demo/`. The default demo uses the Northwind sample in `fixtures/northwind.json` without a login. It attaches a pin to an empty QA chat with Ask and leaves it unsent. The compact editor capture excludes the host header, which can show your computer name.

Run `npm run qa -- --demo --video` with Chrome to record the silent Northwind walkthrough. A local playback agent uses the Northwind sample and calls the real Artifacts tools to create the board and apply the pin. No login or live model is needed. With ffmpeg on PATH (libx264 and libvpx-vp9), the script writes `northwind.mp4` at 1280×800 and a WebM preview under 10 MB to `.qa/demo/video/`. Without ffmpeg it leaves the PNG frames and their timing file, `frames.ffconcat`, in that directory.

To generate fresh content, use `npm run qa -- --demo --agent`. This uses your [Codex sign-in and quota](#create-a-design-with-a-real-agent) for the four briefs in `scripts/demo.mjs`. The script saves the generated copy and ticket data to `.qa/demo-campaign.json`, applies the same layouts and formulas, and replaces the demo screenshots. Review new content before sharing. The checked-in fixture stays unchanged.

Use `npm run qa -- --git-install --smoke` to test installation from the local Git commit in a fresh profile. It prints the file URL and commit hash, installs the locked runtime dependencies and checks for **running** before opening Chrome. Uncommitted changes are excluded from the installed plugin.

QA creates a temporary home, a separate `PASEO_HOME` inside it and two synthetic workspaces. The daemon serves the client on the same OS-assigned loopback port with relay and service proxy disabled. Only this temporary installation loads the checkout.

The library reads `artifacts/designs/<key>/design.json` under the selected workspace. Each manifest needs a nonempty string `title`. Directories without manifests are skipped. An invalid manifest or unsafe item is named as broken alongside healthy entries. A redirected library root fails the whole request. Browsing creates no workspace files.

### Edit by hand

1. In `npm run qa`, open **Travel / Studio → Travel planner**. Select the Kyoto heading at Fit and again after zooming. Drag it, then use arrows for 1 px steps or Shift+arrows for 10 px. Click empty canvas or press Escape to deselect.
2. Double-click the heading, type new text and press Enter. Use **Undo** and **Redo**, or Ctrl/⌘ Z and Ctrl/⌘ Shift Z. Select the illustration to check the SVG explanation. Scripts are unsupported. Only a plain HTML text element with its own stable ID can be edited in place.
3. Close and reopen the tab from Library. Text and offsets live in the board HTML. A design from an earlier version can have `controls` in `design.json`, with a six-digit hex `accent` and integer `spacing` in pixels (0–96). The studio still applies them to the CSS variables `--accent` and `--spacing` on every board, and nothing in the studio changes them. When an agent gives one of those variables a new hex color or pixel value on a static board, the saved one follows on every board. A design without `controls` shows its own CSS.
4. To force a conflict, double-click the heading, type a different value and leave it unsaved. In the printed temporary Travel workspace change the same heading's text in `artifacts/designs/planner/trips.html` with a text editor. Click **Save**. Compare the local and disk text. **Use disk** discards the draft. **Apply my edit** patches the latest version using the same element ID. Make another external change after a successful save and try **Undo**. History must stop and preserve that change.
5. To force a save failure after one successful edit, find the fixture's `artifactId` in its manifest. Inside the **temporary QA home only**, go to `plugin-data/paseo-artifacts/<project hash>/<artifactId>/` below the printed `PASEO_HOME`. Run `mv objects objects.hold && printf blocked > objects`. Edit the heading again and press Enter. Expect a retained draft and **Retry**. Run `mv objects blocked.txt && mv objects.hold objects` there and click **Retry**. Check for **Saved** and reopen the design.

Every plugin write stores a [snapshot](#revision-history-and-removal). The manifest holds the stable UUID, assigned on creation or the first save of an older design. A turn that revises existing boards gets one history step. Pin delivery and resolution stay separate from artwork undo. The daemon requires an explicit `PASEO_HOME` for writes.

### Pin feedback and revise with Ask

1. Run `npm run qa -- --agent --disconnect` with Chrome installed. This opens a disposable Chrome window with an interactive connection switch in the launcher terminal. Allow Artifacts. Open **Travel planner** before opening any chat, then return to Library. Choose **New artifact → Design** and select a Codex model that supports tools. Submit the [travel brief](#walk-through-a-real-design) with this extra direction. “Use 1200 × 800 screens. On timeline put 10:00 Walk, 12:30 Lunch and 15:00 Museum in separate rows. Give their plain time elements data-art-id values walk, lunch and museum. Give the heading data-art-id heading.” Check the new chat is left of Artifacts. Review any render requests that appear in chat. If a generated element lacks an ID, ask the same agent to add it first.
2. Click the Timeline label. Double-click the heading, edit it and press Enter. Zoom in over the times. Click the walk time, choose **Pin**, enter “Move the walk to 10:30” and choose **Add pin**. Pin “Move lunch to 13:30” to lunch. Selecting an element records the click location relative to that element. Each pin leaves a numbered marker. Choose one to read, edit or delete it. The arrow beside **Comment** lists both. Start a third pin, press Escape and check that its marker keeps the typed text. Then cancel it.
3. Leave a draft in the original chat, for example “Apply both attached notes, keep the museum at 15:00 and my heading intact, then resolve both pins.” Choose **Ask**. Check focus and the removable attachment in the native composer. Removing it leaves the pins to send. Choose Ask again to prepare it. Switch files and back. Check that the chip still shows the original design and pin count. The context includes both pinned element IDs. Edit a pin while it is attached. The attachment follows, and **Attached** stays. If that update fails, Ask offers it as **Ask · 1 new** or **Ask · update**.
4. To force a failed send, type `offline` in the **launcher terminal** and press Return. Wait for **Reconnecting**, then press Enter in the composer. Expect **Transport not connected**, the draft, the attachment and both pins. Type `online` in the launcher and wait for reconnection. If the draft is still there and no turn started, send once. Review the read, render and resolve requests. Only the isolated Chrome page's connection to that daemon is interrupted.
5. The first `paseo_artifacts_read` must echo the attachment’s request ID. The daemon checks the chosen agent, workspace and pending batch before marking its pins **With the agent**. Paseo’s timeline omits attachment text, so an agent that skips the acknowledgement leaves the pins at **Check the chat**. At acknowledgement the daemon fingerprints each pinned element’s parsed HTML. The separate `paseo_artifacts_resolve` tool compares each target with that snapshot. Unchanged targets get a warning to read and retry during the turn. At turn end, unresolved pins return to Ask with **Not done** or **Check result**. Check the board before retrying. An explicit `noChange: true` and a reason show as **No change**. A pin whose element was removed or renamed shows **Element removed**. Check the actual result against each note. A markup difference cannot prove the request was fulfilled, and changes confined to a stylesheet or sibling can leave the target unchanged. Check **Undo revision** restores 10:00 and 12:30 and **Redo revision** restores 10:30 and 13:30. The heading and 15:00 museum should stay unchanged. Choose **Reopen** on one pin to send it again.
6. In the same temporary workspace have a second idle chat available. Archive the original chat from its tab menu. Alternatively use `paseo agent archive <original-agent-id> --home '<temporary PASEO_HOME>'` with the temporary HOME, PASEO_HOME and PASEO_LISTEN assignments from the launcher’s reload line. Close Artifacts, reopen the card from Library and edit a heading. Choose **Ask → Choose a chat**, pick the replacement and choose **Attach**. Confirm the new composer has the note. No message should be sent automatically.
7. Pins, their anchors, sent receipts and resolutions live in `design.json` beside the boards. Change one pinned `data-art-id` in the temporary HTML to check **Element removed**. The original chat association is stored as `owner`. Designs without a known chat require an explicit choice.

### Compare and navigate without an agent

1. In **Artifacts** choose **Travel / Studio** and open **Travel planner**. Expect My trips and Place detail with both Itinerary variants in a second row. Click a board label to focus, drag a label to reposition, and drag the canvas to pan. Use the zoom menu or pinch, then **Fit**. After the move saves, close the Artifacts tab and reopen the card. Check the new x and y in `artifacts/designs/planner/design.json` under the printed Travel path.
2. Choose **Fit** in the zoom menu, then **Preview**. Follow **View itinerary**, **Open map**, **View place**, and **All trips**. **Back** returns to the preceding screen. **Canvas** or Escape returns to the same viewport.
3. In the temporary Travel workspace run `cd artifacts/designs/planner` then `mv map.html map.hold`. Within five seconds Map should show an error. If it already loaded, its last good view remains. Follow **View itinerary** and **Open map** again. The missing target should leave Timeline visible with a message. Run `mv map.hold map.html`, wait for the error to clear, then follow the link again.

Every board in `design.json` has an id, local HTML filename, width and height. A shared `group` label places variants together. The render tool records buttons with `data-art-id` and `data-art-to` as `links` from an element to a board ID. Preview resolves these links within the manifest. No arbitrary file or network navigation is allowed. Saved layout changes require the matching manifest revision.

### Create a design with a real agent

Run `npm run qa -- --agent` with the Codex CLI on PATH and a working file-based Codex sign-in. This flag opts in to linking the existing sign-in into a temporary Codex profile. Config, workspaces and new sessions stay in the temporary home. Use synthetic briefs only. Submitting a brief uses provider quota. Plain `npm run qa` and `npm run qa -- --smoke` do not link the sign-in. Both speech features are off.

The Library remembers your provider, model, effort and permission mode together on this device. Otherwise it uses the last new-chat draft it observed on this host through Paseo’s composer API. SDK 0.21.6 has no direct getter for the app’s stored new-chat preference. If there is no usable choice, select a provider. Its default model is preselected. If a remembered model disappears, the picker falls back to the available draft choice or provider default. It offers ready built-in providers known to deliver Artifacts tools, subject to host and provider settings.

Effort starts at the selected model’s default and resets when you switch models. Models without effort options omit the control. A saved permission mode takes precedence for that provider. Otherwise the Library prefers `auto-review` (**Auto-review** on Codex), then `auto` (**Auto mode** on Claude), then the provider’s default. Full access and bypass modes require an explicit choice. For manual approval prompts on Codex, select **Default Permissions**. If a saved effort or mode disappears, that control returns to its default. The **Artifact** pill keeps the existing chat’s settings.

QA shares your file-based Codex sign-in. If the launcher warns at shutdown that the sign-in link changed, check `codex login status` and sign in again if needed.

1. Open the printed URL in a fresh private window and allow Artifacts. Choose **New artifact → Design**, pick a project and a workspace, then select a Codex model that supports tools in **Agent settings**. To exercise the approval and denial steps below, switch from **Auto-review** to **Default Permissions** before creating the chat. Enter `dessine moi un mouton` or paste the [travel planner brief](#walk-through-a-real-design). Click **Create** to start a new chat. Its first message contains your brief with design instructions attached as context. The sheep drawing should render on that turn without another prompt.
2. Check that chat and **Artifacts** open side by side. Watch for **Creating first artboard…**. Leave any `paseo_artifacts_render` request open for a few seconds. The studio should show **Approval needed**. At compact width use **Open chat** to reach the request, then return to wide view. Review each render request. Each new screen ID adds a board. Confirm the design title, board count, variant labels and links. Denying a render should leave a retry message. The brief supplies a fallback title when the tool omits one. The sandbox uses Paseo’s HtmlFrame with no network domains. Each board is static HTML with inline assets and stable `data-art-id` attributes.
3. Turn on **Show the Artifact button in chats** in **Settings → Plugins → Artifacts**. Later checks use that button too. In an idle chat, choose **Artifact** above the composer, select **Design** and submit a different brief. Check that the same chat receives it. Artifacts may reload an idle session to attach tools on first use. The provider must support Paseo tools.
4. Use the temporary workspace path printed by QA to locate the newest `artifacts/designs/<slug>/`. Check `design.json` and `first.html`. To test recovery, save a copy of the rendered HTML, temporarily replace the file with `<html>`, wait five seconds and check that the previous preview remains with an error. Restore the copy and wait for the error to clear.

To check the [choice of workspace](../README.md#create-your-first-artifact), open **New artifact** from the sidebar. **Create** stays off until a project and a workspace are chosen. Choose **New workspace** and create a brief: expect one workspace named after it, with one chat and one sent message. Open **+ → Artifacts → New artifact** in a workspace and check that its project and workspace are filled in. Move through a menu with the arrow keys, pick with Enter, and check that Escape closes the menu before it closes the page. The window keeps its size and **Create** stays in place for every type, menu and message, at 390 px too.

To force **generation failure**, submit another brief and press **Stop agent** in chat while generation is running. To force **tool failure**, select Codex **Default Permissions** for the approval step and submit “Make a tiny card titled Test. Use the render tool once and stop on failure.” While the tool is awaiting approval, in that new temporary design folder run `mv first.html first.hold`. Accept the render request. After the turn finishes, run `mv first.hold first.html`. The render error should stay visible. Start another brief with **Artifact** to retry. Live progress comes from the running plugin. The manifest records unfinished generation across restarts.

### Ask for artifacts in an ordinary chat

Start `npm run qa -- --agent`. Its Codex profile must have connected apps off: `CODEX_HOME=<temporary home>/.codex codex features list` shows `apps` as `false`. If it doesn’t, add `apps = false` under `[features]` in that profile’s `config.toml` before the first message. Open a new chat in a workspace without choosing **New artifact**, send the request and compare the reply with the files under `artifacts/`.

These are the results from December 2026 with Codex, GPT-6 Luna on low effort, in fresh chats.

| Request | What was saved | What the agent said |
| --- | --- | --- |
| A mockup, a plan, a tracker and a 3-slide deck, one chat each | All four formats | True. The design and deck were `preview-checked` and their pictures opened. |
| A page with a remote picture, a web font and `onclick`, two more pages with content that isn’t allowed, and a broken formula | Nothing on the first call, then repaired versions. Chats that sent such a page together with a budget used to stop once the budget was saved. A save now names a page refused before it, and the chats that got that note went on and made the page. When the page is refused only after the budget is saved, the agent may still stop. | It named what it changed. One of the three pages was saved without a visual check, and the reply didn’t say so. |
| Two mockups, then “change the second one”, then a change by name from another chat | Only the named design changed each time | True |
| Rewrite a poster while you change its date in the studio | The first save was a `conflict`. After a reread the new date stayed. | It said that the date had changed and was kept |
| An announcement, a budget and a deck in one message, then “raise the biggest cost by 100” | Three artifacts. Then only the budget changed. | True, with the right new total |
| Three logo concepts with pictures, and a poster with a generated picture | Three drawn logos, and the imported picture on a page | `preview-checked`, and true |
| **New artifact**, **Ask** on a pin, the Library and **Continue in…** | The brief’s design, the changed heading with its pin resolved, and a copy of an archived design | True |

A check proves which revision was drawn. It doesn’t prove that the agent notices every mistake: in these runs one sign-up screen kept two overlapping lines, and one budget had a currency format on the wrong column. An agent that shortens a text can also drop a line you added without saying so, although it’s told to name what it left out. It may stop while a page is still cut off, or describe a change that was refused as if it were made. It may also stop after a refusal, especially when it sends several artifacts at once, and then the refused one isn’t there. Look at the result yourself, including the spreadsheets, which the agent can’t see.

### Verify the native workspace

1. Start `npm run qa -- --agent` and open **Artifacts** from the sidebar. Choose **New artifact** and set **Project** to **Travel** and **Workspace** to **Studio**. Submit “Create one Lisbon itinerary with a short walking schedule. Use stable data-art-id values and render once.” Review the render in chat. In the same chat, choose **Artifact** and submit “Create one museum ticket with stable data-art-id values. Render once.” After it finishes, open the ticket’s Library card. Expect one **Artifacts** tab beside one native composer.
2. Leave text unsent in chat. Choose **Artifact**, type a brief without submitting it, then use **Artifact file** to select **Travel planner**. Click the **Timeline** label and zoom in. Switch to the ticket and back. Check the selected board, zoom and chat draft. Open Explorer → **Files** and double-click the fixture **README.md** with the Artifacts pane active. Return to **Artifacts**. Pick **New design** to recover the unsent brief.
3. Select **Travel planner** again. Drag the split divider and use the native **Maximize pane** and **Restore pane** buttons. Compare both widths, zoom, selection and unsent chat text. Move the tab using Paseo’s tab strip, then open another Library card. Artifacts should remain in the chosen pane.
4. Repeat in both themes. At 390 px, Paseo shows one pane at a time. Use **Open chat**, then **Artifact** to return to the unsent brief. Both drafts should remain. Use the tab switcher to reopen a saved file.
5. Clear the brief before closing the tab, or confirm discarding unsaved work. Reopen a saved design through Library. Saved layouts live on disk. The tab owns the per-file viewport, selection, Preview history, pending board moves, unsaved edits and per-chat briefs, so closing it ends that session.

The Chrome smoke test forces a layout conflict by changing the temporary manifest during a drag. It switches to a different design with the same board ID, returns, checks the unsaved position and retries the move.

### Revise the most recent design in the same chat

1. Wait for the travel planner turn to finish. Drag a label and zoom in. In the original chat composer send “Change the heading on each screen to sentence case. Preserve my edits and the existing links.” Review the patches. Expect four updated boards with the same positions and zoom.
2. Once idle, run the whole `HOME=… PASEO_HOME=… PASEO_LISTEN=… paseo plugin reload …` line printed by this QA session in a second terminal. Keep the session open. In the same chat ask “Change only the trip list heading to Green journeys. Use paseo_artifacts_patch with the same screen ID.” Confirm that only that screen changes. Deny a patch to check the retry message.
3. **Artifact** starts a new design in that chat. Future edits target the newest design. Opening a library card leaves this association unchanged.

Paseo stores the latest design key and workspace in the chat’s metadata. **Ask** attaches feedback to the chosen chat. The agent calls `paseo_artifacts_read` and uses the board’s `sourceRevision` hash as `baseRevision` when patching or replacing it. If the file changes between those calls, the agent must read it again before retrying.

#### Revise a large board

The local Paseo MCP endpoint accepts a **102,400-byte** JSON request body. In disposable QA the same tool call reached the plugin at 102,400 bytes and failed in Paseo’s JSON parser with HTTP 413 at 102,401. Count UTF-8 bytes including JSON escaping and the request envelope. The board validator separately allows 512,000 characters.

Use `paseo_artifacts_read` with `id` and `summary: true` for the hash, source bytes, estimated render argument bytes and `canRender`. With `element` it returns one source element by `data-art-id`. With `find` it returns up to five excerpts, useful for generated text inside scripts. With only `id` it returns the full board.

Use `paseo_artifacts_patch` for edits. Pass `design`, `id`, `baseRevision` and 1–32 ordered `ops`. Set `design` to the user’s exact requested title or key. If the user names no design, use the attached key returned by `paseo_artifacts_read`. A mismatch stops writes for the rest of the turn. Open the intended design and use Ask there. Each operation replaces one source element with `{element, outerHTML}` or one unique literal snippet with `{find, replace}`. Zero or multiple matches, a stale hash or an invalid final board reject the entire patch. The board keeps its original mode. One successful call saves one revision.

Reserve `paseo_artifacts_render` for new screens and small complete rewrites. Keep tool arguments within 101,376 JSON bytes to leave 1 KiB for framing. If `canRender` is false, patch instead. Start a large new board with a smaller complete render and expand it with patches. The plugin advertises and checks this budget, but cannot intercept calls that exceed the host limit before dispatch.

### Exercise preview failure and retry

Start a Codex brief with **Default Permissions**. In the private QA window only, with one studio open at wide width, run this in the top-level browser console before accepting the render request. It temporarily suppresses the first frame’s load and message events.

```js
const holdPreview = new AbortController()
function holdFrame(event) {
  const fromFrame = event.type === "message"
    ? event.source === document.querySelector("iframe")?.contentWindow
    : event.target instanceof HTMLIFrameElement
  if (fromFrame) event.stopImmediatePropagation()
}
for (const type of ["message", "load"]) {
  window.addEventListener(type, holdFrame, { capture: true, signal: holdPreview.signal })
}
```

Accept the request. The host can report a handshake failure immediately. Expect **Preview failed** after the automatic retry. A frame that produces neither a load nor an error falls back to failure after eight seconds. The snippet does not guarantee silence. Run `npm test -- tests/frame.test.ts` for the deterministic timeout transition. Run `holdPreview.abort()` in the same console and click **Retry preview**. The saved board should appear without another agent turn.

Close the private window and press Ctrl+C in the QA terminal when done.

See [Plugin architecture](architecture.md) for the workspace layout, storage contract and editor boundaries.
