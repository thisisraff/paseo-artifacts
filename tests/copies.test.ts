import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { copies, share, watch } from "../client/copies";
import { formatSchema } from "../shared/library";
import { readCards } from "../shared/one-library";

// One computer's client, answering for its own workspaces only.
function computer(serverId: string, items: Record<string, object[] | Error>, more: { offline?: boolean } = {}) {
  const calls: string[] = [];
  const scanning = { now: 0, most: 0 };
  const client = {
    paseo: {
      hosts: {
        list: async () => {
          calls.push("hosts");
          if (more.offline) throw Error("Connection lost");
          return { self: { serverId }, hosts: [] };
        },
      },
      workspaces: {
        list: async () => ({
          entries: Object.keys(items).map((id) => ({ id, name: id, projectId: "p", projectDisplayName: "Travel" })),
          pageInfo: { hasMore: false },
        }),
      },
    },
    rpc: async (contract: { name: string }, input: { workspaceId: string }) => {
      calls.push(contract.name);
      scanning.most = Math.max(scanning.most, ++scanning.now);
      await new Promise((resolve) => setImmediate(resolve));
      scanning.now--;
      const found = items[input.workspaceId];
      if (found instanceof Error) throw found;
      return found;
    },
  } as unknown as PluginClientContext;
  return { client, calls, scanning, more };
}
const plan = { key: "plan", type: formatSchema.enum.design, title: "Plan", edited: 1, artifactId: "x" };
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

test("copies of several computers find each other, and leave when their plugin stops", async () => {
  const opened: unknown[] = [];
  let changes = 0;
  const unwatch = watch(() => changes++);
  const a = computer("srv_a", { w1: [plan] });
  const b = computer("srv_b", { w1: [plan], w2: [] });
  const leaveA = share(a.client, () => opened.push("a"));
  const leaveB = share(b.client, (workspace, target) => opened.push([workspace, target]));
  await tick();
  assert.deepEqual([...copies().keys()], ["srv_a", "srv_b"]);
  // The same workspace ID and key exist on both. B's copy opens B's.
  copies().get("srv_b")!.open("w1", formatSchema.enum.design, "plan");
  assert.deepEqual(opened, [["w1", { design: "plan", chat: undefined }]]);
  const { cards } = readCards(await copies().get("srv_b")!.cards());
  assert.deepEqual(cards.map((c) => [c.id, c.label, c.title]), [["w1", "Travel / w1", "Plan"]]);
  leaveB();
  assert.deepEqual([...copies().keys()], ["srv_a"]);
  leaveA();
  assert.equal(copies().size, 0);
  assert.equal(changes, 4);
  unwatch();
});

test("an unreadable workspace is named without hiding the rest; a computer that reads none fails", async (t: TestContext) => {
  const some = computer("srv_b", { good: [plan], bad: Error("Workspace unavailable.") });
  t.after(share(some.client, () => {}));
  const none = computer("srv_c", { bad: Error("Workspace unavailable.") });
  t.after(share(none.client, () => {}));
  const many = computer("srv_d", Object.fromEntries(Array.from({ length: 11 }, (_, i) => ["w" + i, []])));
  t.after(share(many.client, () => {}));
  await tick();
  const read = readCards(await copies().get("srv_b")!.cards());
  assert.deepEqual([read.cards.length, read.missing], [1, [{ id: "bad", label: "Travel / bad" }]]);
  await assert.rejects(copies().get("srv_c")!.cards());
  await copies().get("srv_d")!.cards();
  assert.equal(many.scanning.most, 4, "workspaces are read four at a time, as in the Library");
});

test("a copy that can't name its computer yet keeps trying, and stops when the plugin does", async (t: TestContext) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
  const b = computer("srv_b", {}, { offline: true });
  const leave = share(b.client, () => {});
  await flush();
  assert.equal(copies().size, 0);
  b.more.offline = false;
  t.mock.timers.tick(3000);
  await flush();
  assert.deepEqual([...copies().keys()], ["srv_b"]);
  leave();
  const gone = computer("srv_c", {}, { offline: true });
  share(gone.client, () => {})();
  await flush();
  t.mock.timers.tick(9000);
  await flush();
  assert.equal(gone.calls.length, 1);
  assert.equal(copies().size, 0);
});

test("a window without a usable list leaves each copy on its own, without breaking the plugin", async () => {
  const name = Symbol.for("paseo-artifacts.library");
  const shared = globalThis as { [name]?: unknown };
  const before = shared[name];
  shared[name] = "taken by something else";
  try {
    const leave = share(computer("srv_a", {}).client, () => {});
    await tick();
    assert.deepEqual([...copies().keys()], ["srv_a"]);
    leave();
    assert.equal(shared[name], "taken by something else");
  } finally {
    shared[name] = before;
  }
  // An entry from a future version is skipped, and another copy's failing listener stays its own problem.
  const room = shared[name] as { entries: Set<unknown>; listeners: Set<() => void> };
  const future = { v2: { serverId: "srv_z" } };
  const broken = () => { throw Error("not ours"); };
  room.entries.add(future);
  room.listeners.add(broken);
  const leave = share(computer("srv_a", {}).client, () => {});
  await tick();
  assert.deepEqual([...copies().keys()], ["srv_a"]);
  leave();
  room.entries.delete(future);
  room.listeners.delete(broken);
});
