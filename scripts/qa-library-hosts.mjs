// One Library over two disposable computers, in a headless browser. See docs/one-library.md.
// npm run qa:library-hosts                  browsing, opening, going off and coming back
// npm run qa:library-hosts -- --unavailable not allowed, an old Artifacts and a newer cache
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { allow, checks, openHosts, until } from "./hosts.mjs";
import { sample, seed } from "./sample.mjs";

const unavailable = process.argv.includes("--unavailable");
// Artifacts 0.1.0, before it had a shared list. A commit, because forks can lack the tag.
const old = "1f848b0fe27e4be2bcf70e3cb6b68592693dd381";
const shots = ".qa/one-library";
await mkdir(shots, { recursive: true });

// Answers every message with the text it got. No login, no model.
const echo = `
import { createInterface } from "node:readline";
const send = (m) => console.log(JSON.stringify({ jsonrpc: "2.0", ...m }));
for await (const line of createInterface({ input: process.stdin })) {
  const { method, id, params } = JSON.parse(line);
  if (id == null) continue;
  let result = {};
  if (method === "initialize") result = { protocolVersion: 1, agentCapabilities: { loadSession: true } };
  if (method === "session/new" || method === "session/load")
    result = { sessionId: params.sessionId ?? "echo", models: { currentModelId: "echo", availableModels: [{ modelId: "echo", name: "Echo" }] } };
  if (method === "session/prompt") {
    const text = "Echo: " + params.prompt.map((part) => part.text ?? "").join(" ").replace(/\\s+/g, " ");
    send({ method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } } });
    result = { stopReason: "end_turn" };
  }
  send({ id, result });
}`;
const agent = join(resolve(shots), "echo-agent.mjs");
await writeFile(agent, echo);

const { hosts: [a, b], page, url, root, know, close } = await openHosts([
  { name: "A", label: "Laptop A" },
  { name: "B", label: "Desktop B", agents: { echo: {
    extends: "acp", label: "Echo", command: [process.execPath, agent], models: [{ id: "echo", label: "Echo" }],
  } } },
]);
const { check, finish } = checks(page);
process.on("SIGINT", () => void close().then(() => process.exit(130)));

const button = (name) => page.getByRole("button", { name, exact: true });
const card = (title, computer) => page.getByRole("button", { name: new RegExp(`${title} .*on ${computer}`) });
const filter = (name) => page.getByRole("radio", { name, exact: true });
const shot = (name) => page.screenshot({ path: `${shots}/${name}.png` });
const titles = () => page.getByRole("button", { name: /^(Design|Document) / }).evaluateAll((cards) =>
  cards.map((card) => card.getAttribute("aria-label")));
const kept = (name) => page.getByText(`Kept on ${name}. Secret ${name} words.`, { exact: true });
const library = () => button("Artifacts").first().click();
const settings = (id) => page.evaluate((id) => {
  const key = Object.keys(localStorage).find((key) => key.includes(id) && key.includes("paseo-artifacts"));
  return key && { key, value: localStorage.getItem(key) };
}, id);

async function studio(host, files) {
  const path = join(host.dir, "Studio");
  const documents = join(path, "artifacts/documents");
  await mkdir(documents, { recursive: true });
  for (const [name, title, time] of files) {
    await writeFile(join(documents, name), `# ${title}\n\nKept on ${host.name}. Secret ${host.name} words.\n`);
    await utimes(join(documents, name), time, time);
  }
  if (host === b) {
    const design = join(path, "artifacts/designs/planner");
    await mkdir(design, { recursive: true });
    await seed(design);
    await writeFile(join(design, "design.json"), sample);
  }
  await host.cli("workspace", "create", "--isolation", "local", "--path", path, "--title", "Desk " + host.name);
  host.packing = join(documents, "packing.md");
}

async function browse() {
  await know([a, b]);
  await allow(page, 2);
  await page.goto(home);

  // Everything after this needs both computers' cards.
  const merged = await check("cards from both computers in one list, labelled, newest first", async () => {
    await card("Beta plan", "Desktop B").waitFor();
    await card("Alpha plan", "Laptop A").waitFor();
    const list = await titles();
    const order = ["Beta plan", "Alpha plan", "Packing list .*on Desktop B", "Packing list .*on Laptop A"]
      .map((text) => list.findIndex((label) => new RegExp(text).test(label)));
    assert.deepEqual(order, [...order].sort((x, y) => x - y), JSON.stringify(list));
    assert.ok(!order.includes(-1), JSON.stringify(list));
    await page.getByTestId("artifact-snapshot").first().waitFor();
    await shot("merged-light");
    return `${list.length} cards, and B's design shows its picture`;
  });
  if (!merged) return;
  await check("both themes and compact width", async () => {
    await page.emulateMedia({ colorScheme: "dark" });
    await shot("merged-dark");
    await page.setViewportSize({ width: 390, height: 844 });
    await filter("Desktop B").waitFor();
    await shot("merged-compact");
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.emulateMedia({ colorScheme: "light" });
    return "captured; the filter stays at 390 px";
  });
  await check("no tools on another computer's card", async () => {
    for (const tool of ["Star", "Quick look", "Manage"]) {
      await page.getByRole("button", { name: new RegExp(`^${tool} Alpha plan`) }).waitFor();
      assert.equal(await page.getByRole("button", { name: new RegExp(`^${tool} Beta plan`) }).count(), 0, tool + " on B");
    }
    return "Star, Quick look and Manage are on A's cards only";
  });
  await check("title search", async () => {
    const search = page.getByRole("searchbox", { name: "Search artifacts" });
    await search.fill("packing");
    await until("two results", async () => (await titles()).length === 2);
    await search.fill("Secret");
    await page.getByText("No results for “Secret”").waitFor();
    await search.fill("");
    return "finds both Packing lists; words inside files don't match";
  });
  await check("the filter, remembered on this device", async () => {
    await filter("Desktop B").click();
    await until("only B", async () => (await titles()).every((label) => /on Desktop B/.test(label)));
    await page.reload();
    await card("Beta plan", "Desktop B").waitFor();
    assert.equal(await filter("Desktop B").getAttribute("aria-checked"), "true");
    assert.equal(await card("Alpha plan", "Laptop A").count(), 0);
    await page.getByRole("tab", { name: "Starred" }).click();
    await page.getByText("No starred artifacts yet.", { exact: true }).waitFor();
    await shot("starred-on-b");
    await page.getByRole("tab", { name: "Recent" }).click();
    await filter("Laptop A").click();
    await until("only A", async () => (await titles()).length === 2 && (await titles()).every((label) => /on Laptop A/.test(label)));
    await page.getByRole("searchbox", { name: "Search artifacts" }).fill("Secret");
    await until("A alone searches inside files", async () => (await titles()).length === 2 && /Text/.test((await titles())[0]));
    await page.getByRole("searchbox", { name: "Search artifacts" }).fill("");
    await filter("All computers").click();
    await card("Beta plan", "Desktop B").waitFor();
    return "B only survives a reload; A only keeps the full search";
  });
  await check("the same title and key open and save on their own computer", async () => {
    await card("Packing list", "Desktop B").click();
    await kept("B").waitFor();
    assert.ok(page.url().includes(b.serverId), page.url());
    await button("Artifact actions").click();
    await page.getByRole("menuitem", { name: "Edit source", exact: true }).click();
    const source = page.getByRole("textbox", { name: "Markdown source" });
    await source.fill("# Packing list\n\nEdited on B.\n");
    await button("Save").click();
    await page.getByText("Saved", { exact: true }).waitFor();
    assert.match(await readFile(b.packing, "utf8"), /Edited on B/);
    assert.match(await readFile(a.packing, "utf8"), /Kept on A/);
    await shot("opened-on-b");
    await button("Undo").click();
    await until("Undo in the editor", async () => /Kept on B/.test(await source.inputValue()));
    if (await button("Save").count()) await button("Save").click();
    await until("Undo in B's file", async () => /Kept on B/.test(await readFile(b.packing, "utf8")));
    await page.goto(home);
    await card("Packing list", "Laptop A").click();
    await kept("A").waitFor();
    assert.ok(page.url().includes(a.serverId), page.url());
    return "B's card edited and undid B's file, A's file is untouched, and A's card opened A's";
  });
  await check("Ask from B's document reaches a chat on B", async () => {
    await b.cli("run", "--provider", "echo/echo", "--workspace", b.workspace, "--title", "Desktop chat", "hello");
    await page.goto(home);
    await card("Beta plan", "Desktop B").click();
    await button("Artifact actions").click();
    await page.getByRole("menuitem", { name: "Edit source", exact: true }).click();
    const source = page.getByRole("textbox", { name: "Markdown source" });
    await source.evaluate((el) => { el.focus(); el.setSelectionRange(2, 11); });
    await button("Ask").click();
    const message = page.getByRole("textbox", { name: /message/i }).or(page.getByPlaceholder(/message/i)).first();
    await message.waitFor();
    await page.waitForTimeout(500);
    await shot("ask-on-b");
    await message.fill("Shorten this title");
    await message.press("Enter");
    await page.getByText(/Echo: .*Beta plan/).waitFor();
    await shot("ask-answered-on-b");
    const chats = async (host) => JSON.parse(await host.cli("ls", "--json")).length;
    assert.deepEqual([await chats(a), await chats(b)], [0, 1]);
    return "B's chat answered with the excerpt in it; A has no chat";
  });
  await check("a computer that goes off: greyed within 10 seconds, last seen, not clickable", async () => {
    await page.goto(home);
    await card("Beta plan", "Desktop B").waitFor();
    const started = Date.now();
    await b.stop();
    await page.getByText(/^Desktop B is offline · last seen/).waitFor();
    const took = Date.now() - started;
    assert.ok(took < 10000, took + " ms");
    assert.ok(await card("Beta plan", "Desktop B").isDisabled());
    assert.match(await card("Beta plan", "Desktop B").getAttribute("aria-label"), /last seen/);
    assert.ok(await card("Alpha plan", "Laptop A").isEnabled());
    await shot("offline");
    return `${took} ms after it stopped; A's cards still open`;
  });
  await check("a cold start while it is off", async () => {
    await page.goto(home);
    await page.getByText(/^Desktop B is offline · last seen/).waitFor();
    assert.ok(await card("Beta plan", "Desktop B").isDisabled());
    assert.equal(await page.getByTestId("artifact-snapshot").count(), 0);
    await shot("cold-start-offline");
    return "B's last known cards are there, greyed, without pictures";
  });
  await check("the stored cards hold titles and places only", async () => {
    const { value } = await settings("library-last-seen");
    assert.match(value, /Beta plan/);
    assert.doesNotMatch(value, /Secret|Kept on|excerpt|poster|still/);
    return `${value.length} bytes for ${value.match(/"edited"/g).length} cards`;
  });
  await check("it comes back without a reload", async () => {
    await b.start();
    const ready = Date.now();
    await until("B's cards live", async () => await card("Beta plan", "Desktop B").isEnabled(), 30000);
    await page.getByText(/^Desktop B is offline/).waitFor({ state: "detached" });
    const took = Date.now() - ready;
    await card("Beta plan", "Desktop B").click();
    // Its tab reopens in Source, where Ask left it.
    const source = page.getByRole("textbox", { name: "Markdown source" });
    await until("its text", async () => /Kept on B/.test(await source.inputValue()));
    return `live ${(took / 1000).toFixed(1)} s after B was listening again, and it opens`;
  });
  await check("one unreadable workspace doesn't stop the rest being remembered", async () => {
    const gone = join(b.dir, "Gone");
    await mkdir(join(gone, "artifacts/documents"), { recursive: true });
    await writeFile(join(gone, "artifacts/documents/note.md"), "# Gone note\n");
    await b.cli("workspace", "create", "--isolation", "local", "--path", gone, "--title", "Gone desk");
    await page.goto(home);
    await card("Gone note", "Desktop B").waitFor();
    const stored = async () => (await settings("library-last-seen"))?.value ?? "";
    await until("the note remembered", async () => /Gone note/.test(await stored()));
    await rm(gone, { recursive: true });
    await writeFile(join(b.dir, "Studio/artifacts/documents/later.md"), "# Later plan\n");
    const failed = page.getByText(/^Couldn’t load from Desktop B: Gone \/ Gone desk/);
    await button("Refresh").click();
    await failed.waitFor();
    // An existing cache: the readable workspace updates, the unreadable one keeps its card.
    await until("both remembered", async () => /Later plan/.test(await stored()) && /Gone note/.test(await stored()));
    // A first read, from A's Library and then from B's own.
    for (const at of [a, b]) {
      const { key } = await settings("library-last-seen");
      await page.goto(url + "/manifest.json");
      await page.evaluate((key) => localStorage.removeItem(key), key);
      await page.goto(home.replace(a.serverId, at.serverId));
      await card("Beta plan", "Desktop B").waitFor();
      await until("the readable cards remembered from " + at.label, async () => /Beta plan/.test(await stored()));
    }
    await page.goto(home);
    await failed.waitFor();
    await b.stop();
    await page.getByText(/^Desktop B is offline · last seen/).waitFor();
    for (const title of ["Beta plan", "Later plan"]) assert.ok(await card(title, "Desktop B").isDisabled());
    await shot("one-unreadable-then-offline");
    await b.start();
    return "with a cache and without one, from A's Library and from B's own";
  });
  await check("a computer removed from Paseo is forgotten, and one computer looks like today", async () => {
    await know([a]);
    await page.goto(home);
    await page.getByRole("button", { name: /^Document Alpha plan/ }).waitFor();
    await until("B purged", async () => !/Beta plan|Desktop B/.test((await settings("library-last-seen")).value));
    assert.equal(await page.getByRole("radiogroup", { name: "Computers" }).count(), 0);
    assert.equal(await page.getByText(/on Laptop A/).count(), 0);
    assert.equal(await page.getByPlaceholder("Search artifacts").count(), 1);
    await shot("one-computer");
    return "no filter, no labels, no titles of B's left in this browser";
  });
}

// Holds back B's list of cards, and nothing else, until released.
async function slowdown() {
  let held;
  await page.routeWebSocket((socket) => socket.port === new URL("http://" + b.address).port, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => {
      if (held && String(message).includes("artifacts.gallery")) held.push(() => server.send(message));
      else server.send(message);
    });
  });
  return {
    hold: () => void (held = []),
    release: () => {
      const waiting = held;
      held = undefined;
      for (const send of waiting) send();
      return waiting.length;
    },
  };
}

async function others() {
  const slow = await slowdown();
  await know([a, b]);
  const dialog = page.getByTestId("plugin-execution-approval-allow");
  const line = (name) => page.getByText(`Artifacts isn’t available on ${name} from this app. Allow or update it in Settings, under ${name}’s plugins.`, { exact: true });
  await check("a computer that hasn't allowed Artifacts", async () => {
    // Allow one computer, and dismiss the question about the other.
    await allow(page, 1);
    await page.waitForTimeout(1000);
    await until("the second question", () => dialog.isVisible());
    await page.keyboard.press("Escape");
    await library();
    await line("Desktop B").or(line("Laptop A")).waitFor();
    await page.getByRole("button", { name: /^Document (Alpha|Beta) plan/ }).first().waitFor();
    await shot("not-allowed");
    return `the line shows, and the other computer's ${(await titles()).length} cards work`;
  });
  await check("after Allow in Settings, its cards arrive", async () => {
    // Paseo doesn't ask again once the question was dismissed.
    const declined = (await line("Desktop B").isVisible()) ? b : a;
    await page.goto(`${url}/settings/hosts/${declined.serverId}/plugins/paseo-artifacts`);
    await button("Allow on this device").click();
    await page.goto(home);
    await card("Beta plan", "Desktop B").waitFor();
    await card("Alpha plan", "Laptop A").waitFor();
    assert.equal(await line("Desktop B").or(line("Laptop A")).count(), 0);
    return "both computers listed";
  });
  await check("a slow computer holds up only its own cards", async () => {
    slow.hold();
    await page.goto(home);
    await until("A's cards live", async () => await card("Alpha plan", "Laptop A").isVisible() && await card("Alpha plan", "Laptop A").isEnabled(), 10000);
    assert.ok(await card("Beta plan", "Desktop B").isDisabled(), "B's last known cards wait greyed");
    await page.getByText("Loading artifacts from Desktop B…").waitFor();
    await shot("slow");
    assert.ok(slow.release() > 0, "nothing was held");
    await until("B's cards live", () => card("Beta plan", "Desktop B").isEnabled());
    return "A's cards opened up while B was still being read";
  });
  await check("a computer with an older Artifacts", async () => {
    await b.cli("plugin", "remove", "paseo-artifacts");
    await b.install(previous);
    await allow(page, 1);
    await line("Desktop B").waitFor();
    assert.ok(await card("Beta plan", "Desktop B").isDisabled());
    assert.ok(await card("Alpha plan", "Laptop A").isEnabled());
    await shot("old-artifacts");
    return "the line shows with B's last known cards; A works";
  });
  await check("after its update, without a reload", async () => {
    await b.cli("plugin", "remove", "paseo-artifacts");
    await b.install(process.cwd());
    await allow(page, 1);
    await until("B's cards live", () => card("Beta plan", "Desktop B").isEnabled(), 30000);
    await line("Desktop B").waitFor({ state: "detached" });
    return "B's cards are live again";
  });
  await check("the computer whose Library is open goes off, and comes back", async () => {
    await page.goto(home.replace(a.serverId, b.serverId));
    await until("B's Library", async () => await page.getByRole("button", { name: /^Star Beta plan/ }).isVisible() && await card("Alpha plan", "Laptop A").isEnabled());
    await b.stop();
    await page.getByText(/^Desktop B is offline · last seen/).waitFor();
    assert.ok(await card("Beta plan", "Desktop B").isDisabled());
    assert.equal(await page.getByRole("button", { name: /^(Star|Manage|Quick look) / }).count(), 0);
    assert.ok(await card("Alpha plan", "Laptop A").isEnabled());
    await shot("own-computer-offline");
    await b.start();
    await until("B's cards live", () => card("Beta plan", "Desktop B").isEnabled(), 30000);
    return "B's cards go grey in B's own Library, A's still open, and B's return without a reload";
  });
  await check("a cache from a newer Artifacts is left alone", async () => {
    const { key, value } = await settings("library-last-seen");
    const doc = JSON.parse(value);
    assert.equal(typeof doc.version, "number", "stored as " + value.slice(0, 120));
    const newer = JSON.stringify({ ...doc, version: doc.version + 1 });
    await page.evaluate(([key, value]) => localStorage.setItem(key, value), [key, newer]);
    await page.goto(home);
    await until("both live", async () => await card("Beta plan", "Desktop B").isVisible() && await card("Beta plan", "Desktop B").isEnabled());
    await page.waitForTimeout(1500);
    assert.equal((await settings("library-last-seen")).value, newer);
    await b.stop();
    await page.getByText(/^Desktop B is offline/).waitFor();
    assert.equal(await card("Beta plan", "Desktop B").count(), 0);
    assert.ok(await card("Alpha plan", "Laptop A").isEnabled());
    assert.equal((await settings("library-last-seen")).value, newer);
    return "live cards only, and the stored document didn't change";
  });
}

let previous;
let home;
try {
  await Promise.all([
    studio(a, [["packing.md", "Packing list", 1_790_000_000], ["alpha.md", "Alpha plan", 1_790_000_200]]),
    studio(b, [["packing.md", "Packing list", 1_790_000_100], ["beta.md", "Beta plan", 1_790_000_300]]),
  ]);
  b.workspace = JSON.parse(await b.cli("workspace", "ls", "--json"))[0].workspaceId;
  previous = join(root, "old", "paseo-artifacts");
  if (unavailable) {
    await mkdir(previous, { recursive: true });
    const tar = join(root, "old.tar");
    execFileSync("git", ["archive", "-o", tar, old]);
    execFileSync("tar", ["-xf", tar, "-C", previous]);
    await symlink(resolve("node_modules"), join(previous, "node_modules"));
  }
  await Promise.all([a, b].map((host) => host.install(process.cwd())));
  await page.goto(url);
  home = `${url}/h/${a.serverId}/plugin/paseo-artifacts/surface/artifacts-library`;
  await (unavailable ? others() : browse());
  finish();
} finally {
  await close();
}
