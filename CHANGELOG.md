# Changelog

## Unreleased

### Changed

- **Reading designs on a phone** — In the Paseo phone app, interactive designs and Apps now scroll to the end. A page made for phones is laid out at the phone’s width with full-size text.
- **After a change** — The phone app keeps showing the last saved picture of a design or App, with a line that says when it was saved and that the page has changed since.
- **Phone browsers** — A design with one page scrolls by touch in **Inspect** and while it runs.

## 0.2.0

### Added

- **Artifacts from any chat** — Ask for a design, App, document, spreadsheet or slide deck in an ordinary workspace chat, without **New artifact** first. The agent can make and revise several formats in one chat. Invalid content isn’t saved, and the agent is told what to fix. Chats that are already open get this the next time you open them.
- **Apps** — A new type of artifact that runs in the studio, such as a calculator, dashboard or timer. Ask for one in any chat, or choose **App** in **New artifact**. If an App crashes or freezes, **Fix with agent** attaches the error to your chat. An App can keep what you enter, and **⋯ → Clear saved data…** starts it empty again.
- **Comments on Apps** — Choose **Comment** above a running App, click a part, say what to change and send it with **Ask**.
- **One Library for all your computers** — Browse artifacts from every connected computer in one list. Each one opens on its own computer.
- **Diagrams in documents** — Mermaid diagrams and SVG blocks show as pictures in the preview and in Word exports.
- **Prototypes that remember** — An interactive design can save what you enter, such as the ticks in a checklist.
- **Pictures and previews for agents** — An agent can use a picture from the workspace in a design or slide. With Chrome, Chromium or Edge installed, it can also look at a design or App it saved before calling it done.
- **Creation setting** — In **Settings → Plugins → Artifacts**, choose whether agents create artifacts automatically or ask you first.

### Changed

- **New logo** — Artifacts has its own icon in the sidebar, its tab, settings and the plugin gallery.
- **You choose the type** — **New artifact** no longer guesses the type from your description. Pick one, or start from an example. Each type now has its own icon, also in the Library.
- **The tab shows what’s open** — The Artifacts tab takes the name of the artifact in it.
- **The card in the chat** — It hides while the panel beside the chat shows the same artifact.
- **Simpler toolbars** — Designs, documents, slides, spreadsheets and Apps have fewer buttons. Zoom is one menu, your pins open from the arrow beside **Comment**, and the **⋯** menu holds exporting, a document’s source, an App’s code, **Restart**, speaker notes and moving a slide. **Save** shows only while you have unsaved edits.
- **Accent and spacing** — The button and its panel are gone for now. Designs you adjusted keep their look, and Undo still works. If you ask an agent for a new accent or spacing, that replaces the saved one on every screen.
- **Your edits are protected** — If you edit an artifact, the agent has to read your version of that part before it can replace it.
- **Spreadsheets** — You and an agent can change different rows of a sheet at the same time, and both changes are kept.
- **Artifact button** — The button above a chat’s message box is now hidden. To bring it back, turn on **Show the Artifact button in chats** in **Settings → Plugins → Artifacts**.
- **Interactive designs** — The preview blocks network requests and opening other pages. A design can still send data out in DNS lookups and connection attempts, so only open ones you trust.

### Fixed

- **Create** no longer reports success when the agent never got the request, and **Retry** doesn’t make a second copy.
- **Ask**, **Quick look** and **Create** find your chats again after Paseo restarts.
- A drawing or page with a fixed width is scaled to the panel, so its right side is no longer cut off.
- A design that declares no accent or spacing shows its own colors and spacing. The studio used to guess them, which could change how a screen looked.
- Library pictures show charts after their animation ends, support Tailwind pages and use the right background in the dark theme.
- Large interactive designs no longer stop with a false “Navigation detected”.
- Amounts in any currency are shown and aligned correctly, and keep their currency in Excel exports.
- Word exports keep the space around tables, and PowerPoint exports describe each picture by its slide title.

### Before you update

Artifacts 0.1.0 can’t open a design that contains an App. If you use Artifacts on several computers, update all of them.

## 0.1.0

### Added

- **New artifact** — Describe an idea or start from an example, then choose a project, a new or open workspace, and a new or existing chat. If a chat can’t start in a new workspace, **Retry** continues in that workspace.
- **Designs** — Compare screens in the studio, edit text and layout, and run interactive boards. Pin feedback to a specific element, send it with **Ask**, then undo or redo the agent’s revision.
- **Documents** — Edit plain Markdown, preview unsaved changes and compare your draft with changes on disk.
- **Spreadsheets (beta)** — Import CSV or Excel files, edit cells and formulas, ask about a range and export to `.xlsx`.
- **Slides** — Edit decks and speaker notes, use **Present** for a slideshow and export to `.pptx` with one image per slide and the notes.
- **Library** — Search and star artifacts across workspaces. Open an archived copy or choose **Continue in…** to work on a new copy.
- **Word export** — Save a `.docx` beside a Markdown document while keeping the original text intact.
- **+ → Artifacts** — Open the workspace chooser beside your chat from the tab strip and pick up where you left off. The last file you opened appears first.
