# One Library across computers

With more than one computer in Paseo, the Artifacts Library on desktop and web lists the artifacts on all of them. Each card opens on the computer it lives on. Nothing is copied or synced between computers.

Only the list of cards, and the saved pictures on them, cross from one computer to another. Opening, editing, Ask and Create run in that computer's own copy of Artifacts, on its own files, so two computers can have different Artifacts versions.

## What it does

- Cards from every connected computer appear in one list, newest first, each labelled with its computer.
- A filter shows all computers or one, and is remembered on this device.
- Search across computers matches titles only. With only the computer whose Library is open selected, it also searches inside files.
- Cards from other computers only open. Star, Quick look and Manage are on the open Library's own cards. **Starred** and **Updated** include other computers' cards, as marked in their own Library.
- With one computer in Paseo there is no filter, no label and no stored cache.

## How it works

| Part | Where |
| --- | --- |
| The shared list, and what each computer's copy offers in it | `client/copies.ts` |
| The entry format, card checks, merging, computer states, title search and the cache format | `shared/one-library.ts` |
| Reading each computer, the filter, the status lines and saving the cache | `client/one-library.tsx` |
| Another computer's saved picture | `client/remote-poster.web.tsx` |

**Shared list.** Paseo runs one copy of the plugin's client per computer, all in the same window. Each copy adds an entry to a list on `globalThis`: `{ v1: { serverId, cards, open, poster, image } }`. The copy drawing the Library asks every other entry for its cards, checks them one by one and drops any it can't read. It gives each computer 30 seconds, and tries again 5 seconds after a failure. A slow computer holds up only its own cards.

**Opening a card** switches Paseo to the card's workspace on its computer, then calls that entry's `open`.

**Changing the format.** Add optional fields to `v1`, or add a `v2` beside it and keep serving `v1`. Copies ignore entries they can't read, so versions never negotiate.

**Device cache.** Two device-scoped Paseo settings are stored in the app:

- `library-computer` holds the filter choice.
- `library-last-seen` holds, for each computer, its name, when it was last seen and its 100 newest cards. A card has a title, type, key, workspace ID and name, and edit time. Names and titles are cut at 200 characters. File contents, excerpts and pictures are never stored.

If a workspace can't be read, its last known cards are kept. A computer removed from Paseo is dropped the next time the Library opens. If the cache is unreadable or was written by a newer version, the Library shows live cards only and leaves it alone.

## When a computer isn't available

| Situation | What the Library shows |
| --- | --- |
| Off or unreachable | “… is offline · last seen …” |
| Artifacts isn't allowed, isn't installed, or has no shared list (0.1.0) | “Artifacts isn’t available on … from this app”, pointing to that computer's plugin settings |
| Its cards can't be read | “Couldn’t load artifacts from …”, and it tries again |

In each case its last known cards stay, greyed and without pictures, and can't be opened. Other computers keep working, and the cards go live again without a reload.

**If copies stop sharing a window.** Paseo's documentation doesn't promise the shared window, and only `client/copies.ts` relies on it. Without it, each copy finds only itself: the Library shows its own computer's cards, and the others as unavailable with any last known cards.

## Known limits

- The phone app shows one computer at a time.
- A new browser or device has no last known cards for a computer until it has seen that computer on.
- Dismissing Paseo's question about allowing Artifacts counts as “no” on that device, and Paseo doesn't ask again. To allow it later, open **Settings → the computer → Plugins → Artifacts → Allow on this device**.
- If you load the Library address of a computer that is off, Paseo keeps showing its spinner. Choose **Artifacts** in the sidebar to open the Library of one that is on.
- The checks below use direct loopback connections and Chrome. They don't cover the desktop app, relay connections or Windows.

Deliberately not built:

- syncing or copying artifacts between computers, or opening one while its computer is off
- starring, deleting or previewing another computer's artifact from the combined list
- starting a new artifact on another computer from this Library
- searching inside files across computers
- agents reaching artifacts on another computer

## Checks

These start two disposable Paseos on loopback, with temporary homes and relay off, and drive them in headless Chrome. They need `paseo` on `PATH` and Google Chrome. Last run with Paseo 0.22.3.

```sh
npm run qa:hosts                            # what the Library relies on in Paseo itself
npm run qa:library-hosts                    # browsing, opening, going off and coming back
npm run qa:library-hosts -- --unavailable   # not allowed, slow, an older Artifacts, a newer cache
```

Run `qa:hosts` first on each new Paseo version. To test another version, put its `paseo` first on `PATH` and set `ARTIFACTS_WEB_DIST` to its web build, as described in the [QA guide](qa.md#development).

`--unavailable` builds the older Artifacts from the 0.1.0 commit in this repository's history, so it needs a full clone. In a shallow one, run `git fetch --unshallow` first. Screenshots go to `.qa/one-library/`, which Git ignores.
