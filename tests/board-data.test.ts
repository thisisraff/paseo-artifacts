import { home } from "./home";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { dataBridge, relayData } from "../client/board-data";
import { takeSnapshot } from "../client/frame";
import { registerBoardData, boardState } from "../server/board-data";
import { confirmDelete, prepareBrokenDelete, prepareDelete } from "../server/delete";
import { gallery } from "../server/gallery";
import { continueIn } from "../server/library";
import { archive, archived } from "../server/revisions";
import { initialize, preview, publish } from "../server/store";
import { boardData, dataLimit, keyLimit, type DataReply, type DataRequest } from "../shared/board-data";
import { formatSchema } from "../shared/library";
import { newerMessage } from "../shared/storage";

const project = "habits";
const page = '<html><body><h1 data-art-id="title">Habits</h1><script>start()</script></body></html>';
const still = '<html><body><h1 data-art-id="title">Notes</h1></body></html>';
const screen = (id: string, mode?: "interactive") => ({ id, title: id, width: 800, height: 600, mode });
const design = formatSchema.enum.design;
const store = join(home, "plugin-data/paseo-artifacts/state");
const copies = async () => (await readdir(store, { recursive: true }).catch(() => [])).filter((n) => n.endsWith(".json"));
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
  registerBoardData({
    handle: (_: unknown, fn: typeof handler) => void (handler = fn),
  } as unknown as PluginServerContext);
  const ref = { refresh: async () => true, directory: root, projectId: project, current: () => state };
  return async (input: unknown): Promise<DataReply> =>
    boardData.output.parse(
      await handler(boardData.input.parse(input), { paseo: { workspaces: { ref: () => ref } } }),
    );
}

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
  assert.deepEqual(await send(set("a", 1)), { value: "null" });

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
  assert.deepEqual(await call({ source: { archive: item }, board: "week", request: get("water") }), { value: "4" });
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

// Run the real page script against the real relay.
function run(call: Parameters<typeof relayData>[2]) {
  const listeners: ((event: { source: unknown; data: unknown }) => void)[] = [];
  const address = { hostId: "h", workspaceId: "w", key: "habits", board: "week" };
  const parent = {
    postMessage(message: unknown) {
      void relayData(structuredClone(message), address, call)?.then((data) => {
        for (const listener of listeners) listener({ source: {}, data: { ...data, value: '"forged"' } });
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
  const data = run((input) => {
    assert.deepEqual([input.source, input.board], [{ workspaceId: "w", key: "habits" }, "week"]);
    return rpc({ ...input, source: { workspaceId: "w", key } });
  });
  assert.equal(await data.get("done"), null);
  await data.set("done", ["water"]);
  assert.equal(JSON.stringify(await data.get("done")), '["water"]');
  assert.equal(JSON.stringify(await data.list()), '["done"]');
  const saved = await readFile(file, "utf8");
  await assert.rejects(data.set("done", undefined), /JSON value/);
  await assert.rejects(data.set("", 1), /1 to 128 characters/);
  await assert.rejects(data.set("done", "x".repeat(dataLimit)), /256 KB/);
  await assert.rejects(data.set("done", 1n));
  assert.equal(await readFile(file, "utf8"), saved);
  await data.delete("done");
  assert.equal(await data.get("done"), null);
});

test("requests stay in order when a write is slow, and a lost connection hides its details", async () => {
  const order: string[] = [];
  const slow = run(async ({ request }) => {
    if (request.op === "set") await new Promise((resolve) => setTimeout(resolve, 20));
    order.push(request.op);
    return { value: "null" };
  });
  await Promise.all([slow.set("a", 1), slow.get("a")]);
  assert.deepEqual(order, ["set", "get"]);
  const offline = run(async () => {
    throw Error("connect ECONNREFUSED /Users/someone");
  });
  await assert.rejects(offline.set("a", 1), (error: Error) => /isn’t available/.test(error.message) && !/Users/.test(error.message));
  assert.equal(relayData({ type: "artifact-poster" }, { hostId: "h", workspaceId: "w", key: "k", board: "b" }, async () => ({ value: "1" })), undefined);
});

test("each answered request allows one more still, never more", () => {
  const receive = takeSnapshot("run");
  const shot = { type: "artifact-poster", instance: "run", html: "<html></html>", width: 10, height: 10 };
  assert.ok(receive(shot, true));
  assert.equal(receive(shot, true), undefined);
  receive.again();
  assert.ok(receive(shot, true));
  assert.equal(receive(shot, true), undefined);
});
