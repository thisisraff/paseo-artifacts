import { home } from "./home";
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { dataBridge, inTurn, liveBoard } from "../client/board-data";
import { takeSnapshot } from "../client/frame";
import * as boards from "../server/board-data";
import { loadPoster, storePoster, watchPoster } from "../server/posters";
import { confirmDelete, prepareBrokenDelete, prepareDelete } from "../server/delete";
import { gallery } from "../server/gallery";
import { browse } from "../server/gallery-marks";
import { continueIn, readArchive } from "../server/library";
import { quickLook } from "../server/quick-look";
import { folder, sourceRevision } from "../server/files";
import { archive, archived } from "../server/revisions";
import { edit, initialize, preview, publish } from "../server/store";
import { boardData, dataLimit, dataRequest, keyLimit, type DataReply, type DataRequest } from "../shared/board-data";
import { formatSchema } from "../shared/library";
import { newerMessage } from "../shared/storage";

const project = "habits";
const page = '<html><body><h1 data-art-id="title">Habits</h1><script>start()</script></body></html>';
const still = '<html><body><h1 data-art-id="title">Notes</h1></body></html>';
const screen = (id: string, mode?: "interactive") => ({ id, title: id, width: 800, height: 600, mode });
const design = formatSchema.enum.design;
const store = join(home, "plugin-data/paseo-artifacts/state");
const copies = async () => (await readdir(store, { recursive: true }).catch(() => [])).filter((n) => n.endsWith(".json"));
type Args = Parameters<typeof boards.boardState>;
const boardState = async (...args: Args) => ({ value: (await boards.boardState(...args)).value });
const workspace = () => mkdtemp(join(home, "data-"));

async function tracker() {
  const root = await workspace();
  const key = await initialize(root, "Habits", project);
  await publish(root, key, page, undefined, screen("week", "interactive"), undefined, project);
  await publish(root, key, page, undefined, screen("month", "interactive"), undefined, project);
  await publish(root, key, still, undefined, screen("notes"), undefined, project);
  const dir = join(root, "artifacts/designs", key);
  const ask = (request: DataRequest, board = "week") => boardState(root, project, key, board, request);
  const [{ artifactId }] = await gallery(root, project);
  return { root, key, dir, file: join(dir, "state.json"), ask, source: { root, project, type: design, key, artifactId: artifactId! } };
}
const set = (key: string, value: unknown) => ({ op: "set" as const, key, value: JSON.stringify(value) });
const get = (key: string) => ({ op: "get" as const, key });

// The real RPC contract and handler, over a workspace that can be archived.
function server(root: string, state: { archivingAt?: string } = {}) {
  let handler!: (input: unknown, context: unknown) => Promise<unknown>;
  boards.registerBoardData({
    handle: (_: unknown, fn: typeof handler) => void (handler = fn),
  } as unknown as PluginServerContext);
  const ref = { refresh: async () => true, directory: root, projectId: project, current: () => state };
  return async (input: unknown): Promise<DataReply> =>
    boardData.output.parse(
      await handler(boardData.input.parse(input), { paseo: { workspaces: { ref: () => ref } } }),
    );
}
const value = (reply: DataReply) => ("value" in reply ? { value: reply.value } : reply);

test("a board's saved data survives a reopen, outside the design's revisions", async () => {
  const { root, key, file, ask } = await tracker();
  const before = await preview(root, key, project);
  await ask(set("water", [1, 2]));
  await ask(set("walk", { "2026-12-22": true }), "month");
  assert.deepEqual(await ask(get("water"), "month"), { value: "[1,2]" });
  assert.deepEqual(await ask({ op: "list" }), { value: '["water","walk"]' });
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), {
    version: 1,
    data: { water: [1, 2], walk: { "2026-12-22": true } },
  });
  await ask({ op: "delete", key: "water" });
  assert.deepEqual(await ask(get("water")), { value: "null" });
  assert.deepEqual(await ask(get("constructor")), { value: "null" });
  const after = await preview(root, key, project);
  assert.deepEqual([after.revision, after.undo], [before.revision, before.undo]);
});

test("writes from two boards at once keep every key", async () => {
  const { ask, file, dir } = await tracker();
  await Promise.all(
    Array.from({ length: 40 }, (_, i) => ask(set("k" + i, i), i % 2 ? "week" : "month")),
  );
  const { data } = JSON.parse(await readFile(file, "utf8"));
  assert.deepEqual(data, Object.fromEntries(Array.from({ length: 40 }, (_, i) => ["k" + i, i])));
  assert.deepEqual((await readdir(dir)).filter((n) => n.startsWith(".tmp")), []);
});

test("refused requests write nothing", async () => {
  const { root, key, file, ask } = await tracker();
  const call = server(root);
  const source = { workspaceId: "w", key };
  const send = (request: unknown, board = "week") => call({ source, board, request });
  for (const bad of ["", "x".repeat(129), "a\nb", "__proto__", 4])
    await assert.rejects(send({ op: "set", key: bad, value: "1" }), String(bad));
  await assert.rejects(send({ op: "set", key: "big", value: "x".repeat(dataLimit + 1) }));
  await assert.rejects(send({ ...set("a", 1), path: "../other" }));
  assert.match(JSON.stringify(await send({ op: "set", key: "a", value: "{" })), /Save a JSON value/);
  // Every character fits the request limit, but not the file limit in UTF-8.
  assert.match(JSON.stringify(await send(set("big", "é".repeat(dataLimit / 2)))), /256 KB/);
  for (const board of ["notes", "gone"])
    assert.match(JSON.stringify(await send(set("a", 1), board)), /can’t use saved data/);
  await assert.rejects(readFile(file), { code: "ENOENT" });
  assert.deepEqual(value(await send(set("a", 1))), { value: "null" });

  const full = JSON.stringify({ data: Object.fromEntries(Array.from({ length: keyLimit }, (_, i) => [i, 0])) });
  await writeFile(file, full);
  assert.match(JSON.stringify(await send(set("one more", 1))), /1000 keys/);
  assert.equal(await readFile(file, "utf8"), full);
  await ask(set("3", 1));
  assert.deepEqual(await ask(get("3")), { value: "1" });
});

test("an unreadable, newer or linked state.json is left alone, and no path reaches the page", async () => {
  const { root, key, file, ask } = await tracker();
  const call = server(root);
  const send = (request: DataRequest) => call({ source: { workspaceId: "w", key }, board: "week", request });
  await ask(set("a", 1));
  for (const [bytes, message] of [["{", /can’t be read/], ['{"version":9,"data":{}}', RegExp(newerMessage)]] as const) {
    await writeFile(file, bytes);
    for (const request of [get("a"), set("a", 2)]) {
      const reply = await send(request);
      assert.ok("error" in reply);
      assert.match(reply.error, message);
      assert.doesNotMatch(reply.error, /\//);
    }
    assert.equal(await readFile(file, "utf8"), bytes);
  }
  const outside = join(root, "outside.json");
  await writeFile(outside, "mine");
  await rm(file);
  await symlink(outside, file);
  await assert.rejects(send(set("a", 2)));
  assert.equal(await readFile(outside, "utf8"), "mine");
});

test("an archived design can read its data, refuses writes, and Continue in… brings the data back", async () => {
  const { root, ask, source } = await tracker();
  await ask(set("water", 3));
  await ask(set("water", 4));
  await archive(project, root, "Old");
  await rm(root, { recursive: true });
  const item = (await archived(project)).find((a) => a.artifactId === source.artifactId)!;
  const call = server(root);
  assert.deepEqual(value(await call({ source: { archive: item }, board: "week", request: get("water") })), { value: "4" });
  for (const request of [set("water", 5), { op: "delete", key: "water" }])
    assert.match(JSON.stringify(await call({ source: { archive: item }, board: "week", request })), /read-only/);

  const dest = { root: await workspace(), project };
  const copy = await continueIn({ archive: item }, dest, async () => false);
  assert.deepEqual(await boardState(dest.root, project, copy.key, "week", get("water")), { value: "4" });
  // Archived again before any board ran, and still there.
  await archive(project, dest.root, "Newer");
  await rm(dest.root, { recursive: true });
  const again = (await archived(project)).find((a) => a.artifactId === source.artifactId)!;
  const last = { root: await workspace(), project };
  const { key } = await continueIn({ archive: again }, last, async () => false);
  assert.deepEqual(await boardState(last.root, project, key, "week", get("water")), { value: "4" });

  const before = (await copies()).length;
  await confirmDelete(await prepareDelete({ archive: again }), true, async () => true);
  assert.equal((await copies()).length, before - 1);
});

test("a live copy takes the data along and then keeps its own", async () => {
  const { ask, source } = await tracker();
  await ask(set("water", 1));
  const dest = { root: await workspace(), project };
  const { key } = await continueIn(source, dest, async () => true);
  await boardState(dest.root, project, key, "week", set("water", 9));
  assert.deepEqual(await ask(get("water")), { value: "1" });
});

test("Delete removes the saved data and its stored copy, and refuses if a board saved meanwhile", async () => {
  const { dir, ask, source } = await tracker();
  const before = (await copies()).length;
  await ask(set("water", 1));
  assert.equal((await copies()).length, before + 1);
  const stale = await prepareDelete(source);
  await ask(set("water", 2));
  await assert.rejects(confirmDelete(stale, true, async () => false));
  assert.deepEqual(await ask(get("water")), { value: "2" });
  await confirmDelete(await prepareDelete(source), true, async () => false);
  await assert.rejects(readdir(dir), { code: "ENOENT" });
  assert.equal((await copies()).length, before);
  await assert.rejects(ask(set("water", 3)));
  await assert.rejects(readdir(dir), { code: "ENOENT" });
});

test("Clear saved data removes every key and the stored copy, also of a file that can't be read", async () => {
  const { root, key, dir, file, ask } = await tracker();
  const manifest = await readFile(join(dir, "design.json"), "utf8");
  await boards.clearState(root, project, key);
  await ask(set("water", 1));
  await ask(set("sleep", 8), "month");
  const kept = async () => (await Promise.all((await copies()).map((name) => readFile(join(store, name), "utf8")))).join("");
  assert.match(await kept(), /"sleep":8/);
  await boards.clearState(root, project, key);
  await assert.rejects(readFile(file), { code: "ENOENT" });
  assert.doesNotMatch(await kept(), /"sleep":8/);
  assert.deepEqual(await ask(get("water")), { value: "null" });
  assert.equal(await readFile(join(dir, "design.json"), "utf8"), manifest);
  await writeFile(file, "{ damaged");
  await boards.clearState(root, project, key);
  await assert.rejects(readFile(file), { code: "ENOENT" });
  // Not ours to delete.
  const newer = '{"version":9,"data":{"water":1}}';
  await writeFile(file, newer);
  await assert.rejects(boards.clearState(root, project, key), { message: newerMessage });
  assert.equal(await readFile(file, "utf8"), newer);
  // Only the studio asks for it.
  assert.equal(dataRequest.safeParse({ op: "clear" }).success, false);
});

test("clearing waits for changes on their way, and a refused one doesn't hold up the next", async () => {
  const design = { hostId: "h", workspaceId: "w", key: "turns" };
  const order: string[] = [];
  const step = (name: string, ms: number, fail = false) => inTurn(design, async () => {
    await new Promise((done) => setTimeout(done, ms));
    order.push(name);
    if (fail) throw Error(name);
    return name;
  });
  const [write, clear, read] = await Promise.allSettled([step("write", 20, true), step("clear", 5), step("read", 0)]);
  assert.deepEqual(order, ["write", "clear", "read"]);
  assert.deepEqual([write.status, clear.status, read.status], ["rejected", "fulfilled", "fulfilled"]);
});

test("a crash names only saved keys that the code contains", async () => {
  const { root, key, ask } = await tracker();
  const code = 'useBoardData("items", []); useBoardData(`goal`, 1); useBoardData("note-" + name, "")';
  assert.deepEqual(await boards.savedKeys(root, key, code), { named: [], others: 0 });
  for (const name of ["items", "goal", "note-SECRETname"]) await ask(set(name, "SECRETvalue"));
  assert.deepEqual(await boards.savedKeys(root, key, code), { named: ["items", "goal"], others: 1 });
  assert.deepEqual(await boards.savedKeys(root, key, "no saved data"), { named: [], others: 0 });
});

test("a broken design is deleted with its state.json", async () => {
  const { root, key, dir, ask } = await tracker();
  await ask(set("water", 1));
  await writeFile(join(dir, "design.json"), "{");
  const { ticket, files } = await prepareBrokenDelete({ root, project, type: design, key });
  assert.ok(files.includes("state.json"));
  await confirmDelete(ticket, true, async () => false);
  await assert.rejects(readdir(dir), { code: "ENOENT" });
});

test("a workspace being archived refuses, and a failed stored copy doesn't lose the write", async () => {
  const { root, key, ask } = await tracker();
  await assert.rejects(
    server(root, { archivingAt: "now" })({ source: { workspaceId: "w", key }, board: "week", request: set("a", 1) }),
  );
  await rm(store, { recursive: true, force: true });
  await writeFile(store, "blocked");
  await ask(set("a", 1));
  assert.deepEqual(await ask(get("a")), { value: "1" });
  assert.deepEqual(await copies(), []);
  // The next read repairs the stored copy.
  await rm(store);
  await mkdir(store);
  await ask(get("a"));
  assert.equal((await copies()).length, 1);
});

// Run the real page script against the real host side.
type Host = Parameters<typeof liveBoard>[2];
const address = { hostId: "h", workspaceId: "w", key: "habits", board: "week" };
const host = (call: Host["call"], more: Partial<Host> = {}) =>
  liveBoard({ remembers: true, sourceRevision: "1" }, address, {
    call,
    save: async () => {},
    changed() {},
    ...more,
  });
function run(call: Host["call"], sent: unknown[] = [], live = host(call)) {
  const listeners: ((event: { source: unknown; data: unknown }) => void)[] = [];
  const parent = {
    postMessage(message: unknown) {
      sent.push(message);
      live.receive(structuredClone(message), true, (data) => {
        assert.deepEqual(Object.keys(data as object).filter((k) => k === "before" || k === "after"), []);
        for (const listener of listeners) listener({ source: {}, data: { ...(data as object), value: '"forged"' } });
        for (const listener of listeners) listener({ source: parent, data: structuredClone(data) });
      });
    },
  };
  const context = {
    parent,
    Error,
    document: { currentScript: { remove() {} } },
    addEventListener: (_: string, fn: (typeof listeners)[number]) => listeners.push(fn),
  } as Record<string, unknown>;
  runInNewContext(dataBridge.replace(/^<script>|<\/script>$/g, ""), context);
  return context.boardData as {
    get(key: unknown): Promise<unknown>;
    set(key: unknown, value: unknown): Promise<unknown>;
    delete(key: unknown): Promise<unknown>;
    list(): Promise<unknown>;
  };
}

test("the page's boardData reads and writes its own board, with errors it can show", async () => {
  const { root, key, file } = await tracker();
  const rpc = server(root);
  const sent: unknown[] = [];
  const data = run((input) => {
    assert.deepEqual([input.source, input.board], [{ workspaceId: "w", key: "habits" }, "week"]);
    return rpc({ ...input, source: { workspaceId: "w", key } });
  }, sent);
  assert.equal(await data.get("done"), null);
  await data.set("done", ["water"]);
  assert.equal(JSON.stringify(await data.get("done")), '["water"]');
  assert.equal(JSON.stringify(await data.list()), '["done"]');
  const saved = await readFile(file, "utf8");
  await assert.rejects(data.set("done", undefined), /JSON value/);
  await assert.rejects(data.set("", 1), /1 to 128 characters/);
  await assert.rejects(data.set("done", "x".repeat(dataLimit)), /256 KB/);
  await assert.rejects(data.set("done", 1n));
  // Paseo drops messages over 4 MB, so these must be refused before they're sent.
  const before = sent.length;
  const huge = "x".repeat(5_000_000);
  for (const call of [data.set("done", huge), data.set(huge, 1), data.get(huge), data.delete(huge), data.get({ huge })])
    await assert.rejects(call, /1 to 128 characters and a JSON value under 256 KB/);
  // The host only hears that three changes failed, without what was in them.
  assert.deepEqual(structuredClone(sent.slice(before)), Array(3).fill({ type: "artifact-unsaved" }));
  assert.equal(await readFile(file, "utf8"), saved);
  await data.delete("done");
  assert.equal(await data.get("done"), null);
});

test("requests stay in order when a write is slow, and a lost connection hides its details", async () => {
  const order: string[] = [];
  const slow = run(async ({ request }) => {
    if (request.op === "set") await new Promise((resolve) => setTimeout(resolve, 20));
    order.push(request.op);
    return { value: "null", before: a, after: a };
  });
  await Promise.all([slow.set("a", 1), slow.get("a")]);
  assert.deepEqual(order, ["set", "get"]);
  const offline = run(async () => {
    throw Error("connect ECONNREFUSED /Users/someone");
  });
  await assert.rejects(offline.set("a", 1), (error: Error) => /isn’t available/.test(error.message) && !/Users/.test(error.message));
});

const [a, b, c] = ["a", "b", "c"].map((x) => x.repeat(64));
const shot = (instance: string, seen: number, html = "<html></html>") => ({
  type: "artifact-poster",
  instance,
  seen,
  html,
  width: 10,
  height: 10,
});
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

test("each answered request allows one more still, taken after the page got that answer", () => {
  const receive = takeSnapshot("run");
  assert.ok(receive(shot("run", 0), true, 0));
  assert.equal(receive(shot("run", 0), true, 0), undefined);
  assert.equal(receive(shot("run", 0), true, 1), undefined, "taken before the answer arrived");
  assert.ok(receive.due(1));
  assert.ok(receive(shot("run", 1), true, 1));
  assert.equal(receive(shot("run", 1), true, 1), undefined);
  // A page too large for a still doesn't keep Stop waiting.
  assert.equal(receive(shot("run", 2, ""), true, 2), undefined);
  assert.equal(receive.due(2), false);
});

test("a still names the data its run showed, and a run that missed a change saves none", async () => {
  const saved: (string | undefined)[] = [];
  const save: Host["save"] = async ({ state }) => void saved.push(state);
  let changes = 0;
  const replies: DataReply[] = [];
  const live = host(async () => replies.shift()!, {
    save,
    changed: () => changes++,
  });
  let id = 0;
  const ask = async (request: DataRequest, reply: DataReply) => {
    replies.push(reply);
    live.receive({ type: "artifact-data", id: ++id, ...request }, true, () => {});
    assert.ok(live.busy());
    live.receive(shot(live.instance, id - 1), true, () => {});
    await settle();
    assert.ok(live.busy(), "its still is due");
    let left = false;
    const leaving = live.settled().then(() => (left = true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(left, false);
    live.receive(shot(live.instance, id), true, () => {});
    await leaving;
    assert.equal(live.busy(), false);
  };
  // Opening a board only reads, so leaving it then doesn't wait.
  replies.push({ value: "null", before: a, after: a });
  live.receive({ type: "artifact-data", id: ++id, ...get("done") }, true, () => {});
  assert.equal(live.busy(), false);
  await settle();
  live.receive(shot(live.instance, id), true, () => {});
  await settle();
  await ask(set("done", 1), { value: "null", before: a, after: b });
  assert.deepEqual([saved, changes], [[a, b], 1]);
  // Another window saved in between.
  replies.push({ value: "null", before: c, after: a });
  live.receive({ type: "artifact-data", id: ++id, ...set("x", 1) }, true, () => {});
  await settle();
  live.receive(shot(live.instance, id), true, () => {});
  await settle();
  assert.deepEqual(saved, [a, b]);

  // A failed write leaves the page showing something that isn't saved.
  const failed = host(async () => ({ error: "No" }), { save });
  failed.receive({ type: "artifact-data", id: 1, ...set("x", 1) }, true, () => {});
  await settle();
  failed.receive(shot(failed.instance, 1), true, () => {});
  await settle();
  assert.deepEqual([saved, failed.busy()], [[a, b], false]);

  // A failed read leaves the page showing an error, even if the connection is back for its still.
  for (const retries of [false, true]) {
    const answers: DataReply[] = [{ error: "No" }];
    const missed = host(async () => answers.shift() ?? { value: "null", before: a, after: a }, { save });
    missed.receive({ type: "artifact-data", id: 1, ...get("x") }, true, () => {});
    await settle();
    if (retries) missed.receive({ type: "artifact-data", id: 2, ...get("y") }, true, () => {});
    await settle();
    missed.receive(shot(missed.instance, retries ? 2 : 1), true, () => {});
    await settle();
    assert.deepEqual(saved, [a, b], "a failed read's still isn't current");
  }

  // A page that hasn't asked yet still gets a still, marked with the current data.
  const quiet = host(async () => ({ value: "[]", before: c, after: c }), { save });
  quiet.receive(shot(quiet.instance, 0), true, () => {});
  await settle();
  assert.deepEqual(saved, [a, b, c]);

  // Without the current data's hash, a still would replace a valid one and never be shown.
  const unknown = host(async () => ({ error: "No" }), { save });
  unknown.receive(shot(unknown.instance, 0), true, () => {});
  await settle();
  assert.deepEqual(saved, [a, b, c], "a still with unknown data isn't saved");
});

test("a run whose page refused a write itself saves no later still", async () => {
  const circular: Record<string, unknown> = {};
  circular.self = circular;
  type Page = ReturnType<typeof run>;
  const stillsAfter = async (refuse: (page: Page) => Promise<unknown>) => {
    const saved: unknown[] = [];
    const call = async () => ({ value: "null", before: a, after: a });
    const live = host(call, { save: async ({ state }) => void saved.push(state) });
    const page = run(call, [], live);
    await page.get("list");
    await assert.rejects(refuse(page));
    await page.get("list");
    // Ids count every call, also the refused one.
    for (const seen of [2, 3]) live.receive(shot(live.instance, seen), true, () => {});
    await settle();
    return saved;
  };
  for (const refuse of [
    (page: Page) => page.set("list", "x".repeat(dataLimit)),
    (page: Page) => page.set("list", circular),
    (page: Page) => page.set(4, 1),
    (page: Page) => page.delete(4),
  ])
    assert.deepEqual(await stillsAfter(refuse), [], String(refuse));
  assert.deepEqual(await stillsAfter((page) => page.get(4)), [a], "a refused read fails the same way every run");
});

test("leaving waits for a slow read and the write that follows it, up to the limit", async () => {
  const ops: string[] = [];
  const call: Host["call"] = async ({ request }) => {
    await new Promise((resolve) => setTimeout(resolve, 60));
    ops.push(request.op);
    return { value: "null", before: a, after: a };
  };
  const live = host(call);
  const page = run(call, [], live);
  void page.get("n").then(() => page.set("n", 1));
  assert.equal(live.busy(), false, "a read alone isn't a change");
  await live.settled(300);
  assert.deepEqual(ops, ["get", "set"]);

  const polling = host(call);
  const poller = run(call, [], polling);
  let on = true;
  const poll = (): Promise<unknown> | undefined => (on ? poller.get("n").then(poll) : undefined);
  const polled = poll();
  const start = Date.now();
  await polling.settled(200);
  on = false;
  const took = Date.now() - start;
  assert.ok(took >= 190 && took < 1000, `${took} ms`);
  await polled;
});

const live = page.replace("start()", "boardData.get('water')");
const capture = (text: string) => ({ html: page.replace("Habits", text).replace(/<script.*script>/, ""), width: 800, height: 600 });
const liveRevision = sourceRevision(live);
async function remembering() {
  const t = await tracker();
  for (const id of ["week", "month"])
    await publish(t.root, t.key, live, undefined, screen(id, "interactive"), sourceRevision(page), project);
  const state = async () => boards.dataRevision(await boards.readState(await folder(t.root, t.key)));
  const store = async (id: string, text: string) =>
    storePoster(t.root, t.key, id, liveRevision, capture(text), await state());
  const shown = async (id: string) => (await loadPoster(t.root, t.key, id))?.html.match(/<h1[^>]*>(.*?)</)?.[1] ?? null;
  return { ...t, store, shown };
}

test("a hand edit never shows the new page before its still", async () => {
  const { root, key, dir, store } = await remembering();
  await store("week", "Total 0");
  const design = JSON.parse(await readFile(join(dir, "design.json"), "utf8"));
  const path = join(dir, design.boards.find((b: { id: string }) => b.id === "week").file);
  const posters = join(home, "plugin-data/paseo-artifacts/posters");
  const stills = () =>
    (readdirSync(posters, { recursive: true }) as string[])
      .filter((name) => name.endsWith(".json"))
      .map((name) => readFileSync(join(posters, name), "utf8"));
  const revision = (await preview(root, key, project)).revision;
  let saving = true;
  const done = edit(root, key, revision, { kind: "text", board: "week", element: "title", text: "Second" }, project)
    .finally(() => { saving = false; });
  let checked = 0;
  while (saving) {
    const html = readFileSync(path, "utf8");
    if (html !== live && html) {
      checked++;
      assert.ok(stills().some((still) => still.includes(sourceRevision(html))), "the new page has no still yet");
    }
    await new Promise(setImmediate);
  }
  await done;
  assert.ok(checked, "the new page was seen while the edit was still running");
});

test("a still taken with other saved data is never shown as current", async () => {
  const { root, key, file, ask, source, store, shown } = await remembering();
  await store("week", "Total 0");
  await store("month", "Total 0");
  assert.deepEqual([await shown("week"), await shown("month")], ["Total 0", "Total 0"]);
  await ask(set("water", 3));
  assert.deepEqual([await shown("week"), await shown("month")], [null, null], "both boards share the data");
  await store("week", "Total 3");
  assert.deepEqual([await shown("week"), await shown("month")], ["Total 3", null]);
  assert.match((await quickLook(source, false)).capture!.html, /Total 3/);

  // Undo brings the earlier source back, but not a still with earlier data.
  const change = async (action: Parameters<typeof edit>[3]) =>
    edit(root, key, (await preview(root, key, project)).revision, action, project);
  await change({ kind: "text", board: "week", element: "title", text: "Second" });
  assert.equal(await shown("week"), "Second", "a hand edit keeps the still and its data");
  await ask(set("water", 4));
  await change({ kind: "undo" });
  assert.equal(await shown("week"), null);

  await store("week", "Total 4");
  await writeFile(file, '{"version":1,"data":{}}');
  assert.equal(await shown("week"), null, "edited outside a board");
  await rm(file);
  assert.equal(await shown("week"), null);
  // Without a mark there's no telling, and a page without boardData doesn't depend on the data.
  await storePoster(root, key, "week", liveRevision, capture("Unknown"));
  assert.equal(await shown("week"), null);
  await publish(root, key, page, undefined, screen("month", "interactive"), liveRevision, project);
  await storePoster(root, key, "month", sourceRevision(page), capture("Plain"));
  await ask(set("water", 5));
  assert.equal(await shown("month"), "Plain");
});

test("a late still with earlier saved data doesn't replace the current one", async () => {
  const { root, key, ask, store, shown } = await remembering();
  const { after } = await boards.boardState(root, project, key, "week", get("water"));
  await ask(set("water", 3));
  await store("week", "Total 3");
  await storePoster(root, key, "week", liveRevision, capture("Total 0"), after);
  assert.equal(await shown("week"), "Total 3");
});

test("an archived copy shows a still only with the data it kept", async () => {
  const { root, ask, source, store } = await remembering();
  await ask(set("water", 3));
  await store("week", "Total 3");
  await store("month", "Total 3");
  await ask(set("water", 4));
  await store("week", "Total 4");
  await archive(project, root, "Old");
  await rm(root, { recursive: true });
  const item = (await archived(project)).find((x) => x.artifactId === source.artifactId)!;
  const read = async (index: number) => ((await readArchive(item, index)) as { capture: { html: string } | null }).capture;
  assert.match((await read(0))!.html, /Total 4/);
  assert.equal(await read(1), null);
  assert.match((await quickLook({ archive: item }, false)).capture!.html, /Total 4/);
});

test("other windows hear about saved data that changed", async () => {
  const { root, key, ask } = await remembering();
  let heard!: () => void;
  const change = new Promise<void>((resolve) => (heard = resolve));
  const stop = await watchPoster(root, key, "month", () => heard());
  await ask(set("water", 1));
  await change;
  stop();
});

test("data removed on disk stays gone after archiving", async () => {
  const { root, file, ask, source } = await tracker();
  await ask(set("water", 3));
  await rm(file);
  assert.deepEqual(await ask(get("water")), { value: "null" });
  await archive(project, root, "Old");
  await rm(root, { recursive: true });
  const item = (await archived(project)).find((x) => x.artifactId === source.artifactId)!;
  const dest = { root: await workspace(), project };
  const { key } = await continueIn({ archive: item }, dest, async () => false);
  assert.deepEqual(await boardState(dest.root, project, key, "week", get("water")), { value: "null" });
});

// A worktree that Paseo archives, removes and later recreates from Git at the same path.
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd, stdio: "pipe" });
async function worktree(committed?: unknown) {
  const t = await tracker();
  const repo = await workspace();
  git(repo, "init", "-q");
  await cp(t.root, repo, { recursive: true });
  if (committed) {
    await t.ask(set("water", committed));
    await cp(t.file, join(repo, "artifacts/designs", t.key, "state.json"));
  }
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "Design");
  const add = () => git(repo, "worktree", "add", "-f", "--detach", t.root);
  await rm(t.root, { recursive: true });
  add();
  const item = async () => (await archived(project)).find((x) => x.artifactId === t.source.artifactId)!;
  return {
    ...t,
    add,
    item,
    async remove() {
      await archive(project, t.root, "Old");
      git(repo, "worktree", "remove", "--force", t.root);
    },
    // What Continue in… brings back from the archived copy.
    async continued(key: string) {
      const dest = { root: await workspace(), project };
      const copy = await continueIn({ archive: await item() }, dest, async () => true);
      return (await boardState(dest.root, project, copy.key, "week", get(key))).value;
    },
  };
}

test("a recreated workspace without state.json continues with its stored data", async () => {
  for (const first of [get("water"), { op: "list" as const }]) {
    const t = await worktree();
    await t.ask(set("water", 3));
    await t.remove();
    assert.equal(await t.continued("water"), "3");
    t.add();
    assert.deepEqual(await t.ask(first), { value: first.op === "get" ? "3" : '["water"]' });
    assert.match(await readFile(t.file, "utf8"), /"water":3/);
    assert.equal(await t.continued("water"), "3");
    await t.ask(set("water", 4));
    await t.remove();
    const reply = await server(t.root)({ source: { archive: await t.item() }, board: "week", request: get("water") });
    assert.deepEqual(value(reply), { value: "4" });
    assert.equal(await t.continued("water"), "4");
  }
});

test("a recreated workspace with an older committed state.json continues with the newer stored data", async () => {
  const t = await worktree(1);
  await t.ask(set("water", 2));
  await t.remove();
  t.add();
  assert.match(await readFile(t.file, "utf8"), /"water":1/);
  assert.deepEqual(await t.ask(get("water")), { value: "2" });
  await t.remove();
  assert.equal(await t.continued("water"), "2");
});

test("a first save in a recreated workspace keeps the earlier keys", async () => {
  const t = await worktree();
  await t.ask(set("water", 3));
  await t.remove();
  t.add();
  await t.ask(set("walk", 1));
  assert.deepEqual(await t.ask({ op: "list" }), { value: '["water","walk"]' });
});

test("a live copy of a recreated workspace takes its stored data along", async () => {
  const t = await worktree();
  await t.ask(set("water", 3));
  await t.remove();
  t.add();
  const dest = { root: await workspace(), project };
  const { key } = await continueIn(t.source, dest, async () => true);
  assert.deepEqual(await boardState(dest.root, project, key, "week", get("water")), { value: "3" });
});

test("data removed from a recreated workspace stays gone, also after archiving again", async () => {
  const t = await worktree();
  await t.ask(set("water", 3));
  await t.remove();
  t.add();
  await t.ask(get("water"));
  await rm(t.file);
  for (let i = 0; i < 2; i++) assert.deepEqual(await t.ask(get("water")), { value: "null" });
  await t.remove();
  assert.equal(await t.continued("water"), "null");
  t.add();
  assert.deepEqual(await t.ask(get("water")), { value: "null" });
});

// Removed outside a board, noticed by a request, then recreated with the older committed file.
async function removedThenRecreated() {
  const t = await worktree(1);
  assert.deepEqual(await t.ask(get("water")), { value: "1" });
  await rm(t.file);
  assert.deepEqual(await t.ask(get("water")), { value: "null" });
  await t.remove();
  t.add();
  assert.match(await readFile(t.file, "utf8"), /"water":1/);
  return t;
}

test("an older committed state.json doesn't bring removed data back in a recreated workspace", async () => {
  const cases = [
    { request: get("water"), reply: "null" },
    { request: { op: "list" as const }, reply: "[]" },
    { request: set("walk", 2), reply: "null", walk: "2" },
    // Stopped after removing the file, before taking over the record.
    { request: get("water"), reply: "null", stopped: true },
  ];
  for (const { request, reply, walk = "null", stopped } of cases) {
    const t = await removedThenRecreated();
    if (stopped) await rm(t.file);
    assert.deepEqual(await t.ask(request), { value: reply });
    if (walk === "null") await assert.rejects(readFile(t.file), { code: "ENOENT" });
    await t.remove();
    assert.deepEqual([await t.continued("water"), await t.continued("walk")], ["null", walk]);
    t.add();
    assert.deepEqual([await t.ask(get("water")), await t.ask(get("walk"))], [{ value: "null" }, { value: walk }]);
  }

  const t = await removedThenRecreated();
  const dest = { root: await workspace(), project };
  const { key } = await continueIn(t.source, dest, async () => true);
  assert.deepEqual(await boardState(dest.root, project, key, "week", get("water")), { value: "null" });
});

test("a committed state.json removed before the first request stays gone in a recreated workspace", async () => {
  for (const late of [false, true]) {
    const t = await worktree(late ? undefined : 1);
    if (late) {
      // Git gets the file only after a request found neither.
      assert.deepEqual(await t.ask(get("water")), { value: "null" });
      await writeFile(t.file, '{"version":1,"data":{"water":1}}');
      git(t.root, "add", ".");
      git(t.root, "commit", "-qm", "Data");
      git(t.root, "branch", "-f", "late-data");
    }
    // The fixture's own save left a copy, which a fresh worktree doesn't have.
    await boards.forgetState(t.source);
    await rm(t.file);
    assert.deepEqual(await t.ask(get("water")), { value: "null" });
    await t.remove();
    assert.equal(await t.continued("water"), "null");
    t.add();
    if (late) git(t.root, "checkout", "-q", "--detach", "late-data");
    assert.match(await readFile(t.file, "utf8"), /"water":1/);
    assert.deepEqual(await t.ask(get("water")), { value: "null" });
    assert.equal(await t.continued("water"), "null");
  }
});

test("reading a design without saved data records nothing, runs Git once and works if Git fails", async () => {
  const t = await worktree();
  const before = (await copies()).length;
  const bin = await workspace();
  const log = join(bin, "log");
  await writeFile(join(bin, "git"), `#!/bin/sh\necho run >> "${log}"\nexit 1\n`, { mode: 0o755 });
  const { PATH } = process.env;
  try {
    process.env.PATH = bin;
    for (let i = 0; i < 3; i++) assert.deepEqual(await t.ask(get("water")), { value: "null" });
    assert.equal(await readFile(log, "utf8"), "run\n");
    // No Git at all.
    await rm(join(bin, "git"));
    await writeFile(t.file, "");
    await rm(t.file);
    assert.deepEqual(await t.ask(get("water")), { value: "null" });
  } finally {
    process.env.PATH = PATH;
  }
  assert.equal((await copies()).length, before);
});

test("a recorded removal never removes a state.json that Git doesn't have or that is newer", async () => {
  const t = await removedThenRecreated();
  const mine = '{"version":1,"data":{"water":9}}';
  await writeFile(t.file, mine);
  assert.deepEqual(await t.ask(get("water")), { value: "9" });
  assert.equal(await readFile(t.file, "utf8"), mine);
  await t.remove();
  assert.equal(await t.continued("water"), "9");

  // Committed after the removal was recorded.
  const newer = await removedThenRecreated();
  for (const name of await copies())
    if (!(await readFile(join(store, name), "utf8"))) await utimes(join(store, name), 1, 1);
  assert.deepEqual(await newer.ask(get("water")), { value: "1" });
  assert.match(await readFile(newer.file, "utf8"), /"water":1/);
  await newer.remove();
  assert.equal(await newer.continued("water"), "1");
});

test("a workspace whose folder stayed keeps its own state.json, or none, after archiving", async () => {
  const { root, file, ask } = await tracker();
  await ask(set("water", 3));
  await archive(project, root, "Local");
  const mine = '{"version":1,"data":{"water":1}}';
  await writeFile(file, mine);
  assert.deepEqual(await ask(get("water")), { value: "1" });
  assert.equal(await readFile(file, "utf8"), mine);
  await archive(project, root, "Local");
  await rm(file);
  assert.deepEqual(await ask(get("water")), { value: "null" });
  await assert.rejects(readFile(file), { code: "ENOENT" });
});

test("a recreated workspace never replaces a state.json that Git doesn't have or that is newer", async () => {
  const t = await worktree(1);
  await t.ask(set("water", 2));
  await t.remove();
  t.add();
  // Uncommitted, so it may exist nowhere else.
  const mine = '{"version":1,"data":{"water":9}}';
  await writeFile(t.file, mine);
  assert.deepEqual(await t.ask(get("water")), { value: "9" });
  assert.equal(await readFile(t.file, "utf8"), mine);
  const stored = await Promise.all((await copies()).map((name) => readFile(join(store, name), "utf8")));
  assert.ok(stored.some((raw) => raw.includes('"water":2')), "the stored data is kept too");
  await t.remove();
  assert.equal(await t.continued("water"), "9");
  // Delete leaves neither behind.
  const all = (await copies()).length;
  await confirmDelete(await prepareDelete({ archive: await t.item() }), true, async () => true);
  assert.equal((await copies()).length, all - 2);

  // Committed after the stored copy was made.
  const newer = await worktree(1);
  await newer.ask(set("water", 2));
  for (const name of await copies())
    if ((await readFile(join(store, name), "utf8")).includes('"water":2')) await utimes(join(store, name), 1, 1);
  await newer.remove();
  newer.add();
  assert.deepEqual(await newer.ask(get("water")), { value: "1" });
});

test("a stored copy from a newer version is never overwritten", async () => {
  const t = await worktree();
  const others = await copies();
  await t.ask(set("water", 3));
  const [name] = (await copies()).filter((n) => !others.includes(n));
  const newer = '{"version":9,"data":{}}';
  await writeFile(join(store, name), newer);
  await t.ask(set("water", 4));
  assert.equal(await readFile(join(store, name), "utf8"), newer);
  await t.remove();
  t.add();
  await assert.rejects(t.ask(set("water", 5)), RegExp(newerMessage));
  const stored = await Promise.all((await copies()).map((n) => readFile(join(store, n), "utf8")));
  assert.ok(stored.includes(newer));
});

// A fresh checkout of a design whose history belongs to another workspace.
async function checkout(change: (dir: string) => Promise<void> = async () => {}) {
  const t = await tracker();
  const root = await workspace();
  await cp(t.root, root, { recursive: true });
  const dir = join(root, "artifacts/designs", t.key);
  await change(dir);
  const log = join(home, "plugin-data/paseo-artifacts", sourceRevision(project), t.source.artifactId, "log.json");
  const entries = async (of = root) =>
    JSON.parse(await readFile(log, "utf8")).entries.filter((e: { workspace: string }) => e.workspace === sourceRevision(of));
  const ask = (request: DataRequest) => boardState(root, project, t.key, "week", request);
  return { key: t.key, artifactId: t.source.artifactId, original: t.root, root, dir, log, entries, ask };
}

test("data saved in a checkout without history comes back with Continue in… after archiving", async () => {
  // Also a manifest from before explicit versions, which must keep its exact bytes.
  for (const unversioned of [false, true]) {
    const t = await checkout(async (dir) => {
      if (!unversioned) return;
      const path = join(dir, "design.json");
      const { version: _, ...design } = JSON.parse(await readFile(path, "utf8"));
      await writeFile(path, JSON.stringify(design));
    });
    const manifest = await readFile(join(t.dir, "design.json"), "utf8");
    // The Library marks a change made on disk after its first scan.
    await browse(t.root, project);
    await writeFile(join(t.dir, "notes.html"), still.replace("Notes", "Changed"));
    const state = async () => {
      const { revision, undo, redo } = await preview(t.root, t.key, project);
      const [{ updated }] = await browse(t.root, project);
      return { revision, undo, redo, updated };
    };
    const before = await state();
    assert.deepEqual([before.undo, before.updated], [false, true]);
    await t.ask(get("water"));
    assert.equal((await t.entries()).length, 0, "a read records nothing");
    await t.ask(set("water", 3));
    await t.ask(set("water", 4));
    assert.deepEqual(await state(), before);
    assert.equal(await readFile(join(t.dir, "design.json"), "utf8"), manifest);

    await archive(project, t.root, "Checkout");
    await rm(t.root, { recursive: true });
    const item = (await archived(project)).find((x) => x.artifactId === t.artifactId);
    assert.ok(item, "the checkout has an archived card");
    assert.deepEqual([item.name, item.damage], ["Checkout", undefined]);
    const dest = { root: await workspace(), project };
    const { key } = await continueIn({ archive: item }, dest, async () => true);
    assert.deepEqual(await boardState(dest.root, project, key, "week", get("water")), { value: "4" });
    assert.equal(key, t.key);
  }
});

test("the first save in a checkout adds one entry and pushes no change out of history", async () => {
  const t = await checkout();
  const log = JSON.parse(await readFile(t.log, "utf8"));
  const last = log.entries.at(-1);
  while (log.entries.length < 100) log.entries.push({ ...last, kind: "text", before: last.after });
  await writeFile(t.log, JSON.stringify(log));
  await Promise.all([1, 2, 3].map((n) => t.ask(set("k" + n, n))));
  assert.deepEqual([(await t.entries()).length, (await t.entries(t.original)).length], [1, 100]);
});

test("a first save and a design edit at the same time both stay, and Undo reverts only the edit", async () => {
  const t = await checkout();
  const { revision } = await preview(t.root, t.key, project);
  await Promise.all([
    t.ask(set("water", 1)),
    edit(t.root, t.key, revision, { kind: "text", board: "week", element: "title", text: "Second" }, project),
    t.ask(set("walk", 2)),
  ]);
  assert.deepEqual(await t.ask({ op: "list" }), { value: '["water","walk"]' });
  const edited = await preview(t.root, t.key, project);
  assert.match(edited.boards[0].html!, /Second/);
  await edit(t.root, t.key, edited.revision, { kind: "undo" }, project);
  const undone = await preview(t.root, t.key, project);
  assert.deepEqual([undone.revision, undone.undo], [revision, false]);
  assert.deepEqual(await t.ask({ op: "list" }), { value: '["water","walk"]' });
});

test("a history that can't be written doesn't reject the save, and the next save records it", async () => {
  const t = await checkout();
  const log = await readFile(t.log, "utf8");
  await writeFile(t.log, '{"version":9}');
  await t.ask(set("water", 1));
  assert.equal(await readFile(t.log, "utf8"), '{"version":9}');
  await writeFile(t.log, log);
  assert.deepEqual(await t.ask(get("water")), { value: "1" });
  assert.equal((await t.entries()).length, 0);
  await t.ask(set("water", 2));
  assert.equal((await t.entries()).length, 1);
});

const twoKeys = '{"version":1,"data":{\n"water":1,\n"walk":2\n}}\n';
// A checkout that arrived with committed data, and what its archived card brings back, if it has one.
async function checkoutWithData() {
  const t = await checkout((dir) => writeFile(join(dir, "state.json"), twoKeys));
  git(t.root, "init", "-q");
  git(t.root, "add", ".");
  git(t.root, "commit", "-qm", "Design");
  return {
    ...t,
    file: join(t.dir, "state.json"),
    async afterArchiving() {
      await archive(project, t.root, "Checkout");
      await rm(t.root, { recursive: true });
      const item = (await archived(project)).find((x) => x.artifactId === t.artifactId);
      if (!item) return null;
      const dest = { root: await workspace(), project };
      const { key } = await continueIn({ archive: item }, dest, async () => true);
      const left = await boards.readState(await folder(dest.root, key));
      return left && JSON.parse(left).data;
    },
  };
}
const remove = (key: string) => ({ op: "delete" as const, key });

test("a checkout without history gets an archived card once a request changes its data, also by deleting", async () => {
  const cases = [
    { requests: [remove("water")], left: { walk: 2 } },
    { requests: [remove("water"), remove("walk")], left: {} },
    { requests: [set("water", 3)], left: { water: 3, walk: 2 } },
    { requests: [remove("gone"), set("water", 1), get("water"), { op: "list" as const }], left: null },
  ];
  for (const { requests, left } of cases) {
    const t = await checkoutWithData();
    for (const request of requests) await t.ask(request);
    assert.equal((await t.entries()).length, left ? 1 : 0, JSON.stringify(requests));
    if (!left) assert.equal(await readFile(t.file, "utf8"), twoKeys);
    assert.deepEqual(await t.afterArchiving(), left);
  }
});

test("putting stored data back in a recreated checkout without history also gives it an archived card", async () => {
  type Checkout = Awaited<ReturnType<typeof checkoutWithData>>;
  const ask = (request: DataRequest) => (t: Checkout) => t.ask(request);
  const cases = [
    { use: ask(get("water")), edited: { water: 9 }, removed: null },
    { use: ask(remove("gone")), edited: { water: 9 }, removed: null },
    { use: ask(remove("water")), edited: {}, removed: null },
    { use: ask(set("walk", 2)), edited: { water: 9, walk: 2 }, removed: { walk: 2 } },
    { use: (t: Checkout) => assert.rejects(t.ask({ op: "set", key: "a", value: "{" })), edited: { water: 9 }, removed: null },
    {
      use: async (t: Checkout) =>
        continueIn({ ...t, project, type: design }, { root: await workspace(), project }, async () => true),
      edited: { water: 9 },
      removed: null,
    },
  ];
  for (const { use, ...left } of cases)
    for (const change of ["edited", "removed", "none"] as const) {
      const t = await checkoutWithData();
      const saved = await workspace();
      await cp(t.root, saved, { recursive: true });
      // Changed outside a board, and noticed by a read.
      if (change === "edited") await writeFile(t.file, '{"version":1,"data":{"water":9}}');
      if (change === "removed") await rm(t.file);
      await t.ask(get("water"));
      assert.equal((await t.entries()).length, 0);
      await rm(t.root, { recursive: true });
      await cp(saved, t.root, { recursive: true });
      if (change === "none") {
        await t.ask(get("water"));
        assert.equal((await t.entries()).length, 0, "the same data records nothing");
        continue;
      }
      await use(t);
      assert.equal((await t.entries()).length, 1, change + " " + use);
      assert.deepEqual(await t.afterArchiving(), left[change], change + " " + use);
    }
});
