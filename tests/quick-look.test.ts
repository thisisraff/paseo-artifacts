import { home } from "./home";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { edit, initialize, preview, publish, sourceRevision, updatePins } from "../server/store";
import { archive, archived } from "../server/revisions";
import { documentRoot, writeDocument, saveDocument } from "../server/documents";
import { browse } from "../server/gallery-marks";
import { searchWorkspace } from "../server/gallery-search";
import { withSummary } from "../server/change-summary";
import { quickLook } from "../server/quick-look";

const workspace = () => mkdtemp(join(home, "quick-"));
const html = (text: string) =>
  '<html><body><main data-art-id="time">' + text + "</main></body></html>";
test("concurrent summaries stay with their publish, Compare selects the last two versions, Quick look keeps Updated", async () => {
  const project = "trips",
    root = await workspace();
  const a = await initialize(root, "Route", project);
  const b = await initialize(root, "Menu", project);
  await browse(root, project);
  const render = (key: string, label: string, base?: string) =>
    publish(
      root,
      key,
      html(label),
      undefined,
      undefined,
      base ? sourceRevision(html(base)) : undefined,
      project,
    );
  await Promise.all([
    withSummary("Added a route", () => render(a, "First")),
    withSummary("Added lunch", () => render(b, "Lunch")),
  ]);
  const cards = await browse(root, project);
  const source = (key: string) => ({ ...cards.find((c) => c.key === key)!, root, project });
  assert.equal((await quickLook(source(a), false)).summary, "Added a route");
  assert.equal((await quickLook(source(b), false)).summary, "Added lunch");
  assert.equal((await searchWorkspace(root, project, "added lunch"))[0].field, "Change");
  await withSummary("Added evening", () => render(a, "Second", "First"));
  await render(a, "Third", "Second");
  const latest = await quickLook(source(a), false);
  assert.ok(latest.compare);
  assert.match(latest.summary, /agent/i);
  assert.match(latest.capture!.html, /Third/);
  const previous = await quickLook(source(a), true);
  assert.match(previous.capture!.html, /Second/);
  assert.equal(previous.summary, "Added evening");
  assert.ok((await browse(root, project)).every((c) => c.updated));
  await writeFile(join(root, "artifacts/designs", a, "first.html"), html("External"));
  assert.match((await quickLook(source(a), true)).capture!.html, /Third/);
});
test("archived Markdown Compare and manual change summary", async () => {
  const project = "notes",
    root = await workspace();
  await documentRoot(root, true);
  const before = "# Before";
  const { key } = await writeDocument(root, "pending-aaaabbbb.md", before, project, "guide");
  await saveDocument(root, project, key, sourceRevision(before), "# After");
  await archive(project, root, "Old");
  await rm(root, { recursive: true });
  const [item] = await archived(project);
  const source = { archive: item };
  assert.equal((await quickLook(source, false)).markdown, "# After");
  assert.equal((await quickLook(source, false)).summary, "Edited by you");
  assert.equal((await quickLook(source, true)).markdown, before);
});
test("interactive boards without captures return no source or scripts", async () => {
  const root = await workspace(),
    project = "clock",
    key = await initialize(root, "Clock", project);
  const js = html("Clock").replace("</body>", "<script>const secret=1</script></body>");
  await publish(
    root,
    key,
    js,
    undefined,
    { id: "time", title: "Clock", width: 600, height: 400, mode: "interactive" },
    undefined,
    project,
  );
  const view = await quickLook({ ...(await browse(root, project))[0], root, project }, false);
  assert.equal(view.capture, null);
  assert.ok(!JSON.stringify(view).includes("secret"));
});

test("available chat lookup only reads a linked agent snapshot in the same workspace", async () => {
  const { linkedChat } = await import("../server/quick-look");
  const ref = {
    workspaceId: "one",
    status: "idle",
    current: () => ({ provider: "codex", title: "Ferry times" }),
    refresh: async () => true,
  };
  const paseo = { agents: { ref: () => ref } } as unknown as Parameters<typeof linkedChat>[0];
  const source = {
    type: "document" as const,
    key: "map.md",
    workspaceId: "one",
    root: home,
    project: "chat",
    artifactId: "map",
  };
  assert.equal((await linkedChat(paseo, source, "guide")).agentId, "guide");
  ref.workspaceId = "other";
  assert.equal((await linkedChat(paseo, source, "guide")).agentId, undefined);
  ref.workspaceId = "one";
  ref.status = "closed";
  assert.equal((await linkedChat(paseo, source, "guide")).agentId, "guide", "not loaded since a restart");
  assert.equal((await linkedChat(paseo, source, "guide")).reason, undefined);
  const unavailable = async (state: object) => {
    const gone = { agents: { ref: () => ({ ...ref, ...state }) } } as unknown as typeof paseo;
    const { agentId, reason } = await linkedChat(gone, source, "guide");
    assert.deepEqual([agentId, reason], [undefined, "Original agent unavailable"]);
  };
  await unavailable({ archivedAt: "2026-12-18T10:00:00Z" });
  await unavailable({ refresh: async () => null });
  await unavailable({ refresh: async () => Promise.reject(Error("offline")) });
  await unavailable({ status: "error" });
});

test("static stills keep both hashes outside the interactive cache, recover from damage and delete with their copy", async () => {
  const { readFile, realpath } = await import("node:fs/promises");
  const { prepareDelete, confirmDelete } = await import("../server/delete");
  const root = await workspace(),
    project = "postcards",
    key = await initialize(root, "Postcard", project);
  await publish(root, key, html("First"), undefined, undefined, undefined, project);
  await publish(
    root,
    key,
    html("Second"),
    undefined,
    undefined,
    sourceRevision(html("First")),
    project,
  );
  const source = { ...(await browse(root, project))[0], root, project };
  const dir = join(
    home,
    "plugin-data/paseo-artifacts/posters",
    sourceRevision(await realpath(root)),
  );
  const name = sourceRevision(JSON.stringify([key, "first"]));
  const cache = join(dir, name + ".static.json");
  await quickLook(source, false);
  await quickLook(source, true);
  const entries = JSON.parse(await readFile(cache, "utf8"));
  assert.deepEqual(
    entries.map((e: { revision: string }) => e.revision),
    [sourceRevision(html("First")), sourceRevision(html("Second"))],
  );
  await assert.rejects(readFile(join(dir, name + ".json")), { code: "ENOENT" });
  await writeFile(cache, "broken");
  assert.equal((await quickLook(source, true)).capture?.html, html("First"));
  await confirmDelete(await prepareDelete(source), true, async () => false);
  await assert.rejects(readFile(cache), { code: "ENOENT" });
});

test("Quick look keeps an agent revision's summary after Undo and Redo, even when pins changed since", async () => {
  const project = "pack",
    root = await workspace();
  const key = await initialize(root, "Pack", project);
  await publish(root, key, html("Away"), undefined, undefined, undefined, project);
  const [board] = (await preview(root, key, project)).boards;
  const screen = { ...board, title: board.id };
  await withSummary("Named Porto", () =>
    publish(root, key, html("Porto"), undefined, screen, board.sourceRevision, project, undefined, "turn"),
  );
  const pin = { kind: "pin", board: board.id, element: "time", u: 0.5, v: 0.5, text: "Bigger" } as const;
  await updatePins(root, key, project, pin);
  const history = async (kind: "undo" | "redo") =>
    edit(root, key, (await preview(root, key, project)).revision, { kind }, project);
  await history("undo");
  await history("redo");
  const [card] = await browse(root, project);
  assert.equal((await quickLook({ ...card, root, project }, false)).summary, "Named Porto");
});
