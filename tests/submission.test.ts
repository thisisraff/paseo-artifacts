import { home } from "./home";
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { PluginRpcContract } from "@getpaseo/plugin";
import type { AgentToolDefinition, PluginServerContext } from "@getpaseo/plugin/server";
import contribute from "../index.server";
import { formatSchema } from "../shared/library";

assert.ok(home);
const create = "paseo_artifacts_create";
const inspect = "paseo_artifacts_inspect";
const format = formatSchema.enum.design;
const page = (name: string, extra = "") =>
  `<!doctype html><html><body><main data-art-id="root"><h1 data-art-id="title">${name}</h1>${extra}</main></body></html>`;
const screen = (id: string, html = page(id)) => ({ id, title: "Concept " + id, width: 800, height: 600, html });

// An ordinary workspace chat: no Artifacts metadata, and any reload is a failure.
async function chat(t: TestContext, { automatic = true, metadata = {} }: { automatic?: boolean; metadata?: object } = {}) {
  const directory = await mkdtemp(join(tmpdir(), "submission-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const hooks: Record<string, Function> = {};
  const handlers: Record<string, Function> = {};
  const settings = { automatic };
  const agent = {
    id: "chat-" + directory.slice(-6),
    workspaceId: "studio",
    status: "running",
    metadata: { ...metadata } as Record<string, unknown>,
    lastUserMessageAt: "2026-12-22T10:00:00Z",
    current: () => agent,
    refresh: async () => ({ agent }),
    reload: async () => assert.fail("An ordinary chat must not reload."),
    setMetadata: async (value: object) => Object.assign(agent.metadata, value),
  };
  const workspace = { directory, projectId: directory, name: "Studio", current: () => ({}), refresh: async () => ({}) };
  const paseo = { workspaces: { ref: () => workspace }, agents: { ref: () => agent } };
  const install = () =>
    contribute({
      addHook(name: string, handler: Function) {
        hooks[name] = handler;
        return () => {};
      },
      handle(contract: PluginRpcContract, handler: Function) {
        handlers[contract.name] = async (input: unknown) =>
          contract.output.parse(await handler(contract.input.parse(input), { paseo }));
      },
      registerSettings: () => ({ read: async () => ({ status: "ready", values: settings }) }),
    } as unknown as PluginServerContext);
  install();
  const open = async (extra: object = {}) =>
    hooks["agent.open.before"]({
      request: {
        agentId: agent.id, purpose: "interactive", workspaceId: "studio", cwd: directory, metadata: agent.metadata,
        tools: [], capabilities: { tools: true, disabledTools: [], appendSystemPrompt: true }, ...extra,
      },
    });
  let session = await open();
  const call = async (name: string, input: object) => {
    const tool = (session.tools as AgentToolDefinition[]).find((item) => item.name === name);
    assert.ok(tool, name + " is available");
    const result = await tool.execute(tool.input.parse(input), { agent, paseo } as never);
    return { isError: !!result.isError, ...JSON.parse(result.text!) };
  };
  return {
    agent, call, directory, hooks, handlers, open, settings, session: () => session,
    restart: async () => { install(); session = await open(); },
    rpc: (name: string, input: object) => handlers[name]({ workspaceId: "studio", ...input }),
    designs: () => readdir(join(directory, "artifacts/designs")).catch(() => []),
  };
}
const key = (artifact: string) => artifact.split("/")[1];

test("an ordinary chat creates and reads a design without a job, an attachment or a reload", async (t) => {
  const c = await chat(t);
  const saved = await c.call(create, { request: "logos", format, title: "Logo concepts", screens: [screen("mark"), screen("word")] });
  assert.equal(saved.isError, false);
  assert.equal(saved.status, "saved");
  assert.match(saved.artifact, /^design\/logo-concepts-[a-f0-9]{12}$/);
  assert.deepEqual(saved.screens, ["mark", "word"]);
  assert.match(saved.preview, /^not checked/);
  assert.deepEqual((await c.rpc("artifacts.list", {})).map((item: { title: string }) => item.title), ["Logo concepts"]);
  const shown = await c.rpc("artifacts.preview", { key: key(saved.artifact) });
  assert.equal(shown.status, "ready");
  assert.equal(shown.revision, saved.revision);
  assert.equal(shown.owner, c.agent.id);
  // The chat shows its card, and stays an ordinary chat.
  const { rootId, ...card } = c.agent.metadata["paseo-artifacts.latest"] as Record<string, string>;
  assert.equal(rootId.length, 64);
  assert.deepEqual(card, { format, agentId: c.agent.id, workspaceId: "studio", key: key(saved.artifact) });
  assert.equal(c.agent.metadata["paseo-artifacts.enabled"], undefined);

  assert.deepEqual((await c.call(inspect, {})).artifacts, [{ artifact: saved.artifact, format, title: "Logo concepts" }]);
  const read = await c.call(inspect, { artifact: saved.artifact });
  assert.equal(read.revision, saved.revision);
  assert.deepEqual(read.screens.map((s: { id: string }) => s.id), ["mark", "word"]);
  assert.equal(read.html, undefined);
  assert.equal((await c.call(inspect, { artifact: saved.artifact, screen: "word" })).html, page("word"));
  assert.equal((await c.call(inspect, { artifact: saved.artifact, screen: "word", element: "title" })).outerHTML, '<h1 data-art-id="title">word</h1>');
});

test("a rejected design saves nothing, names every problem and succeeds once corrected", async (t) => {
  const c = await chat(t);
  // A page that points at a file beside it and uses another tool's element IDs.
  const bad = '<!doctype html><html><body>\n<h1 data-dc-id="t">Mark</h1>\n<img src="logo-1.png" onload="x()">\n</body></html>';
  const input = { request: "logos", format, title: "Logo concepts", screens: [screen("fine"), screen("mark", bad)] };
  const rejected = await c.call(create, input);
  assert.equal(rejected.isError, true);
  assert.equal(rejected.status, "rejected");
  assert.equal(rejected.artifact, undefined);
  assert.deepEqual(
    rejected.problems.map((p: { code: string; screen: string; line?: number }) => [p.code, p.screen, p.line]),
    [["external-asset", "mark", 3], ["event-handler", "mark", 3], ["missing-element-ids", "mark", undefined]],
  );
  for (const problem of rejected.problems) assert.ok(problem.problem && problem.fix);
  assert.match(rejected.problems[0].problem, /logo-1\.png/);
  assert.equal(rejected.problems[2].problem, "No element has a data-art-id attribute.");
  assert.match(rejected.problems[2].fix, /data-art-id/);
  assert.deepEqual(await c.designs(), []);

  const saved = await c.call(create, { ...input, screens: [screen("fine"), screen("mark")] });
  assert.equal(saved.status, "saved");
  assert.equal((await c.designs()).length, 1);
});

test("repeating a request finds its artifact, also at once, under a new title and after a restart", async (t) => {
  const c = await chat(t);
  const input = { request: "logos", format, title: "Logo concepts", screens: [screen("mark")] };
  const [first, second] = await Promise.all([c.call(create, input), c.call(create, input)]);
  assert.equal(second.artifact, first.artifact);
  assert.deepEqual([first.repeated, second.repeated], [undefined, true]);
  await c.restart();
  // The person's edit after the first save stays.
  const edited = await c.rpc("artifacts.edit", {
    key: key(first.artifact), revision: first.revision,
    edit: { kind: "text", board: "mark", element: "title", text: "Mine", base: (await c.rpc("artifacts.preview", { key: key(first.artifact) })).boards[0].sourceRevision },
  });
  assert.equal(edited.status, "saved");
  const again = await c.call(create, { ...input, title: "Renamed", screens: [screen("other")] });
  assert.equal(again.artifact, first.artifact);
  assert.equal(again.repeated, true);
  assert.equal(again.title, "Logo concepts");
  assert.notEqual(again.revision, first.revision);
  assert.match(await readFile(join(c.directory, "artifacts/designs", key(first.artifact), "mark.html"), "utf8"), /Mine/);
  assert.equal((await c.designs()).length, 1);
  const other = await c.call(create, { ...input, request: "logos-2" });
  assert.notEqual(other.artifact, first.artifact);
  // Paseo stopped before the design itself was written.
  await rm(join(c.directory, "artifacts/designs", key(other.artifact), "design.json"));
  const stuck = await c.call(create, { ...input, request: "logos-2" });
  assert.equal(stuck.problems[0].code, "interrupted");
});

test("duplicate screens, oversized input and unknown artifacts are explained", async (t) => {
  const c = await chat(t);
  const base = { request: "a", format, title: "A" };
  const twice = await c.call(create, { ...base, screens: [screen("mark"), screen("mark")] });
  assert.deepEqual(twice.problems.map((p: { code: string }) => p.code), ["duplicate-screen"]);
  const large = await c.call(create, { ...base, screens: [screen("mark", page("x".repeat(110_000)))] });
  assert.equal(large.problems[0].code, "too-large");
  assert.deepEqual(await c.designs(), []);
  const saved = await c.call(create, { ...base, screens: [screen("mark")] });
  for (const artifact of [format + "/missing", format + "/../../x", "mark"]) {
    const missing = await c.call(inspect, { artifact });
    assert.equal(missing.problems[0].code, "unknown-artifact");
    assert.ok(missing.problems[0].fix.includes(saved.artifact));
  }
  const noScreen = await c.call(inspect, { artifact: saved.artifact, screen: "nope" });
  assert.equal(noScreen.problems[0].code, "unknown-screen");
  assert.match(noScreen.problems[0].fix, /mark/);
});

test("with automatic creation off, a valid design waits for the person's yes", async (t) => {
  const c = await chat(t, { automatic: false });
  const input = { request: "logos", format, title: "Logo concepts", screens: [screen("mark")] };
  const bad = { ...input, screens: [screen("mark", "<p>")] };
  assert.equal((await c.call(create, bad)).status, "rejected");
  const asked = await c.call(create, input);
  assert.equal(asked.status, "needs-approval");
  assert.equal((await c.call(create, input)).status, "needs-approval");
  assert.deepEqual(await c.designs(), []);
  await c.hooks["agent.turn.after"]({ agent: c.agent, turnId: "one", outcome: { status: "completed" } }, { paseo: { agents: { ref: () => c.agent } } });
  c.agent.lastUserMessageAt = new Date(Date.now() + 1000).toISOString();
  // A mistake after the yes doesn't use it up.
  assert.equal((await c.call(create, bad)).status, "rejected");
  assert.equal((await c.call(create, input)).status, "saved");
});

test("only interactive workspace chats get the tools, with one line on when to use them", async (t) => {
  const c = await chat(t);
  const names = (result: { tools?: AgentToolDefinition[] } | undefined) => (result?.tools ?? []).map((tool) => tool.name);
  assert.ok(names(c.session()).includes(create));
  assert.match(c.session().appendSystemPrompt.join("\n"), /paseo_artifacts_create/);
  for (const extra of [
    { background: true }, { purpose: "structured" }, { workspaceId: null },
    { capabilities: { tools: false, disabledTools: [], appendSystemPrompt: true } },
    { capabilities: { tools: true, disabledTools: [create], appendSystemPrompt: true } },
  ])
    assert.ok(!names(await c.open(extra)).includes(create), JSON.stringify(extra));
  const plain = await c.open({ capabilities: { tools: true, disabledTools: [], appendSystemPrompt: false } });
  assert.equal(plain.appendSystemPrompt, undefined);
  assert.match(plain.tools.find((tool: AgentToolDefinition) => tool.name === create).description, /names what to make/);
});
