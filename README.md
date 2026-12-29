# Paseo Artifacts

Open work beside your Paseo chat, edit it yourself, and ask your agent for revisions. Find your files in the Artifacts Library or open **+ → Artifacts** in a workspace. See [what’s new](CHANGELOG.md).

![Northwind booking page with a numbered pin on its headline and the comment card open below](docs/media/design-1440-light.png)

*Pin a comment on any part of a design, then ask your agent to change it.*

[Watch the demo video](https://github.com/thisisraff/paseo-artifacts/releases/download/v0.1.0/northwind.mp4) (79 seconds, no sound). It creates a booking page from **New artifact**, pins a comment, asks for the change and undoes it. In a second workspace, it opens a document beside the chat from **+ → Artifacts**, then a spreadsheet and a slide deck in the same pane. The chat replies, summaries and revised headline are scripted. The recording uses the actual Artifacts tools to make the edits.

## Install

**Requirements** — Paseo 0.21.5 or later on desktop or web. For agent work, enable Paseo tools for Codex, Claude, Copilot, OpenCode or Oh My Pi. We tested the full workflow with Claude on Paseo 0.21.6 and with Codex on 0.21.5. On 0.22.0 we tested creating and revising a design and a document with Claude in a browser.

Start your local Paseo daemon. Open **Settings → Plugins**, choose **⋯** at the top right, then **Turn on plugins**.

The `paseo` CLI must be on your `PATH` to talk to the local daemon. The daemon needs Git, Node.js and npm on its own `PATH` and access to the repository and npm registry.

Install only from a source you trust. Plugin code runs with your daemon’s permissions.

Artifacts is listed on the [Paseo plugin registry](https://paseo.sh/plugins/thisisraff/paseo-artifacts). Install the reviewed version with:

```sh
paseo plugin add thisisraff/paseo-artifacts
```

Paseo prepares the plugin with `npm ci --omit=dev --ignore-scripts` and compiles it. Choose **Allow** when prompted, or go to **Settings → Plugins → Artifacts → Allow on this device**. If Artifacts doesn’t appear, `paseo plugin ls` shows whether `paseo-artifacts` is **running**.

The registry pins each release after review, so a registry install can lag behind the newest tag here. `paseo plugin update paseo-artifacts` moves it to the latest approved release.

### Install from Git

To pick a specific tag or commit, install from this repository instead:

```sh
paseo plugin install git:thisisraff/paseo-artifacts --ref v0.2.0
```

You can also install in Paseo. Open **Settings → Plugins → ⋯ → Install from source**, paste `https://github.com/thisisraff/paseo-artifacts` and choose **Install**.

For a local checkout, use `paseo plugin install file:///absolute/path/to/repo --ref <commit>`. Paseo 0.21.6 rejects `git:` followed by a local path, even if the directory exists.

> Plugin source is neither an existing directory nor a Git URL: `<path>`

To move a Git install to a later release, replace `<tag>` in `paseo plugin update paseo-artifacts --ref <tag> --yes`. The original install ref only selects the initial version.

## Create your first artifact

1. Open **Artifacts** in the sidebar. If your Library is empty and Paseo has only one computer, the creation form opens automatically. Otherwise, choose **New artifact**.
2. Describe what you want, or start from one of the examples. Try “Write a packing list for a weekend in Lisbon”. **Auto** picks the format from your description. You can also choose **Design**, **Document**, **Slides**, **Spreadsheet** or **App** yourself. An App is something that works, such as a dashboard or a calculator. It can keep what you enter, such as a to-do list, in the workspace.
3. Choose a **Project** and a **Workspace**. **New workspace** makes one in the project’s folder, named after your description. In an open workspace, **Chat** lets you start a new chat or use one you have.
4. For a new chat, click **Choose agent** on first use, then pick a **Provider**. Paseo selects that provider’s default model, and you can change it. An open chat keeps its own agent. Then click **Create**.

To work in an existing chat, just ask there, as described below. For a button above every chat’s message box, turn on **Show the Artifact button in chats** in **Settings → Plugins → Artifacts**. To open an artifact you already have next to a chat, choose **+ → Artifacts** above the chat. Briefs and any context you send through **Ask** go to your chosen agent provider.

You can also just ask in any workspace chat. When you clearly want something to look at or share, such as a plan, mockup, budget or deck, the agent makes it as an artifact, and it can make several of any format in one chat. Ask it to change one and it revises the artifact you name. The agent can’t replace a screen, slide, row or passage that you changed until it has read your version. Its changes can be undone, but adding a screen or slide starts a new undo history. To be asked before anything is made, open **Settings → Plugins → Artifacts** and turn off **Create artifacts automatically when a chat clearly asks for one**. Your choice applies to every chat on that host.

The agent can put a picture from the workspace in a design or slide. With Chrome, Chromium or Edge on the computer running the daemon, it can also look at a design it saved. That browser runs without a window, with its own temporary profile and no network. Without one, the agent is told that it hasn’t seen the result.

Chats that were open before you installed or updated Artifacts get this the next time they’re opened.

| Format | What you can do |
| --- | --- |
| **Designs** | Compare screens, run interactive prototypes, pin feedback and undo revisions. |
| **Apps** | Run a small tool such as a calculator or tracker that keeps what you enter, comment on its parts and see its code. Create one in **New artifact**, not from an ordinary chat. |
| **Documents** | Edit plain Markdown, preview your draft and export a saved document to Word. Mermaid diagrams and SVG blocks show as pictures in both. |
| **Slides** | Review individual slides and speaker notes, present the deck and export to PowerPoint. |
| **Spreadsheets (beta)** | Edit cells and formulas, ask for changes and export to Excel. |

## Give feedback

- **Design** — Choose the **Comment** tool (speech bubble), click an element and type your request in the card that opens. Choose **Add pin**, then **Ask**. The button shows how many pins it will attach. Click a pin’s marker to read or edit its comment, or open the list beside **Comment** to see them all.
- **Document** — Select text and choose **Ask**. For repeated phrases, open **⋯ → Edit source** and select there. With no selection, **Ask** includes the whole document.
- **Slides** — Click part of a slide, then choose **Ask**.
- **Spreadsheet** — Select a cell and choose **Ask · A1**. The label shows the selected cell’s address.

If the workspace has several chats open, Artifacts may ask which one to use. Review the attached context in chat, add any instructions and send the message.

## Export

Save your changes, then open the **⋯** menu and choose **Export to Word**, **Export to PowerPoint** or **Export to Excel**. Artifacts saves the file beside the original under `artifacts/`. The confirmation shows the file’s path, with **Copy path** beside it.

## Screenshots

![Northwind project in the Artifacts Library](docs/media/library-1440-light.png)

*Every design, deck, spreadsheet and document from your workspaces in one place.*

![Launch plan deck with the demand slide’s title selected for Ask](docs/media/slides-1440-light.png)

*Click part of a slide to ask your agent about it.*

![Ticket sales grid with the revenue formula selected](docs/media/spreadsheet-1440-light.png)

*Spreadsheets with working formulas, exported to .xlsx.*

![Formatted Markdown preview of the crew guide](docs/media/document-1440-light.png)

*Documents you can read, edit as Markdown and export.*

## Where your files live

Each workspace stores designs and decks in `artifacts/designs/`, Markdown files in `artifacts/documents/` and workbooks in `artifacts/spreadsheets/`. Pictures of saved designs that an agent looked at are in `artifacts/.previews/`, which Git ignores. The daemon keeps revision history, archived copies, stars and the pictures used in designs in `$PASEO_HOME/plugin-data/paseo-artifacts/`. Moving a project folder detaches its history but leaves your files intact. Back up the [revision store](docs/qa.md#revision-history-and-removal) separately. With more than one computer in Paseo, the titles, workspace names and edit times of the other computers’ artifacts stay in this app’s storage on this device until you remove that computer from Paseo and next open the Library.

## Known limitations

- Workspaces without a project, added in Paseo 0.22.0, aren’t supported, because Paseo doesn’t share them with plugins yet.
- You can create and edit on another computer connected to Paseo, which we tried over SSH. Install Artifacts on each computer. The Library lists artifacts from every connected computer, and each one opens on its own computer. Large files may be slow, and exports are saved on the computer running the daemon.
- Word, Excel and PowerPoint exports require desktop or web. PowerPoint slides are images, so edit the source deck in Artifacts.
- The Paseo phone app is [view-only and experimental](docs/qa.md#read-on-android). It shows designs, slides and documents from one computer at a time. Spreadsheets, creating, editing and feedback need desktop or web.
- Only open interactive designs you trust. A board without a saved still may run immediately. The preview [blocks network requests, WebRTC and opening other pages](docs/qa.md#run-the-lisbon-interactive-preview), but a board can still send data out in DNS lookups and connection attempts to host names it makes up. We tested this only in Chrome.

See [current storage and preview limits](docs/architecture.md#current-limitations) for details on archives, file sizes and temporary changes.

## Report an issue

Open an issue in this repository with your Paseo and Artifacts versions, platform, steps to reproduce, expected result and what happened. For install failures, include the error from `paseo plugin ls`. Use a small synthetic example and remove credentials, hostnames, private paths and chat content.

## Developing Artifacts

See the [development and QA guide](docs/qa.md#development) for setup, tests, sample workspaces and walkthroughs.

### Run the Lisbon interactive preview

The [Lisbon walkthrough](docs/qa.md#run-the-lisbon-interactive-preview) covers Inspect, Run and the limits of network isolation. Use sample data only.

## License

Paseo Artifacts uses the [MIT license](LICENSE) and adapts code from [Design Canvas 0.5.0](client/LICENSE.canvas). See the [third-party notices](THIRD-PARTY-NOTICES.txt) for dependency credits.
