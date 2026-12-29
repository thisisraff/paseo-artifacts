import assert from "node:assert/strict";
import { test } from "node:test";
import { formatSchema } from "../shared/library";
import {
  askChat,
  canAsk,
  chatGone,
  documentStatus,
  editsDocument,
  deleteNotice,
  deletedNotice,
  removalRequest,
  chatArtifact,
  pillTarget,
  showing,
  afterSave,
  changeDocument,
  panel,
  reveal,
  sessionSchema,
  changeBrief,
  changeFile,
} from "../client/workspace";

test("new tab, chat, Library and picker share a workspace identity with validated selection hints", () => {
  const selections = [
    {},
    { chat: "one" },
    { design: "travel", chat: "one" },
    { design: "travel" },
    { design: "second" },
  ];
  for (const selection of selections) {
    const params = panel.params.parse(selection);
    assert.deepEqual(params, selection);
    assert.equal(panel.identity(params), "artifacts");
  }
  for (const target of [
    { unexpected: "key" },
    { design: "../one" },
    { chat: "" },
    { design: ["one"] },
  ])
    assert.ok(!panel.params.safeParse(target).success);
});
test("place only the first reveal beside chat and leave a moved tab in its pane", () => {
  const location = { panelId: "paseo-artifacts/" + panel.id, paneId: "moved" };
  const tabs = [{ panelId: "paseo/agent" }];
  const calls: unknown[][] = [];
  const layout = {
    get: () => ({ tabs }),
    open: (...args: unknown[]) => {
      calls.push(args);
    },
  };
  reveal(layout, { chat: "agent" }, () => assert.fail("linked chat needs no lookup"));
  tabs.push(location);
  reveal(layout, { design: "second" }, () => assert.fail("studio is already open"));
  assert.deepEqual(calls, [
    [
      { panelId: panel.id, params: { chat: "agent" } },
      { intent: "reveal", placement: { type: "beside" } },
    ],
    [{ panelId: panel.id, params: { design: "second" } }, { intent: "reveal" }],
  ]);
});

test("switching and restoring keeps each file’s view, pending move and chat brief independent", () => {
  const trip = {
    manual: { zoom: 1.5, x: 32, y: -68 },
    selected: "day",
    history: ["day", "map"],
    draft: { id: "day", x: 20, y: 11 },
    notice: "Missing link",
  };
  const one = changeFile(sessionSchema.parse({}), "travel", { canvas: trip, chat: "a" });
  const two = changeFile(one, "second", { canvas: { history: [], selected: "place" } });
  const state = changeBrief(changeBrief(two, "a", "A draft"), "b", "B draft");
  const restored = sessionSchema.parse(JSON.parse(JSON.stringify(state)));
  assert.deepEqual(restored.files.travel, { canvas: trip, chat: "a" });
  assert.equal(restored.files.second.canvas?.selected, "place");
  assert.equal(restored.briefs.a, "A draft");
  assert.equal(changeBrief(restored, "b", "").briefs.a, "A draft");
  assert.equal(one.files.second, undefined);
  assert.equal(
    changeFile(restored, "travel", { chat: "b" }).files.travel.canvas?.manual?.zoom,
    1.5,
  );
});

test("a fresh workspace opens as soon as the chat list is empty, without advancing time", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let opens = 0;
  let subscribed = false;
  const layout = {
    get: () => ({ tabs: [{ panelId: "paseo/new_tab" }] }),
    open: () => opens++,
    subscribe() {
      subscribed = true;
      return () => { subscribed = false; };
    },
  };
  reveal(layout, { design: "slides" }, async () => false);
  await Promise.resolve();
  assert.equal(opens, 1);
  assert.equal(subscribed, false);
  t.mock.timers.tick(5000);
  assert.equal(opens, 1);
});

test("cancelling a reveal wins over a late empty result and lookup failures cannot strand a panel", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const opens: unknown[] = [];
  const layout = {
    get: () => ({ tabs: [{ panelId: "paseo/new_tab" }] }),
    open: (target: unknown) => opens.push(target),
    subscribe: () => () => {},
  };
  const cancel = reveal(layout, { design: "first" }, async () => false);
  cancel?.();
  reveal(layout, { design: "second" }, async () => { throw Error("offline"); });
  await Promise.resolve();
  assert.deepEqual(opens, []);
  t.mock.timers.tick(5000);
  assert.deepEqual(opens, [{ panelId: panel.id, params: { design: "second" } }]);
});

test("a cold Library reveal waits for the host to restore the native agent on the left", async () => {
  const tabs = [
    { panelId: "paseo/new_tab" },
    { panelId: "paseo/files" },
    { panelId: "paseo/changes" },
  ];
  let notify = () => {};
  let count = 0;
  const layout = {
    get: () => ({ tabs }),
    open: () => count++,
    subscribe: (fn: () => void) => {
      notify = fn;
      return () => {
        notify = () => {};
      };
    },
  };
  reveal(layout, { design: "travel" }, async () => true);
  await Promise.resolve();
  assert.equal(count, 0);
  tabs.push({ panelId: "paseo/agent" });
  notify();
  notify();
  assert.equal(count, 1);
});

test("a Library creation focuses the empty main pane before opening the chat", async () => {
  const { chatPane } = await import("../client/workspace");
  const tabs = [
    { panelId: "paseo/new_tab", id: "empty", paneId: "left" },
    { panelId: "paseo-artifacts/artifacts-studio", id: "studio", paneId: "right" },
  ];
  assert.equal(chatPane(tabs), "empty");
  assert.equal(chatPane([tabs[1]]), undefined);
});

test("a replacement composer sharing the studio pane moves to the left", async () => {
  const { placeChat } = await import("../client/workspace");
  const calls: unknown[] = [];
  placeChat(
    {
      get: () => ({
        tabs: [
          {
            panelId: "paseo-artifacts/artifacts-studio",
            id: "editor",
            paneId: "right",
            params: {},
          },
          { panelId: "paseo/agent", paneId: "right", params: { agentId: "second" }, id: "agent" },
        ],
        panes: [
          { kind: "main", id: "left" },
          { kind: "main", id: "right" },
        ],
      }),
      move: (...a) => calls.push(a),
    },
    "second",
  );
  assert.deepEqual(calls, [["agent", { type: "pane", paneId: "left" }]]);
});

test("restored copies have a distinct display name without rewriting their manifest", async () => {
  const { fileTitle } = await import("../shared/library");
  assert.equal(fileTitle("planner", "Kyoto"), "Kyoto");
  assert.equal(
    fileTitle("restored-1803dd3a-40b0-4bf8-842c-64e24e52a1be", "Kyoto"),
    "Kyoto · Restored",
  );
});

test("a chosen feedback chat survives tab remount and stays local to its design", () => {
  const s = changeFile(sessionSchema.parse({}), "travel", { chat: "first", replacement: "second" });
  const restored = sessionSchema.parse(
    JSON.parse(JSON.stringify(changeFile(s, "other", { chat: "other-chat" }))),
  );
  assert.equal(restored.files.travel.replacement, "second");
  assert.equal(restored.files.other.replacement, undefined);
  assert.equal(
    changeFile(restored, "travel", { canvas: { history: [] } }).files.travel.replacement,
    "second",
  );
});
test("a design's remembered state is plain JSON once a card or selection closes", () => {
  const editing = {
    target: undefined,
    comment: { board: "trips", element: "title", u: 0, v: 0, text: "Shorter", descriptor: undefined },
  };
  const session = changeFile(sessionSchema.parse({}), "travel", { canvas: { history: [], editing } });
  assert.deepStrictEqual(session, JSON.parse(JSON.stringify(session)));
  assert.equal(session.files.travel.canvas?.editing?.comment?.text, "Shorter");
});

test("an interrupted generation opens the generating chat over a stale tab or feedback choice", async () => {
  const { chatForDesign } = await import("../client/workspace");
  assert.equal(
    chatForDesign("old", "choice", { status: "interrupted", generationAgentId: "creating" }),
    "creating",
  );
  assert.equal(chatForDesign("old", "choice", { status: "ready" }), "choice");
});

test("all registry entries use one tab with separate document scroll and source state", async () => {
  const { formats } = await import("../shared/library");
  const { operations } = await import("../server/formats");
  assert.deepEqual(Object.keys(formats), [formatSchema.enum.design, "document", "slides", "spreadsheet", "app"]);
  assert.deepEqual(Object.keys(operations), [formatSchema.enum.design, "document", "spreadsheet"]);
  const target = panel.params.parse({ document: "Weekend notes.md" });
  assert.equal(panel.identity(target), panel.identity({ design: "weekend" }));
  for (const document of ["../notes.md", "/notes.md", "bad\\file.md", "notes.html"])
    assert.equal(panel.params.safeParse({ document }).success, false);
  assert.equal(
    panel.params.safeParse({ design: "weekend", document: "weekend.md" }).success,
    false,
  );
  const docs = {
    "weekend.md": { mode: "source", preview: 83, source: 311 },
    "other.md": { mode: "preview", preview: 119, source: 0 },
  };
  assert.deepEqual(sessionSchema.parse({ documents: docs }).documents, docs);
  assert.equal(panel.identity(panel.params.parse({ spreadsheet: "lisbon-budget" })), "artifacts");
  assert.equal(
    panel.params.safeParse({ spreadsheet: "lisbon-budget", design: "weekend" }).success,
    false,
  );
  // An unsaved formula-bar input and its failure survive a tab restore.
  const sheets = {
    "lisbon-budget": {
      sheet: "Rates",
      anchor: "B2",
      focus: "B5",
      draft: { sheet: "Rates", cell: "B2", base: "a".repeat(64), text: "=40+5", failure: "Changed" },
    },
  };
  assert.deepEqual(sessionSchema.parse(JSON.parse(JSON.stringify({ sheets }))).sheets, sheets);
});

test("the tab restores unsaved document text, base, cursor, scroll and conflicts per file", () => {
  const first = {
    mode: "preview",
    preview: 75,
    source: 305,
    selection: { start: 5, end: 9 },
    draft: { base: "a".repeat(64), text: "" },
    failure: { status: "conflict", message: "Changed" },
  };
  const other = { mode: "source", preview: 1, source: 2 };
  const { documents } = sessionSchema.parse(
    JSON.parse(JSON.stringify({ documents: { "packing.md": first, "other.md": other } })),
  );
  assert.deepEqual(documents, { "packing.md": first, "other.md": other });
});

test("save completion keeps tab state JSON-safe and preserves newer typing", () => {
  const sent = { base: "a", text: "submitted" };
  const view = { mode: "source" as const, source: 0, preview: 0, draft: sent };
  const saved = changeDocument(view, (current) => afterSave(current, sent, "b"));
  assert.deepEqual(saved, { mode: "source", source: 0, preview: 0 });
  const typed = { ...view, draft: { ...sent, text: "more" } };
  assert.deepEqual(changeDocument(typed, (current) => afterSave(current, sent, "b")).draft, {
    base: "b",
    text: "more",
  });
  const reloaded = { ...view, draft: { base: "c", text: "different" } };
  assert.deepEqual(
    changeDocument(reloaded, (current) => afterSave(current, sent, "b")),
    reloaded,
  );
});
test("source undo groups a typing burst, splits words and resets across a disk update", async () => {
  const { typingHistory } = await import("../client/typing");
  const h = typingHistory();
  let text = "";
  for (const char of "pack shoes") {
    h.record(text, text + char, text.length, text.length, "insertText", 0);
    text += char;
  }
  const prev = h.step(text, 10, 10, false)!;
  assert.equal(prev.text, "pack ");
  assert.equal(h.step(prev.text, 5, 5, true)?.text, text);
  assert.equal(h.step("external", 0, 0, false), undefined);
});

test("chat cards only open the linked file in this workspace and conversation", () => {
  const files = [
    { key: "travel", type: formatSchema.enum.design, title: "Lisbon" },
    { key: "packing-deadbeef.md", type: "document", title: "Packing" },
  ] as const;
  const link = { agentId: "agent", workspaceId: "studio", key: "travel" };
  const card = (data: unknown, list: readonly (typeof files)[number][] = files) =>
    chatArtifact(data, "studio", "agent", list);
  assert.equal(card(link), files[0]);
  assert.equal(card({ ...link, workspaceId: "other" }), undefined);
  assert.equal(card({ ...link, agentId: "other" }), undefined);
  assert.equal(card({ ...link, key: "deleted" }), undefined);
  assert.equal(card({ ...link, format: "document" }), undefined);
  assert.equal(card({ ...link, format: "document", key: "pending-deadbeef.md" }), files[1]);
});

test("a fresh + tab returns to the original studio without closing any saved or dirty tab", async () => {
  const { reuseChooser } = await import("../client/workspace");
  const id = "paseo-artifacts/" + panel.id;
  const calls: unknown[] = [];
  const tabs = [
    { panelId: id, id: "original", modified: true },
    { panelId: id, id: "empty", modified: false },
  ];
  let notify = () => {};
  const layout = {
    get: () => ({ tabs }),
    subscribe: (listener: () => void) => {
      notify = listener;
      return () => {
        notify = () => {};
      };
    },
    close: (id: string) => {
      calls.push(id);
    },
    open: (...args: unknown[]) => {
      calls.push(args);
    },
  };
  reuseChooser(layout, { id: "original", state: undefined });
  reuseChooser(layout, { id: "empty", state: { files: {} } });
  assert.deepEqual(calls, []);
  reuseChooser(layout, { id: "empty", state: undefined });
  assert.deepEqual(calls, ["empty"], "wait for the fresh tab to leave the layout");
  tabs.pop();
  notify();
  notify();
  assert.deepEqual(calls, ["empty", [{ panelId: panel.id, params: {} }, { intent: "reveal" }]]);
  calls.length = 0;
  reuseChooser(layout, { id: "empty", state: undefined });
  assert.deepEqual(calls, []);
});

test("a fresh + tab moves beside the chat it would cover, and nothing else moves", async () => {
  const { besideChat } = await import("../client/workspace");
  const studio = "paseo-artifacts/" + panel.id;
  const moved = (
    panes: [string, string | null][],
    { state, refuse }: { state?: unknown; refuse?: boolean } = {},
  ) => {
    const calls: unknown[] = [];
    const tabs = panes.map(([panelId, paneId], i) => ({ id: "tab" + i, panelId, paneId }));
    besideChat(
      {
        get: () => ({ tabs }),
        move: (id, placement) => {
          calls.push([id, placement]);
          if (placement.type === "split" && refuse) throw Error("cannot be split any further");
          return { paneId: placement.type === "beside" ? "side" : "new" };
        },
      },
      { id: "tab0", state },
    );
    return calls;
  };
  const beside = ["tab0", { type: "beside" }];
  const split = (paneId: string) => ["tab0", { type: "split", paneId, side: "right" }];
  const chat = "paseo/agent";
  assert.deepEqual(moved([[studio, "left"], [chat, "left"]]), [beside]);
  assert.deepEqual(
    moved([[studio, "left"], [chat, "left"], ["paseo/file", "side"]]),
    [beside],
    "a side pane without a chat",
  );
  const last: [string, string][] = [[studio, "side"], [chat, "side"]];
  assert.deepEqual(moved(last), [beside, split("side")], "the only chat is in the side pane");
  assert.deepEqual(
    moved([[studio, "left"], [chat, "left"], [chat, "side"]]),
    [beside, split("left")],
    "a chat in both panes",
  );
  assert.deepEqual(moved(last, { refuse: true }), [beside, split("side")], "too deep to split");
  assert.deepEqual(moved([[studio, "left"], [chat, "side"]]), [], "a pane of its own");
  assert.deepEqual(moved([[studio, "left"], ["paseo/file", "left"]]), [], "no chat");
  assert.deepEqual(moved([[studio, "left"], [chat, "left"]], { state: { files: {} } }), [], "used");
  assert.deepEqual(moved([[studio, null], [chat, null]]), [], "phone sheets");
});

test("chooser membership and labels come from the picker even when Gallery history is stale", async () => {
  const { chooserRows } = await import("../client/workspace");
  const { listArtifacts } = await import("../shared/library");
  const live = listArtifacts.output.parse([
    { type: "spreadsheet", key: "trip", title: "Trip costs" },
    { type: formatSchema.enum.design, key: "trip", title: "Revised itinerary" },
    { type: "document", key: "new.md", title: "Packing list" },
    { type: formatSchema.enum.design, key: "broken", title: "Broken", broken: true },
    { type: formatSchema.enum.design, key: "deck", title: "Slides", kind: "deck" },
  ]);
  const rows = chooserRows(live, [
    { type: formatSchema.enum.design, key: "gone", title: "Gone", edited: 1, openedAt: 99 },
    { type: formatSchema.enum.design, key: "trip", title: "Old title", edited: 2, openedAt: 8 },
    { type: "spreadsheet", key: "trip", title: "Old costs", edited: 3, openedAt: 7 },
  ]);
  assert.deepEqual(rows.map((row) => row.title), ["Revised itinerary", "Trip costs", "Packing list", "Slides"]);
  assert.equal(rows[3].kind, "deck");
});

test("the Artifact pill opens the chat's linked artifact in its own format, else a brief", () => {
  const files = [
    { key: "travel", type: formatSchema.enum.design, title: "Lisbon" },
    { key: "packing-deadbeef.md", type: "document", title: "Packing" },
    { key: "budget", type: "spreadsheet", title: "Budget" },
  ] as const;
  const link = { agentId: "agent", workspaceId: "studio" };
  const pill = (data: unknown) => pillTarget(data, "studio", "agent", files);
  assert.deepEqual(pill({ ...link, key: "pending-deadbeef.md", format: "document" }), {
    document: "packing-deadbeef.md",
    chat: "agent",
  });
  assert.deepEqual(pill({ ...link, key: "budget", format: "spreadsheet" }), { spreadsheet: "budget", chat: "agent" });
  assert.deepEqual(pill({ ...link, key: "travel" }), { design: "travel", chat: "agent" });
  assert.deepEqual(pill(undefined), { chat: "agent" });
  assert.deepEqual(pill({ ...link, key: "deleted" }), { chat: "agent" });
});

test("a later + chooser supersedes a waiting Library document, including its timeout", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const tabs = [{ panelId: "paseo/new_tab" }];
  let notify = () => {};
  let opens = 0;
  const layout = {
    get: () => ({ tabs }),
    subscribe(listener: () => void) {
      notify = listener;
      return () => { notify = () => {}; };
    },
    open: () => opens++,
  };
  reveal(layout, { document: "harbor-report.md" }, async () => false);
  t.mock.timers.tick(850);
  tabs.push({ panelId: "paseo-artifacts/" + panel.id });
  notify();
  tabs.pop(); // Closing the chooser must not resurrect the document either.
  await Promise.resolve();
  t.mock.timers.tick(5400);
  notify();
  assert.equal(opens, 0);
});

test("Ask uses a workspace's only chat without a choice; two chats keep the chooser", () => {
  const one = [{ id: "solo" }];
  const two = [{ id: "a" }, { id: "b" }];
  assert.equal(askChat(one, undefined), "solo", "no linked chat, one chat: use it");
  assert.equal(askChat(one, "archived-owner", true), "solo", "the linked chat is really gone, one chat: use it");
  assert.equal(askChat(one, "unconfirmed-owner"), undefined, "never replace a chat that may still exist");
  assert.equal(askChat(two, "b"), "b", "the linked or chosen chat wins");
  assert.equal(askChat(two, undefined), undefined, "two chats: choose");
  assert.equal(askChat(two, "gone", true), undefined);
  assert.equal(askChat([], undefined), undefined);
});

test("Ask keeps a chat Paseo hasn't loaded since a restart, and hides ones it can't use", () => {
  const chat = { workspaceId: "studio", background: false, status: "idle" };
  assert.ok(canAsk(chat, "studio"));
  assert.ok(canAsk({ ...chat, status: "closed" }, "studio"));
  assert.ok(!canAsk({ ...chat, status: "error" }, "studio"));
  assert.ok(!canAsk({ ...chat, background: true }, "studio"));
  assert.ok(!canAsk(chat, "review"));
});

test("an owner is gone only when Paseo says it is deleted, archived or in another workspace", async () => {
  const look = (found: unknown, chat: object = {}) =>
    chatGone({ agents: { ref: () => ({ workspaceId: "studio", archivedAt: null, ...chat, refresh: async () => found }) } } as never, "studio", "maker");
  assert.equal(await look({}), false);
  assert.equal(await look({}, { status: "error" }), false);
  assert.equal(await look(null, { workspaceId: null }), true);
  assert.equal(await look({}, { archivedAt: "2026-12-18T10:00:00Z" }), true);
  assert.equal(await look({}, { workspaceId: "review" }), true);
  const offline = { agents: { ref: () => ({ refresh: async () => Promise.reject(Error("offline")) }) } };
  await assert.rejects(chatGone(offline as never, "studio", "maker"), /offline/);
});

// Paseo removes most worktree folders on archive and doesn't tell plugins where they were.
const lastCopy =
  "The workspace folder may be gone, so this may be the last copy. Files committed to Git can still come back.";
test("the Delete dialog names a copy by its title, without the internal key", () => {
  const card = { title: "train-fares", key: "train-fares-2a1279aa-8227-4099-8eae-3f0510126fce" };
  assert.equal(
    deleteNotice(card),
    "This removes “train-fares” from the workspace and deletes its history in Artifacts. Git keeps anything you committed. Other copies are unaffected. You can’t undo this here.",
  );
  assert.equal(
    deleteNotice({ ...card, archive: {} }),
    `This removes Artifacts’ archived copy and its history. ${lastCopy} Other copies are unaffected. You can’t undo this here.`,
  );
  // A broken copy names exactly what goes, below the notice.
  assert.equal(
    deleteNotice({ ...card, broken: true }),
    "Artifacts can’t read “train-fares”. Delete removes only the files below from the workspace. Git keeps anything you committed. You can’t undo this here.",
  );
});

test("a damaged archived copy is deleted as an archive, not as a broken live file", async () => {
  const { recent } = await import("../shared/gallery");
  const archive = {
    project: "p", workspace: "w".repeat(64), name: "Review", artifactId: "2a1279aa-8227-4099-8eae-3f0510126fce",
    snapshot: "a".repeat(64), edited: 1, type: formatSchema.enum.design, title: "Trips",
  };
  const damaged = { ...archive, damage: { reason: "A saved file is missing." } };
  const live = { key: "trips", type: formatSchema.enum.design, title: "trips", edited: 1 };
  const [card] = recent([], [damaged]);
  assert.deepEqual(removalRequest(card), { source: { archive: damaged } });
  assert.ok(deleteNotice(card).startsWith("This removes Artifacts’ archived copy and its history. " + lastCopy));
  assert.deepEqual(removalRequest(recent([], [archive])[0]), { source: { archive } });
  const [broken] = recent([{ id: "ws", label: "Studio", items: [{ ...live, broken: true }] }]);
  assert.deepEqual(removalRequest(broken), { broken: { workspaceId: "ws", type: live.type, key: "trips" } });
  const [healthy] = recent([{ id: "ws", label: "Studio", items: [{ ...live, artifactId: archive.artifactId }] }]);
  assert.deepEqual(removalRequest(healthy), {
    source: { workspaceId: "ws", type: live.type, key: "trips", artifactId: archive.artifactId },
  });
});

test("a chat revising this document shows Agent editing; typed or conflicting edits keep their own status", () => {
  const agent = (status: string, key: string | null, workspaceId = "studio") => ({
    workspaceId,
    status,
    metadata: { "paseo-artifacts.document-request": key && { workspaceId, agentId: "chat", key, rootId: "r", request: "q" } },
  });
  const doc = "rainy-weekend.md";
  assert.equal(editsDocument(agent("running", doc), "studio", doc), true);
  assert.equal(editsDocument(agent("idle", doc), "studio", doc), false, "an Ask not sent yet");
  assert.equal(editsDocument(agent("running", "other.md"), "studio", doc), false);
  assert.equal(editsDocument(agent("running", doc, "elsewhere"), "studio", doc), false);
  assert.equal(editsDocument(agent("running", null), "studio", doc), false);
  const idle = { busy: false, conflict: false, draft: false, editing: false };
  assert.equal(documentStatus(idle), "Saved");
  assert.equal(documentStatus({ ...idle, editing: true }), "Agent editing…");
  assert.equal(documentStatus({ ...idle, editing: true, draft: true }), "Unsaved");
  assert.equal(documentStatus({ ...idle, editing: true, conflict: true }), "Conflicted");
  assert.equal(documentStatus({ ...idle, busy: true }), "Saving…");
});

test("the archived Delete doesn't promise that workspace files remain", () => {
  assert.equal(deletedNotice({ archive: {} }), "Archived copy deleted from Artifacts.");
  assert.equal(deletedNotice({}), "Working copy deleted.");
});

test("a hidden composer after Ask leaves a send hint only for the attached design or deck", async () => {
  const { attachedHint, focusAttached } = await import("../client/ask-failure");
  const url = "paseo-artifacts://design/book/1234";
  assert.equal(await focusAttached({ focus: async () => { throw Error("hidden"); } }), false);
  const hint = attachedHint("book", url);
  assert.match(hint!, /Restore pane/);
  assert.match(hint!, /Send/);
  assert.doesNotMatch(hint!, /retry|failed/i);
  assert.equal(attachedHint("book", undefined), undefined);
  assert.equal(attachedHint("book", url.replace("book/", "book-copy/")), undefined);
  assert.equal(await focusAttached({ focus: async () => {} }), true);
});

test("a chat's card hides only while a visible panel shows the same file", () => {
  const panes = (activeTabId: string) => [{ id: "side", kind: "main" as const, tabIds: ["studio", "other"], activeTabId }];
  const tab = (params: object) =>
    [{ id: "studio", paneId: "side", panelId: "paseo-artifacts/artifacts-studio", params, locations: [], title: "Artifacts", modified: false }] as never;
  const map = tab({ design: "map", chat: "agent" });
  assert.equal(showing({ panes: panes("studio"), tabs: map }, formatSchema.enum.design, "map"), true);
  assert.equal(showing({ panes: panes("studio"), tabs: map }, formatSchema.enum.design, "poster"), false);
  assert.equal(showing({ panes: panes("other"), tabs: map }, formatSchema.enum.design, "map"), false);
  assert.equal(showing({ panes: [], tabs: map }, formatSchema.enum.design, "map"), false);
  assert.equal(showing({ panes: panes("studio"), tabs: tab({ document: "a.md" }) }, "document", "a.md"), true);
  assert.equal(showing({ panes: panes("studio"), tabs: tab({}) }, formatSchema.enum.design, "map"), false);
});
