import { home } from "./home";
import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { manifestSchema } from "../shared/design";
import { displayFormat, formatSchema } from "../shared/library";
import { newerMessage } from "../shared/storage";
import { appLimit } from "../server/app";
import type { BoardPatch } from "../server/board-patch";
import { confirmDelete, prepareDelete } from "../server/delete";
import { listDesigns } from "../server/designs";
import { browse } from "../server/gallery-marks";
import { searchWorkspace } from "../server/gallery-search";
import { continueIn, readArchive } from "../server/library";
import { archive, archived } from "../server/revisions";
import { storedFile, NewerArtifacts } from "../server/storage-format";
import { edit, initialize, preview, publish, sourceRevision } from "../server/store";

const app = (title: string) => `import { useState } from "react";
import { Bar, BarChart } from "recharts";
export default function App() {
  const [n] = useState(1);
  return <main data-art-id="app"><h1>${title}</h1><BarChart data={[{ n }]}><Bar dataKey="n" /></BarChart></main>;
}
`;
const screen = { id: "sales", title: "Sales", width: 1000, height: 700, mode: "component" as const };
const page = '<html><body><h1 data-art-id="name">Hello</h1></body></html>';
const json = async (path: string) => JSON.parse(await readFile(path, "utf8"));

async function saved(first = app("First")) {
  const root = await mkdtemp(join(home, "app-"));
  const key = await initialize(root, "Sales");
  await publish(root, key, first, "Sales", screen);
  const dir = join(root, "artifacts/designs", key);
  const manifest = join(dir, "design.json");
  const { artifactId } = await json(manifest);
  const log = join(home, "plugin-data/paseo-artifacts", sourceRevision(root), artifactId, "log.json");
  return { root, key, dir, manifest, log, artifactId };
}

test("an App saves its source beside a version 2 manifest", async () => {
  const { root, dir, key, manifest, log } = await saved();
  // The unused HTML placeholder would otherwise block Delete.
  assert.deepEqual((await readdir(dir)).sort(), ["design.json", "sales.tsx"]);
  assert.equal(await readFile(join(dir, "sales.tsx"), "utf8"), app("First"));
  const data = await json(manifest);
  assert.equal(data.version, 2);
  assert.deepEqual([data.boards[0].mode, data.boards[0].file], ["component", "sales.tsx"]);
  assert.equal((await json(log)).version, 2);
  const view = await preview(root, key);
  assert.equal(view.boards[0].html, null);
  assert.equal(view.boards[0].sourceRevision, sourceRevision(app("First")));
  assert.equal(view.changeSource, "agent");
});

test("a design without an App keeps writing version 1", async () => {
  const root = await mkdtemp(join(home, "plain-"));
  const key = await initialize(root, "Trip");
  await publish(root, key, page, "Trip", { ...screen, mode: undefined });
  const manifest = join(root, "artifacts/designs", key, "design.json");
  assert.equal((await json(manifest)).version, 1);
  await publish(root, key, app("Added"), undefined, { ...screen, id: "app" });
  assert.equal((await json(manifest)).version, 2);
});

test("the v0.1.0 reader refuses a design holding an App and names it", async () => {
  // v0.1.0 read design.json with this call: no version 2 at all.
  const old = storedFile(manifestSchema);
  const raw = await readFile((await saved()).manifest, "utf8");
  assert.throws(
    () => old.read(raw),
    (error) => error instanceof NewerArtifacts && error.message === newerMessage && error.label === "Sales",
  );
  // The frozen v0.1.0 design gains an App: refused from then on, never before.
  const root = await mkdtemp(join(home, "frozen-"));
  await cp("fixtures/v0.1.0/workspace", root, { recursive: true });
  const file = join(root, "artifacts/designs/map/design.json");
  assert.ok(old.read(await readFile(file, "utf8")));
  await publish(root, "map", app("Fares"), undefined, screen);
  const next = await readFile(file, "utf8");
  assert.throws(() => old.read(next), NewerArtifacts);
});

test("version 2 without an App is still a newer Artifacts", async () => {
  const { root, key, manifest } = await saved();
  const data = await json(manifest);
  data.boards = [{ id: "sales", file: "sales.html", width: 1000, height: 700 }];
  await writeFile(manifest, JSON.stringify(data));
  await assert.rejects(preview(root, key), NewerArtifacts);
});

const refusals: [string, string, RegExp][] = [
  ["a syntax error", "export default function App() {\n  const x = ;\n  return null;\n}", /line 2, column 13/],
  ["an error only the browser's parser sees", "export default function App() {\n  const a = 1;\n  const a = 2;\n  return null;\n}", /line 3.*already been declared/],
  ["another package", 'import { useState } from "react";\nimport { scaleLinear } from "d3";\nexport default () => <p>{scaleLinear()}{useState(1)}</p>;', /line 2.*"d3".*only react and recharts/i],
  ["a stylesheet", 'import "./app.css";\nexport default () => <p />;', /line 1.*"\.\/app\.css"/i],
  ["a dynamic import", 'export default () => <p onClick={() => import("lodash")} />;', /"lodash"/],
  ["a computed import", "const name = 'd3';\nconst d3 = require(name);\nexport default () => <p>{d3}</p>;", /line 2/i],
  ["no default export", "export function App() { return <p />; }", /default export/],
  ["source over the limit", app("x".repeat(appLimit)), /100,000 characters/],
];
for (const [name, source, message] of refusals)
  test(`${name} is refused and the working App stays`, async () => {
    const { root, key, dir, log } = await saved();
    const files = ["design.json", "sales.tsx"].map((file) => join(dir, file)).concat(log);
    const before = await Promise.all(files.map((file) => readFile(file, "utf8")));
    const base = sourceRevision(app("First"));
    await assert.rejects(publish(root, key, source, undefined, screen, base), message);
    await assert.rejects(publish(root, key, source, undefined, { ...screen, id: "new" }), message);
    assert.deepEqual(await Promise.all(files.map((file) => readFile(file, "utf8"))), before);
    assert.deepEqual((await readdir(dir)).sort(), ["design.json", "sales.tsx"]);
  });

test("text that looks like code, and type-only imports, are fine", async () => {
  await saved(`import type { Style } from "csstype";
    import * as React from "react";
    const code = "import x from 'lodash'; require('fs')";
    // import nothing from "d3"
    const App = ({ style }: { style?: Style }) => <pre style={style}>{code} require('os') {\`require("vm")\`}</pre>;
    export { App as default };`);
});

test("a patch replaces exact text that matches once, and Undo and Redo follow it", async () => {
  const { root, key, dir, manifest } = await saved();
  const file = join(dir, "sales.tsx");
  const patch = (ops: BoardPatch["ops"]) =>
    preview(root, key).then((view) =>
      publish(root, key, { design: key, id: "sales", baseRevision: view.boards[0].sourceRevision!, ops },
        undefined, undefined, undefined, root, undefined, "turn"));
  await assert.rejects(patch([{ find: "Missing", replace: "x" }]), /no match/);
  await assert.rejects(patch([{ find: "BarChart", replace: "x" }]), /more than once/);
  await assert.rejects(patch([{ element: "app", outerHTML: "<p/>" }]), /find and replace/);
  await assert.rejects(patch([{ find: "return <main", replace: "return <" }]), /line 5/);
  assert.equal(await readFile(file, "utf8"), app("First"));
  await patch([{ find: "First", replace: "Second" }]);
  assert.equal(await readFile(file, "utf8"), app("Second"));
  await edit(root, key, (await preview(root, key)).revision, { kind: "undo" });
  assert.equal(await readFile(file, "utf8"), app("First"));
  assert.equal((await json(manifest)).version, 2);
  await edit(root, key, (await preview(root, key)).revision, { kind: "redo" });
  assert.equal(await readFile(file, "utf8"), app("Second"));
});

test("an App broken on disk can still be patched back to health", async () => {
  const { root, key, dir } = await saved();
  const broken = app("First").replace("</main>", "");
  await writeFile(join(dir, "sales.tsx"), broken);
  assert.match((await preview(root, key)).boards[0].error!, /^Syntax error at line 5/);
  await publish(root, key, { design: key, id: "sales", baseRevision: sourceRevision(broken), ops: [{ find: "</BarChart>", replace: "</BarChart></main>" }] });
  assert.equal(await readFile(join(dir, "sales.tsx"), "utf8"), app("First"));
});

test("a screen can't switch between HTML and an App, and slides can't be Apps", async () => {
  const { root, key } = await saved();
  await assert.rejects(
    publish(root, key, page, undefined, { ...screen, mode: undefined }, sourceRevision(app("First"))),
    /new screen\.id/,
  );
  const deck = await initialize(root, "Deck", root, undefined, "deck");
  await assert.rejects(publish(root, deck, app("Slide"), "Deck", { ...screen, width: 1920, height: 1080 }), /Slides/);
});

test("element edits from the studio never reach an App's source", async () => {
  const { root, key } = await saved();
  const { revision } = await preview(root, key);
  await assert.rejects(edit(root, key, revision, { kind: "text", board: "sales", element: "app", text: "x" }));
});

test("archive, search, Continue and Delete handle an App without showing its source as a page", async () => {
  const { root, key, dir, artifactId } = await saved();
  const card = (await browse(root, root)).find((item) => item.key === key)!;
  assert.deepEqual([card.interactive, card.app, displayFormat(card)], [true, true, "app"]);
  assert.equal(displayFormat((await listDesigns(root)).find((item) => item.key === key)!), "app");
  assert.deepEqual((await searchWorkspace(root, root, "usestate")).filter((hit) => hit.artifactId === artifactId), []);
  await archive(root, root, "Studio");
  const [item] = await archived(root);
  assert.deepEqual([item.title, item.damage, displayFormat(item)], ["Sales", undefined, "app"]);
  assert.equal((await readArchive(item, 0)).capture, null);
  const dest = await mkdtemp(join(home, "dest-"));
  const copy = await continueIn({ archive: item }, { root: dest, project: dest }, async () => true);
  assert.equal(await readFile(join(dest, "artifacts/designs", copy.key, "sales.tsx"), "utf8"), app("First"));
  const ticket = await prepareDelete({ root, project: root, type: formatSchema.enum.design, key, artifactId });
  await confirmDelete(ticket, true, async () => false);
  await assert.rejects(readdir(dir), { code: "ENOENT" });
});
