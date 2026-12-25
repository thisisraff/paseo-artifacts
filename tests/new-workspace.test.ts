import "./home";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { PluginRpcContract } from "@getpaseo/plugin";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import contribute from "../index.server";
import { formatSchema } from "../shared/library";
import { documentRoot, inspectDocument } from "../server/documents";
import { gallery } from "../server/gallery";
import { initialize, publish } from "../server/store";

const model = { provider: "claude", id: "full" };

// Keeps the daemon's promises: a key names one workspace or chat for good, and an archived
// workspace is no longer found.
async function host(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "new-workspace-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  type Chat = ReturnType<typeof chat>;
  const workspaces = new Map<string, { title: string; archived: boolean }>();
  const chats = new Map<string, Chat>();
  const sent: { chat: string; text: string; messageId?: string; context?: string }[] = [];
  const faults: {
    chat?: string; send?: string; arrives?: boolean; workspace?: string;
    // The agent's process is dead, so Paseo keeps the accepted message in the queue, paused.
    held?: boolean;
    // The daemon is stopping: from the next reload or send, every call to it fails.
    stopping?: "reload" | "send"; down?: boolean;
  } = {};
  const up = () => {
    if (faults.down) throw Error("Agent manager is shutting down");
  };
  const handlers: Record<string, (input: unknown) => Promise<any>> = {};
  const hooks: Record<string, (event: unknown, context?: unknown) => Promise<unknown>> = {};
  const earlier = new Map<string, string | null>();
  let messages = 0;
  const chat = (id: string, workspaceId: string, metadata: Record<string, unknown>) => {
    const queued: { id: string; text: string; held: boolean; state: string }[] = [];
    const deliver = (text: string, messageId?: string, context?: string) => {
      if (messageId && sent.some((m) => m.chat === id && m.messageId === messageId)) return;
      sent.push({ chat: id, text, messageId, context });
      self.status = "running";
      earlier.set(id, self.lastUserMessageAt);
      self.lastUserMessageAt = "2026-12-19T10:00:" + String(messages++).padStart(2, "0");
    };
    const self = {
      queued,
      deliver,
      // One message a page, so a search has to go back further than the last one.
      timeline: {
        refetch: async ({ cursor }: { cursor?: { seq: number } }) => {
          up();
          const mine = sent.filter((m) => m.chat === id);
          const at = (cursor?.seq ?? mine.length) - 1;
          const entries = mine.slice(Math.max(at, 0), at + 1).map((m) => ({
            item: { type: "user_message", text: m.text, clientMessageId: m.messageId },
          }));
          return { entries, hasOlder: at > 0, startCursor: at >= 0 ? { epoch: "e", seq: at } : null };
        },
      },
      queue: {
        list: async () => (up(), { held: queued.some((m) => m.held), items: [...queued] }),
        withdraw: async (messageId: string) => {
          up();
          const at = queued.findIndex((m) => m.id === messageId);
          if (at < 0) return { withdrawn: false, reason: "not_found" };
          return { withdrawn: true, item: queued.splice(at, 1)[0] };
        },
      },
      id,
      workspaceId,
      metadata,
      status: "idle",
      activeTurn: null,
      archivedAt: undefined as string | undefined,
      lastUserMessageAt: null as string | null,
      current: () => self,
      refresh: async () => (up(), { agent: self }),
      reload: async () => {
        if (faults.stopping === "reload") faults.down = true;
        up();
        const capabilities = { tools: true, disabledTools: [] };
        await hooks["agent.open.before"]({
          request: { agentId: id, purpose: "interactive", workspaceId, metadata, tools: [], capabilities, cwd: root },
        });
        return { agent: self };
      },
      waitForFinish: async () => ({ status: self.status === "running" ? "timeout" : "idle" }),
      archive: async () => (up(), void (self.archivedAt = "2026-12-19")),
      setMetadata: async (patch: object) => {
        up();
        Object.assign(metadata, patch);
        for (const key in metadata) if (metadata[key] === null) delete metadata[key];
      },
      send: async (text: string, { messageId, attachments }: { messageId?: string; attachments?: { text: string }[] }) => {
        if (faults.send && !faults.arrives) throw Error(faults.send);
        if (faults.held || faults.stopping === "send") {
          if (messageId && !queued.some((m) => m.id === messageId))
            queued.push({ id: messageId, text, held: !!faults.held, state: "queued" });
          if (faults.stopping) faults.down = true;
          return up();
        }
        deliver(text, messageId, attachments?.[0].text);
        if (faults.send) throw Error(faults.send);
      },
    };
    return self;
  };
  const ref = (id: string) => ({
    id,
    directory: root,
    projectId: "prj",
    name: workspaces.get(id)?.title,
    current: () => ({}),
    refresh: async () => (workspaces.get(id)?.archived === false ? {} : null),
    agents: {
      create: async ({ idempotencyKey, metadata }: { idempotencyKey?: string; metadata: object }) => {
        if (faults.chat) throw Error(faults.chat);
        const key = idempotencyKey ?? "chat-" + chats.size;
        if (!chats.has(key)) chats.set(key, chat(key, id, { ...metadata }));
        return chats.get(key);
      },
    },
  });
  const paseo = {
    config: { get: async () => ({ config: { providers: {} } }) },
    providers: {
      waitForReady: async ({ cwd }: { cwd: string }) => ({
        entries: cwd === root
          ? [{ provider: "claude", enabled: true, status: "ready", models: [{ id: "full", label: "Full" }] }]
          : [],
      }),
    },
    projects: { list: async () => ({ projects: [{ projectId: "prj", projectRootPath: root }] }) },
    workspaces: {
      ref,
      create: async ({ workspaceId, title, source }: { workspaceId: string; title: string; source: unknown }) => {
        assert.deepEqual(source, { kind: "directory", path: root, projectId: "prj" });
        if (!workspaces.has(workspaceId)) {
          if (faults.workspace) throw Error(faults.workspace);
          workspaces.set(workspaceId, { title, archived: false });
        }
        return ref(workspaceId);
      },
    },
    agents: { ref: (id: string) => chats.get(id) },
  };
  const install = () =>
    contribute({
      registerSettings: () => ({ read: async () => ({ status: "ready", values: { automatic: true } }) }),
      addHook(name: string, hook: (event: unknown, context?: unknown) => Promise<unknown>) {
        hooks[name] = hook;
        return () => {};
      },
      handle(contract: PluginRpcContract, handler: Function) {
        handlers[contract.name] = async (input) =>
          contract.output.parse(await handler(contract.input.parse(input), { paseo }));
      },
    } as unknown as PluginServerContext);
  let dispose = install();
  t.after(() => dispose());
  return {
    root, workspaces, chats, sent, faults, handlers,
    view: (key: string) => handlers["artifacts.preview"]({ workspaceId: "studio", key }),
    keys: async () => (await gallery(root, "prj")).map((item) => item.key),
    tools: async (self: Chat) => {
      const capabilities = { tools: true, disabledTools: [] };
      const opened = (await hooks["agent.open.before"]({
        request: { agentId: self.id, purpose: "interactive", workspaceId: self.workspaceId, metadata: self.metadata, tools: [], capabilities, cwd: root },
      })) as { tools: { name: string; execute: Function }[] };
      return async (name: string, input: object) => {
        const tool = opened.tools.find((tool) => tool.name === "paseo_artifacts_" + name)!;
        const result = await tool.execute(input, { agent: self, paseo });
        assert.ok(!result.isError, result.text);
        return result.text as string;
      };
    },
    reload() {
      dispose();
      dispose = install();
    },
    // The daemon stopped during Create and is back.
    restart() {
      faults.stopping = faults.down = undefined;
      for (const self of chats.values()) self.status = "closed";
      dispose();
      dispose = install();
    },
    press: (key: string, extra: object = {}) =>
      handlers["artifacts.create"]({
        newWorkspace: { key, project: "prj" },
        brief: "A ferry page",
        format: formatSchema.enum.design,
        model,
        ...extra,
      }),
    // Sends to an open workspace: a new chat there, or the given one.
    open: (key: string, extra: object = {}) => {
      workspaces.set("studio", { title: "Studio", archived: false });
      return handlers["artifacts.create"]({
        workspaceId: "studio",
        key,
        brief: "A ferry page",
        format: formatSchema.enum.design,
        model: "agentId" in extra ? undefined : model,
        ...extra,
      });
    },
    // An open chat that has already answered something else.
    talking() {
      const self = chat("chat-open", "studio", {});
      self.lastUserMessageAt = "2026-12-18";
      chats.set(self.id, self);
      return self;
    },
    before: (self: Chat) => earlier.get(self.id)!,
    async finish(self: Chat) {
      self.status = "idle";
      await hooks["agent.turn.after"]({ agent: self, outcome: { kind: "completed" } }, { paseo });
    },
    designs: () => readdir(join(root, "artifacts/designs")).catch(() => []),
    sheets: () => readdir(join(root, "artifacts/spreadsheets")).catch(() => []),
    live: () => [...chats.values()].filter((c) => !c.archivedAt),
  };
}
const key = "press-0123456789";

test("one press makes one workspace, chat, artifact and sent brief, however often it is repeated", async (t) => {
  const h = await host(t);
  const [first, second] = await Promise.all([h.press(key), h.press(key)]);
  assert.equal(first.status, "created");
  assert.deepEqual(second, first);
  // The reply was lost, and the plugin has since restarted.
  h.reload();
  assert.deepEqual(await h.press(key), first);
  assert.deepEqual([...h.workspaces.values()], [{ title: "A ferry page", archived: false }]);
  assert.deepEqual([...h.workspaces.keys()], [first.workspaceId]);
  assert.equal(h.chats.size, 1);
  assert.deepEqual(h.sent.map((m) => m.text), ["A ferry page"]);
  assert.ok(h.sent[0].messageId);
  assert.deepEqual(await h.designs(), [first.key]);
  const saved = JSON.parse(await readFile(join(h.root, "artifacts/designs", first.key, "design.json"), "utf8"));
  assert.equal(saved.owner, first.agentId);
  // Another press is another workspace.
  const other = await h.press("press-another-one");
  assert.notEqual(other.workspaceId, first.workspaceId);
  assert.equal(h.sent.length, 2);
});

test("a chat that did not start names the new workspace, and Retry continues in it even after changes", async (t) => {
  const h = await host(t);
  h.faults.chat = "not signed in";
  const failed = await h.press(key);
  assert.equal(failed.status, "failed");
  assert.match(failed.reason, /Claude isn’t available/);
  assert.deepEqual([...h.workspaces.keys()], [failed.workspaceId]);
  assert.deepEqual(await h.designs(), []);
  h.faults.chat = undefined;
  const done = await h.press(key, { brief: "A bigger ferry page" });
  assert.deepEqual([done.status, done.workspaceId], ["created", failed.workspaceId]);
  assert.equal(h.workspaces.size, 1);
  assert.deepEqual(h.sent.map((m) => m.text), ["A bigger ferry page"]);
});

test("a brief that never arrived leaves one chat and one artifact after Retry, one that did is not sent again", async (t) => {
  const h = await host(t);
  h.faults.send = "offline";
  const failed = await h.press(key);
  assert.equal(failed.status, "failed");
  assert.ok(failed.workspaceId);
  assert.deepEqual([h.live().length, await h.designs()], [0, []]);
  h.faults.send = undefined;
  const done = await h.press(key);
  assert.deepEqual([done.status, done.workspaceId], ["created", failed.workspaceId]);
  assert.deepEqual([h.live().length, h.sent.length, await h.designs()], [1, 1, [done.key]]);
  // The send reported a failure, but the chat has the message.
  h.faults.send = "connection lost";
  h.faults.arrives = true;
  const arrived = await h.press("press-arrived-once");
  assert.equal(arrived.status, "created");
  assert.deepEqual(await h.press("press-arrived-once"), arrived);
  assert.equal(h.sent.length, 2);
});

test("a restart before the brief went out sends it once, for the same artifact", async (t) => {
  const h = await host(t);
  const first = await h.press(key);
  const [chat] = h.live();
  chat.lastUserMessageAt = null;
  chat.status = "idle";
  h.sent.length = 0;
  h.reload();
  assert.deepEqual(await h.press(key), first);
  assert.deepEqual([h.sent.length, h.chats.size, await h.designs()], [1, 1, [first.key]]);
});

test("an archived or never finished workspace asks for a new key, and bad input makes no workspace", async (t) => {
  const h = await host(t);
  h.faults.chat = "not signed in";
  const { workspaceId } = await h.press(key);
  h.faults.chat = undefined;
  h.workspaces.get(workspaceId)!.archived = true;
  const gone = await h.press(key);
  assert.deepEqual([gone.status, gone.archived, gone.workspaceId], ["failed", true, undefined]);
  h.faults.workspace = "workspace_request_outcome_unknown";
  assert.equal((await h.press("press-interrupted")).archived, true);
  h.faults.workspace = undefined;
  assert.equal((await h.press("press-no-model-1", { model: { provider: "claude", id: "none" } })).status, "failed");
  const missing = await h.press("press-no-project", { newWorkspace: { key, project: "gone" } });
  assert.match(missing.reason, /project/);
  assert.equal(h.workspaces.size, 1);
  assert.deepEqual([h.chats.size, h.sent.length], [0, 0]);
  await assert.rejects(h.press(key, { workspaceId: "studio" }));
  await assert.rejects(h.press(key, { agentId: "chat" }));
  await assert.rejects(h.press(key, { newWorkspace: undefined }));
});

test("models are listed for a project that has no open workspace", async (t) => {
  const h = await host(t);
  const models = await h.handlers["artifacts.models"]({ project: "prj", format: formatSchema.enum.design });
  assert.deepEqual(models.map((m: { id: string }) => m.id), ["full"]);
  await assert.rejects(h.handlers["artifacts.models"]({ project: "gone" }), /project/);
  await assert.rejects(h.handlers["artifacts.models"]({}));
});

test("a key sends one brief to a new chat in an open workspace, however often it is repeated", async (t) => {
  const h = await host(t);
  const [first, second] = await Promise.all([h.open(key), h.open(key)]);
  assert.equal(first.status, "created");
  assert.deepEqual(second, first);
  h.reload();
  assert.deepEqual(await h.open(key), first);
  assert.deepEqual([h.chats.size, h.sent.length, await h.designs()], [1, 1, [first.key]]);
  assert.deepEqual([...h.workspaces.keys()], ["studio"]);
  // The same brief again on purpose is another artifact.
  const again = await h.open("press-the-same-brief");
  assert.notEqual(again.agentId, first.agentId);
  assert.deepEqual([h.chats.size, h.sent.length, (await h.designs()).length], [2, 2, 2]);
});

test("a chat that did not start in an open workspace leaves one after Retry, with the edited brief", async (t) => {
  const h = await host(t);
  h.faults.send = "offline";
  assert.equal((await h.open(key)).status, "failed");
  assert.deepEqual([h.live().length, await h.designs()], [0, []]);
  h.faults.send = undefined;
  const done = await h.open(key, { brief: "A bigger ferry page" });
  assert.deepEqual([h.live().length, h.sent.map((m) => m.text), await h.designs()], [
    1, ["A bigger ferry page"], [done.key],
  ]);
});

test("a key sends one brief to an existing chat, while it works and after it is done", async (t) => {
  const h = await host(t);
  const chat = h.talking();
  const send = (key: string, extra: object = {}) => h.open(key, { agentId: chat.id, ...extra });
  const [first, second] = await Promise.all([send(key), send(key)]);
  assert.deepEqual([first.status, first.agentId], ["created", chat.id]);
  assert.deepEqual(second, first);
  // Another brief has to wait for the chat, and a repeated one still doesn't.
  assert.match((await send("press-while-busy-1")).reason, /busy/);
  h.reload();
  assert.deepEqual(await send(key), first);
  await h.finish(chat);
  assert.deepEqual(await send(key), first);
  assert.deepEqual([h.chats.size, h.sent.length, await h.designs()], [1, 1, [first.key]]);
  // The same brief again on purpose is another artifact, and doesn't hide the first from a late Retry.
  const again = await send("press-the-same-brief");
  assert.notEqual(again.key, first.key);
  await h.finish(chat);
  assert.deepEqual(await send(key), first);
  assert.equal(h.sent.length, 2);
});

test("an existing chat gets a brief that never arrived after Retry, and not one that did", async (t) => {
  const h = await host(t);
  const chat = h.talking();
  const send = (key: string, extra: object = {}) => h.open(key, { agentId: chat.id, ...extra });
  h.faults.send = "offline";
  assert.equal((await send(key)).status, "failed");
  assert.deepEqual([chat.archivedAt, await h.designs()], [undefined, []]);
  h.faults.send = undefined;
  const edited = await send(key, { brief: "A bigger ferry page" });
  assert.equal(edited.status, "created");
  await h.finish(chat);
  h.faults.send = "connection lost";
  h.faults.arrives = true;
  const arrived = await send("press-arrived-once");
  assert.equal(arrived.status, "created");
  assert.deepEqual(await send("press-arrived-once"), arrived);
  assert.deepEqual(h.sent.map((m) => m.text), ["A bigger ferry page", "A ferry page"]);
  // The plugin stopped after it chose the artifact, before the brief went out.
  await h.finish(chat);
  h.faults.send = h.faults.arrives = undefined;
  const last = await send("press-interrupted");
  h.sent.pop();
  chat.lastUserMessageAt = h.before(chat);
  chat.status = "idle";
  h.reload();
  assert.deepEqual(await send("press-interrupted"), last);
  assert.deepEqual([h.sent.length, (await h.designs()).length], [3, 3]);
});

test("a brief the agent's process never took fails instead of saying created, and Retry sends it once", async (t) => {
  for (const where of ["new workspace", "new chat", "existing chat"] as const) {
    const h = await host(t);
    const talking = where === "existing chat" ? h.talking() : undefined;
    const create = () =>
      where === "new workspace" ? h.press(key) : h.open(key, talking ? { agentId: talking.id } : {});
    h.faults.held = true;
    const failed = await create();
    assert.equal(failed.status, "failed", where);
    assert.match(failed.reason, /Couldn’t start generation/);
    // Nothing is left that could still arrive, and nothing empty in the gallery.
    assert.deepEqual([...h.chats.values()].flatMap((c) => c.queued), []);
    assert.deepEqual([h.sent.length, await h.designs()], [0, []]);
    assert.equal(h.live().length, talking ? 1 : 0);
    h.faults.held = undefined;
    const [done, again] = await Promise.all([create(), create()]);
    assert.equal(done.status, "created", where);
    assert.deepEqual(again, done);
    assert.deepEqual([h.sent.map((m) => m.text), await h.designs()], [["A ferry page"], [done.key]]);
    assert.equal(h.live().length, 1);
  }
});

test("a brief waiting behind another message counts as sent", async (t) => {
  const h = await host(t);
  const chat = h.talking();
  const { send } = chat;
  chat.send = async (text, options) => {
    h.faults.held = true;
    await send(text, options);
    chat.queued[0].held = false;
    chat.status = "running";
  };
  assert.equal((await h.open(key, { agentId: chat.id })).status, "created");
  assert.equal(chat.queued.length, 1);
});

test("a restart that removed the new artifact's folder starts another one on Retry", async (t) => {
  for (const format of formatSchema.options) {
    const h = await host(t);
    const files = { design: h.designs, slides: h.designs, app: h.designs, spreadsheet: h.sheets, document: undefined }[format];
    const chat = h.talking();
    const create = () => h.open(key, { agentId: chat.id, format });
    h.faults.stopping = "reload";
    await create().then((r) => assert.equal(r.status, "failed"), () => {});
    if (files) assert.deepEqual(await files(), [], format);
    h.restart();
    // The person can write something else before they press Retry.
    chat.deliver("Never mind");
    await h.finish(chat);
    const done = await create();
    assert.equal(done.status, "created");
    assert.deepEqual(h.sent.map((m) => m.text), ["Never mind", "A ferry page"], format);
    if (files) assert.deepEqual(await files(), [done.key]);
    assert.deepEqual(await create(), done);
    assert.equal(h.sent.length, 2);
  }
});

test("a restart while a brief is on its way keeps its artifact, and Retry never sends it twice", async (t) => {
  for (const arrives of [true, false]) {
    for (const where of ["new chat", "existing chat"] as const) {
      const h = await host(t);
      const talking = where === "existing chat" ? h.talking() : undefined;
      const create = () => h.open(key, talking ? { agentId: talking.id } : {});
      h.faults.stopping = "send";
      await create().then((r) => assert.equal(r.status, "failed"), () => {});
      // Paseo saved the brief and may still deliver it, so its artifact has to stay.
      const [kept, ...rest] = await h.designs();
      assert.ok(kept);
      assert.deepEqual(rest, []);
      h.restart();
      const [chat] = h.live();
      if (arrives) chat.deliver(chat.queued[0].text, chat.queued.shift()!.id);
      const done = await create();
      assert.deepEqual([done.status, done.key, done.agentId], ["created", kept, chat.id]);
      assert.deepEqual([h.sent.length, chat.queued, await h.designs()], [1, [], [kept]]);
    }
  }
});

test("a slow agent start counts as started before Paseo gives up on the request", async (t) => {
  for (const then of ["starts", "gives up", "hangs"]) {
    const h = await host(t);
    const chat = h.talking();
    t.mock.timers.enable({ apis: ["Date"], now: 1e12 });
    // Loading the chat uses up most of the time already.
    const { reload } = chat;
    chat.reload = async () => (t.mock.timers.tick(15_000), reload());
    const { list } = chat.queue;
    chat.queue.list = async () => (t.mock.timers.tick(2_000), list());
    const { send } = chat;
    chat.send = async (text, options) => {
      h.faults.held = true;
      await send(text, options);
      Object.assign(chat.queued[0], { held: false, state: "dispatching" });
    };
    const made = await h.open(key, { agentId: chat.id });
    assert.equal(made.status, "created");
    assert.ok(Date.now() - 1e12 <= 25_000, "Paseo cuts a request off after 30 seconds");
    assert.equal(chat.queued.length, 1);
    // It can take longer still, and the page keeps saying so.
    t.mock.timers.tick(60_000);
    for (const status of ["idle", "closed"]) {
      chat.status = status;
      assert.equal((await h.view(made.key)).status, "working");
    }
    chat.status = "idle";
    if (then === "starts") {
      chat.deliver(chat.queued[0].text, chat.queued.shift()!.id);
      assert.equal((await h.view(made.key)).status, "working");
    } else {
      if (then === "gives up") chat.queued[0].held = true;
      else t.mock.timers.tick(120_000);
      const view = await h.view(made.key);
      assert.equal(view.status, "failed");
      assert.match(view.error, /Check the chat and ask it to retry/);
    }
    assert.deepEqual(await h.designs(), [made.key]);
    t.mock.timers.reset();
  }
});

const board = '<!doctype html><html><body><main data-art-id="t">Harbor</main></body></html>';
test("a queue lookup that fails during a slow start isn't the brief being gone", async (t) => {
  for (const then of ["one failure", "failing on", "brief gone", "chat archived"]) {
    const h = await host(t);
    const chat = h.talking();
    t.mock.timers.enable({ apis: ["Date"], now: 1e12 });
    const { list } = chat.queue;
    chat.queue.list = async () => (t.mock.timers.tick(5_000), list());
    const { send } = chat;
    chat.send = async (text, options) => {
      h.faults.held = true;
      await send(text, options);
      Object.assign(chat.queued[0], { held: false, state: "dispatching" });
    };
    const made = await h.open(key, { agentId: chat.id });
    assert.equal(made.status, "created");
    chat.queue.list = async () => {
      throw Error("Timeout waiting for message");
    };
    const status = async () => (await h.view(made.key)).status;
    t.mock.timers.tick(40_000);
    if (then === "chat archived") {
      chat.archivedAt = "2026-12-22";
      assert.equal(await status(), "failed", then);
    } else {
      for (chat.status of ["closed", "idle"]) assert.equal(await status(), "working", then);
    }
    if (then === "failing on") {
      t.mock.timers.tick(140_000);
      const view = await h.view(made.key);
      assert.equal(view.status, "failed");
      assert.match(view.error, /Check the chat and ask it to retry/);
    }
    chat.queue.list = list;
    if (then === "brief gone") {
      chat.queued.length = 0;
      assert.equal(await status(), "failed", then);
    }
    if (then === "one failure") {
      assert.equal(await status(), "working");
      const brief = chat.queued.shift()!;
      chat.deliver(brief.text, brief.id);
      assert.equal(await status(), "working");
      await (await h.tools(chat))("render", { html: board, title: "Harbor" });
      await h.finish(chat);
      assert.equal(await status(), "ready");
      assert.deepEqual(h.sent.map((m) => m.text), ["A ferry page"]);
    }
    assert.deepEqual(await h.designs(), [made.key]);
    t.mock.timers.reset();
  }
});

for (const format of [formatSchema.enum.design, formatSchema.enum.document])
  for (const where of ["new chat", "existing chat"])
    test(`a ${format} copy in ${where === "new chat" ? "a new" : "an existing"} chat survives a restart, and Retry never leaves a second one`, async (t) => {
      const h = await host(t);
      await h.open("press-the-workspace");
      for (const chat of h.live()) chat.archivedAt = "2026-12-19";
      await rm(join(h.root, "artifacts/designs"), { recursive: true });
      h.sent.length = 0;
      if (format === "document") {
        await writeFile(join(await documentRoot(h.root, true), "route.md"), "# Route\n");
        await inspectDocument(h.root, "prj", "route.md");
      } else {
        const key = await initialize(h.root, "Harbor", "prj");
        await publish(h.root, key, board, "Harbor", undefined, undefined, "prj");
        const screen = { id: "tally", title: "Tally", width: 800, height: 600, mode: "interactive" as const };
        await publish(h.root, key, board, "Harbor", screen, undefined, "prj");
      }
      const [source] = await gallery(h.root, "prj");
      const talking = where === "existing chat" ? h.talking() : undefined;
      const start = { source: { workspaceId: "studio", type: format, key: source.key, artifactId: source.artifactId }, mode: "copy" };
      const create = () => h.open(key, { ...(talking && { agentId: talking.id }), format, start });
      const copies = async () => (await h.keys()).filter((key) => key !== source.key);
      const interrupt = async () => {
        h.faults.stopping = "send";
        await create().then((r) => assert.equal(r.status, "failed"), () => {});
        h.restart();
        return copies();
      };
      assert.equal((await interrupt()).length, 1);
      // The agent is still dead, twice.
      h.faults.held = true;
      for (let i = 0; i < 2; i++) {
        assert.equal((await create()).status, "failed");
        assert.deepEqual(await copies(), []);
      }
      h.faults.held = undefined;
      // Someone edits a copy that waited for its brief. It's theirs, so a failure leaves it.
      const [edited] = await interrupt();
      const file = format === "document" ? join(h.root, "artifacts/documents", edited) : join(h.root, "artifacts/designs", edited, "first.html");
      const mine = (await readFile(file, "utf8")).replace(/Harbor|Route/, "Mine");
      await writeFile(file, mine);
      h.faults.held = true;
      assert.equal((await create()).status, "failed");
      assert.equal(await readFile(file, "utf8"), mine);
      h.faults.held = undefined;
      await rm(format === "document" ? file : join(file, ".."), { recursive: true });

      if (format === formatSchema.enum.design) {
        const count = async (key: string, value: string) => {
          const request = { op: "set", key: "count", value };
          const reply = await h.handlers["artifacts.board.data"]({ source: { workspaceId: "studio", key }, board: "tally", request });
          assert.ok(!reply.error, reply.error);
        };
        // A brief stored before copies recorded their data.
        const forget = () => {
          for (const { metadata } of h.chats.values())
            for (const { copy } of (metadata["paseo-artifacts.briefs"] ?? []) as { copy?: { data?: string } }[]) delete copy?.data;
        };
        const fail = async (change?: (key: string) => unknown) => {
          const [copy] = await interrupt();
          await change?.(copy);
          h.faults.held = true;
          assert.equal((await create()).status, "failed");
          h.faults.held = undefined;
          return copy;
        };
        await fail(forget);
        assert.deepEqual(await copies(), [], "an old brief's copy without data");
        await count(source.key, "1");
        await fail();
        assert.deepEqual(await copies(), [], "an untouched copy with its source's data");
        // Data saved in a waiting copy is the user's too. So may be any data an old brief can't tell apart.
        for (const [change, value] of [[(key: string) => count(key, "2"), 2], [forget, 1]] as const) {
          const copy = await fail(change);
          assert.deepEqual(await copies(), [copy], "a copy with data that may be the user's");
          const dir = join(h.root, "artifacts/designs", copy);
          assert.equal(JSON.parse(await readFile(join(dir, "state.json"), "utf8")).data.count, value);
          await rm(dir, { recursive: true });
        }
      }

      const [kept] = await interrupt();
      const done = await create();
      assert.deepEqual([done.status, await copies()], ["created", [done.key]]);
      assert.equal(done.key, kept);
      assert.deepEqual(await create(), done);
      assert.equal(h.sent.length, 1);
      // The agent can change it.
      const chat = h.chats.get(done.agentId)!;
      const use = await h.tools(chat);
      if (format === "document") {
        const request = h.sent[0].context!.match(/request=([\da-f-]{36})/)![1];
        const { revision: base } = JSON.parse(await use("read_document", { request }));
        await use("write_document", { request, base, markdown: "# Pier\n" });
      } else {
        const { sourceRevision: baseRevision } = JSON.parse(await use("read", { id: "first" }));
        const screen = { id: "first", title: "Harbor", width: 800, height: 600 };
        await use("render", { screen, baseRevision, html: board.replace("Harbor", "Pier") });
        await use("render", { screen: { ...screen, id: "extra", title: "Extra" }, html: board });
      }
      assert.deepEqual(await copies(), [done.key]);
    });
