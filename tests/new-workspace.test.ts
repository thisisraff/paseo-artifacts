import "./home";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { PluginRpcContract } from "@getpaseo/plugin";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import contribute from "../index.server";
import { formatSchema } from "../shared/library";

const model = { provider: "claude", id: "full" };

// Keeps the daemon's promises: a key names one workspace or chat for good, and an archived
// workspace is no longer found.
async function host(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "new-workspace-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  type Chat = ReturnType<typeof chat>;
  const workspaces = new Map<string, { title: string; archived: boolean }>();
  const chats = new Map<string, Chat>();
  const sent: { chat: string; text: string; messageId?: string }[] = [];
  const faults: { chat?: string; send?: string; arrives?: boolean; workspace?: string } = {};
  const handlers: Record<string, (input: unknown) => Promise<any>> = {};
  const hooks: Record<string, (event: unknown, context?: unknown) => Promise<unknown>> = {};
  const earlier = new Map<string, string | null>();
  let messages = 0;
  const chat = (id: string, workspaceId: string, metadata: Record<string, unknown>) => {
    const self = {
      id,
      workspaceId,
      metadata,
      status: "idle",
      activeTurn: null,
      archivedAt: undefined as string | undefined,
      lastUserMessageAt: null as string | null,
      current: () => self,
      refresh: async () => ({ agent: self }),
      reload: async () => {
        const capabilities = { tools: true, disabledTools: [] };
        await hooks["agent.open.before"]({
          request: { agentId: id, purpose: "interactive", workspaceId, metadata, tools: [], capabilities, cwd: root },
        });
        return { agent: self };
      },
      waitForFinish: async () => ({ status: self.status === "running" ? "timeout" : "idle" }),
      archive: async () => void (self.archivedAt = "2026-12-19"),
      setMetadata: async (patch: object) => {
        Object.assign(metadata, patch);
        for (const key in metadata) if (metadata[key] === null) delete metadata[key];
      },
      send: async (text: string, { messageId }: { messageId?: string }) => {
        if (faults.send && !faults.arrives) throw Error(faults.send);
        if (!messageId || !sent.some((m) => m.chat === id && m.messageId === messageId)) {
          sent.push({ chat: id, text, messageId });
          self.status = "running";
          earlier.set(id, self.lastUserMessageAt);
          self.lastUserMessageAt = "2026-12-19T10:00:" + String(messages++).padStart(2, "0");
        }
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
    reload() {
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
