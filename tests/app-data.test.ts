import { home } from "./home";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, test } from "node:test";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { chromium, type Browser } from "playwright-core";
import { dataBridge, liveBoard } from "../client/board-data";
import { interactiveDocument } from "../client/frame";
import { checkApp } from "../server/app";
import { appRuntime } from "../server/app-runtime";
import { registerBoardData } from "../server/board-data";
import { confirmDelete, prepareDelete } from "../server/delete";
import { gallery } from "../server/gallery";
import { continueIn, readArchive } from "../server/library";
import { loadPoster, storePoster } from "../server/posters";
import { archive, archived } from "../server/revisions";
import { initialize, publish } from "../server/store";
import { appPage } from "../shared/app-runtime";
import { boardData, type DataReply } from "../shared/board-data";
import { formatSchema, type ArchiveItem } from "../shared/library";

const project = "lists";
const list = `import { useState } from "react";
import { useBoardData } from "artifacts";
type Item = { text: string; done: boolean };
function Count() {
  const [items] = useBoardData<Item[]>("items", []);
  return <b>{items.length} items</b>;
}
export default function App() {
  const [items, setItems, status] = useBoardData<Item[]>("items", []);
  const [text, setText] = useState("");
  const add = (text: string) => setItems((all) => [...all, { text, done: false }]);
  return (
    <main data-art-id="app">
      {status.message && <p role="alert">{status.message}</p>}
      <i>{status.state}</i> <Count />
      <input aria-label="New item" value={text} onChange={(e) => setText(e.target.value)} />
      <button onClick={() => add(text)}>Add</button>
      <button onClick={() => { add("Two"); add("Three"); }}>Add two</button>
      <button onClick={() => setItems([...items, { text: "Plain", done: false }])}>Add plainly</button>
      <button onClick={() => setItems(undefined)}>Clear</button>
      <button onClick={() => setItems(new Set())}>Save a Set</button>
      <ul>{items.map((item, i) => <li key={i}><label><input type="checkbox" checked={item.done}
        onChange={() => setItems((all) => all.map((x, j) => j === i ? { ...x, done: !x.done } : x))} />{item.text}</label></li>)}</ul>
    </main>
  );
}
`;

let chrome: Promise<Browser | null> | undefined;
const browser = () =>
  (chrome ??= chromium.launch({ channel: "chrome" }).catch((error) => {
    if (/is not found/.test(error.message)) return null;
    throw error;
  }));
after(async () => (await chrome)?.close());

async function saved() {
  const root = await mkdtemp(join(home, "list-"));
  const key = await initialize(root, "Packing", project);
  const screen = { id: "list", title: "Packing", width: 800, height: 600, mode: "component" as const };
  const { sourceRevision } = await publish(root, key, list, "Packing", screen, undefined, project);
  const [{ artifactId }] = await gallery(root, project);
  const source = { root, project, type: formatSchema.enum.design, key, artifactId: artifactId! };
  return { root, key, sourceRevision: sourceRevision!, source, file: join(root, "artifacts/designs", key, "state.json") };
}
type Input = { source: { workspaceId: string; key: string } | { archive: ArchiveItem }; board: string; request: unknown };
// The real handler, over one workspace.
function server(root: string) {
  let handler!: (input: unknown, context: unknown) => Promise<unknown>;
  registerBoardData({ handle: (_: unknown, fn: typeof handler) => void (handler = fn) } as unknown as PluginServerContext);
  const ref = { refresh: async () => true, directory: root, projectId: project, current: () => ({}) };
  return async (input: Input): Promise<DataReply> =>
    boardData.output.parse(await handler(boardData.input.parse(input), { paseo: { workspaces: { ref: () => ref } } }));
}
// Opens the App as the studio does: the real runtime, page script and host side.
async function open(app: Awaited<ReturnType<typeof saved>>, call: (input: Input) => Promise<DataReply>) {
  const { code } = await checkApp(list);
  const page = await (await browser())!.newPage();
  const address = { hostId: "h", workspaceId: "w", key: app.key, board: "list" };
  let stills = 0;
  const live = liveBoard({ remembers: true, sourceRevision: app.sourceRevision }, address, {
    call,
    async save({ html, width, height, state, sourceRevision }) {
      await storePoster(app.root, app.key, "list", sourceRevision, { html, width, height }, state);
      stills++;
    },
    changed() {},
  });
  await page.route("http://app.test/", (route) => route.fulfill({ contentType: "text/html", body: "<body></body>" }));
  await page.goto("http://app.test/");
  await page.exposeFunction("toHost", (message: unknown) =>
    live.receive(message, true, (reply) =>
      void page.evaluate(`document.querySelector("iframe").contentWindow.postMessage(${JSON.stringify(reply)}, "*")`)));
  const html = interactiveDocument(dataBridge + appPage(appRuntime().text, code!), live.instance);
  await page.evaluate(`{
    addEventListener("message", ({ data }) => toHost(data));
    const frame = document.createElement("iframe");
    frame.sandbox.add("allow-scripts");
    frame.srcdoc = ${JSON.stringify(html)};
    frame.style.cssText = "width:800px;height:600px";
    document.body.append(frame);
  }`);
  const frame = page.frameLocator("iframe");
  const press = (name: string) => frame.getByRole("button", { name, exact: true }).click();
  return {
    press,
    alert: frame.getByRole("alert"),
    state: (name: string) => frame.locator("i", { hasText: name }).waitFor(),
    items: () => frame.getByRole("listitem").allInnerTexts(),
    count: (n: number) => frame.getByText(`${n} items`, { exact: true }).waitFor(),
    tick: (name: string) => frame.getByLabel(name, { exact: true }).click(),
    ticked: (name: string) => frame.getByLabel(name, { exact: true }).isChecked(),
    async add(text: string) {
      await frame.getByLabel("New item").fill(text);
      await press("Add");
    },
    async still(from = 0) {
      while (stills <= from) await page.waitForTimeout(50);
      return stills;
    },
    close: () => page.close(),
  };
}

test("an App keeps what a person enters, and its still shows it", async (t) => {
  if (!(await browser())) return t.skip("needs Google Chrome");
  const app = await saved();
  const { file, root, key } = app;
  const call = server(root);
  const first = await open(app, call);
  await first.state("saved");
  assert.deepEqual(await first.items(), []);
  await first.add("One");
  // Both changes start from the newest value, and every component shows it.
  await first.press("Add two");
  await first.count(3);
  await first.tick("Two");
  await first.state("saved");
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")).data.items.map((i: { done: boolean }) => i.done), [false, true, false]);
  await first.close();

  const again = await open(app, call);
  await again.count(3);
  assert.deepEqual([await again.items(), await again.ticked("Two"), await again.ticked("One")], [["One", "Two", "Three"], true, false]);
  await again.still();
  assert.match((await loadPoster(root, key, "list"))!.html, /3 items[^]*Three/);
  // Changed elsewhere, so the still is out of date.
  const text = await readFile(file, "utf8");
  await writeFile(file, text.replace("Three", "Four"));
  assert.equal(await loadPoster(root, key, "list"), null);
  await writeFile(file, text);
  await again.press("Clear");
  await again.count(0);
  await again.state("saved");
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")).data, {});
  await again.close();
});

test("an archived App reads its data and shows why it can't save, and Delete and Continue in… take the data", async (t) => {
  if (!(await browser())) return t.skip("needs Google Chrome");
  const app = await saved();
  const call = server(app.root);
  const first = await open(app, call);
  await first.state("saved");
  const stills = await first.still();
  await first.add("Passport");
  await first.count(1);
  await first.still(stills);
  await first.close();
  await archive(project, app.root, "Old");
  const item = (await archived(project)).find((a) => a.artifactId === app.source.artifactId)!;
  // No screen runs an archived App yet, so this stands in for one.
  const old = await open(app, ({ board, request }) => call({ source: { archive: item }, board, request }));
  await old.count(1);
  assert.deepEqual(await old.items(), ["Passport"]);
  assert.equal(await old.alert.count(), 0);
  await old.add("Towel");
  await old.alert.waitFor();
  assert.equal(await old.alert.innerText(), "This copy is read-only. Choose Continue in… to save changes.");
  // What was typed stays on screen, but nothing was written.
  assert.deepEqual(await old.items(), ["Passport", "Towel"]);
  await old.close();
  const kept = await call({ source: { archive: item }, board: "list", request: { op: "get", key: "items" } });
  assert.match((kept as { value: string }).value, /Passport/);
  assert.doesNotMatch((kept as { value: string }).value, /Towel/);
  assert.match((await readArchive(item, 0)).capture!.html, /1 items[^]*Passport/);

  const next = await mkdtemp(join(home, "next-"));
  const { key } = await continueIn({ archive: item }, { root: next, project }, async () => false);
  const [copy] = await gallery(next, project);
  const state = join(next, "artifacts/designs", key, "state.json");
  assert.match(await readFile(state, "utf8"), /Passport/);
  const source = { ...app.source, root: next, key, artifactId: copy.artifactId! };
  await confirmDelete(await prepareDelete(source), true, async () => true);
  await assert.rejects(readFile(state, "utf8"), { code: "ENOENT" });
});

test("changes made before the saved data loads never replace it", async (t) => {
  if (!(await browser())) return t.skip("needs Google Chrome");
  const app = await saved();
  const call = server(app.root);
  const write = (text: string) =>
    call({ source: { workspaceId: "w", key: app.key }, board: "list", request: { op: "set", key: "items", value: JSON.stringify([{ text, done: false }]) } });
  await write("Old");
  let offline = true;
  const page = await open(app, async (input) => {
    if (offline) throw Error("connect ECONNREFUSED");
    return call(input);
  });
  await page.alert.waitFor();
  assert.match(await page.alert.innerText(), /isn’t available right now/);
  await page.add("New");
  assert.deepEqual(await page.items(), ["New"]);
  await page.alert.waitFor();
  offline = false;
  await page.press("Add two");
  await page.count(4);
  await page.state("saved");
  assert.deepEqual(await page.items(), ["Old", "New", "Two", "Three"]);
  await page.close();

  offline = true;
  await write("Kept");
  const plain = await open(app, async (input) => {
    if (offline) throw Error("connect ECONNREFUSED");
    return call(input);
  });
  await plain.alert.waitFor();
  offline = false;
  await plain.press("Add plainly");
  await plain.alert.getByText("Make it again").waitFor();
  assert.deepEqual(await plain.items(), ["Kept"]);
  await plain.press("Add plainly");
  await plain.count(2);
  await plain.state("saved");
  // A Set would come back as {}, so it stops here and the list stays.
  await plain.press("Save a Set");
  await plain.count(2);
  await plain.close();
});

test("an App can import useBoardData only from artifacts", async () => {
  const using = (line: string) => checkApp(`${line}\nexport default function App() { const [n] = useBoardData("n", 0); return <p>{n}</p>; }`);
  assert.ok((await using('import { useBoardData } from "artifacts";')).code);
  assert.match((await using('import { useBoardData } from "react";')).problem!, /^Line \d+ uses useBoardData, which react doesn't export/);
  assert.match((await using("")).problem!, /^Not defined: useBoardData/);
  assert.match((await checkApp('import { store } from "artifacts";\nexport default () => <p>{store}</p>;')).problem!, /uses store, which artifacts doesn't export. It exports: useBoardData\./);
});
