# Ideas for the next versions

Not promised or scheduled. All four come from comparing Artifacts 0.2.0 with [Design Canvas 0.6.0](https://github.com/961853266hyt/paseo-plugins/tree/design-canvas-v0.6.0/plugins/design-canvas), and the reference files are in that release.

## Next

- **Controls each design declares.** A design lists the few values worth adjusting, each with a label, type (color, range, toggle or select), CSS variable and default. The panel shows only those, or nothing. No guessing. Saved accent and spacing values keep working. Later, hovering a control outlines what it changes. Reference: `shared/tweaks.ts`.
- **Feedback from the phone.** The phone app shows one board at a time and can only step through them. First, tapping a link opens its board. Then, tapping an element lets you write a comment and send it to the chat. The phone view runs no scripts from the design, and that should stay: only a small script from Artifacts would report taps. Check first on Android how to send, because everything that uses **Ask** is in web-only files today. Reference: `client/mobile.tsx`, which runs the design instead.

## Later

- **Move a design as a zip.** Export a design and import it on another computer. **Continue in…** already copies one to another workspace on the same computer. Refuse paths outside the design folder and oversized files. Decide what happens to pictures, which are stored outside that folder. Reference: `server/zip.ts`.
- **Middle-drag over a running board.** It should pan the canvas, as it does over a paused or static board. Today the running page gets the drag and the canvas stays put. Low priority.

If code from Design Canvas is adapted, follow [the source notes](canvas-provenance.md) and keep its license notice.
