Artifacts lets you open, edit and revise designs, Markdown documents, spreadsheets and slide decks in a tab beside your Paseo chat.

## How it works

Describe what you want in **New artifact** and choose a new or open workspace, or use the **Artifact** button in a chat. Your agent creates the files in that workspace. You can edit them yourself, or select a part and choose **Ask** to attach it to your chat with a request. Nothing is sent until you send the message. You can undo and redo each revision.

- **Designs:** compare screens, run interactive prototypes and pin feedback to an element.
- **Documents:** edit Markdown and export to Word.
- **Slides:** review slides and speaker notes, present the deck and export to PowerPoint.
- **Spreadsheets (beta):** edit cells and formulas, import CSV or Excel files and export to Excel.
- **Library:** search, star and reopen artifacts across your workspaces.

## Setup

Artifacts needs Paseo 0.21.5 or later on desktop or web. To create and revise with an agent, enable Paseo tools for Codex, Claude, Copilot, OpenCode or Oh My Pi. Artifacts needs no account or token of its own.

## Your data

- Files are saved in the workspace's `artifacts/` folder. Revision history, archived copies and stars are kept in Paseo's plugin data folder on the same computer.
- Briefs, and anything you attach with **Ask** and then send, go to the agent provider you chose. The agent can also read and change artifacts through the plugin's tools, and the results go to that provider.
- Plugin code runs with your Paseo daemon's permissions.

## Limitations

- Workspaces without a project, added in Paseo 0.22.0, aren’t supported, because Paseo doesn’t share them with plugins yet.
- You can create and edit on another computer connected to Paseo, which we tried over SSH. Install Artifacts on each one. The Library lists artifacts from every connected computer. Each one opens on its own computer, and exports are saved there.
- The phone app is view-only and experimental: designs, slides and documents, but not spreadsheets.
- PowerPoint exports contain one image per slide, with speaker notes. Edit the deck in Artifacts.
- Only open interactive designs you trust. Opening one may run it, and a running page can send a network request by navigating away.
