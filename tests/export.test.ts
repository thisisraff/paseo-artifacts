import { home } from "./home";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { strFromU8, unzipSync } from "fflate";
import type { PluginRpcContract } from "@getpaseo/plugin";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import contribute from "../index.server";
import { exportSlug } from "../server/files";
import { wordPath } from "../shared/document";

const source = [
  "# Day in Lisbon",
  "## Arrival",
  "A **bold** *start* with [a link](https://example.org/?a=1&b=2).",
  "3. Pack\n   - Map\n   - Charger\n4. Leave",
  "> Meet at the station",
  "Use `ticket`.",
  "```js\nlet count = 2;\nalert(count);\n```",
  "| Stop | Time |\n| --- | ---: |\n| Museum | 15:00 |",
  "![View](photos/view%201.png)",
].join("\n\n");
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
  "base64",
);

async function setup(t: TestContext, markdown = source) {
  const root = await mkdtemp(join(tmpdir(), "word-export-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, "artifacts/documents"),
    key = "Notes.md";
  await mkdir(join(dir, "photos"), { recursive: true });
  const path = join(dir, key),
    output = join(dir, exportSlug(markdown.match(/^# (.+)$/m)?.[1] ?? "Notes") + ".docx");
  await writeFile(path, markdown);
  await writeFile(join(dir, "photos/view 1.png"), png);
  const handlers: Record<string, Function> = {};
  const paseo = { workspaces: { ref: () => ({ directory: root, refresh: async () => true }) } };
  const dispose = contribute({
    addHook: () => () => {},
    handle(contract: PluginRpcContract, handler: Function) {
      handlers[contract.name] = async (args: object) =>
        contract.output.parse(
          await handler(contract.input.parse({ workspaceId: "studio", ...args }), { paseo }),
        );
    },
  } as unknown as PluginServerContext);
  t.after(() => {
    dispose();
  });
  const read = () => handlers["artifacts.document"]({ key });
  const doc = await read();
  const run = (base = doc.revision, pictures?: object[]) =>
    handlers["artifacts.document.export"]({ key, base, pictures });
  return { dir, root, path, output, key, handlers, doc, read, run };
}
async function history() {
  const names = (await readdir(home, { recursive: true, withFileTypes: true })).filter((e) =>
    e.isFile(),
  );
  const hash = createHash("sha256");
  // The export record names files an artifact wrote; it isn't history.
  for (const file of names.filter((e) => e.name !== "exports.json").map((e) => join(e.parentPath, e.name)).sort())
    hash.update(file).update(await readFile(file));
  return hash.digest("hex");
}
test("only Export writes Word, repeatably, leaving the document, listing and history untouched", async (t) => {
  const { doc, path, output, run, read, handlers, key } = await setup(t);
  const before = await history();
  await assert.rejects(readFile(output), { code: "ENOENT" });
  assert.deepEqual(await run(), { status: "exported", file: "day-in-lisbon.docx", warnings: [] });
  const original = await readFile(output);
  assert.equal(original.slice(0, 2).toString(), "PK");
  // Exports are for sharing, so others may read them.
  assert.equal((await stat(output)).mode & 0o777, 0o644 & ~process.umask());
  await writeFile(output, "edited externally");
  assert.deepEqual(await read(), doc);
  assert.equal((await run()).status, "exported");
  assert.deepEqual(await readFile(output), original);
  await rm(output);
  assert.deepEqual(await read(), doc);
  assert.equal((await run()).status, "exported");
  assert.deepEqual(await readFile(output), original);
  assert.equal(await readFile(path, "utf8"), source);
  assert.equal(await history(), before);
  assert.equal((await handlers["artifacts.list"]({})).length, 1);
  const saved = await handlers["artifacts.document.save"]({
    key,
    base: doc.revision,
    markdown: "# Lisbon again",
  });
  assert.equal(saved.status, "saved");
  assert.deepEqual(await readFile(output), original);
  assert.equal((await run()).status, "failed");
  // A renamed document exports under its new title and leaves the old file.
  assert.deepEqual(await run(saved.revision), { status: "exported", file: "lisbon-again.docx", warnings: [] });
  assert.deepEqual(await readFile(output), original);
});
test("an unsafe destination leaves source and linked target untouched and retry succeeds", async (t) => {
  const { dir, output, path, run, root, handlers, doc } = await setup(t);
  const other = join(root, "other");
  await writeFile(other, "keep");
  // The document's own recorded export becomes a link.
  assert.equal((await run()).status, "exported");
  await rm(output);
  await symlink(other, output);
  const failed = await run();
  assert.equal(failed.status, "failed");
  assert.match(failed.message, /link|regular file/i);
  assert.ok(!JSON.stringify(failed).includes(root));
  assert.equal(await readFile(other, "utf8"), "keep");
  assert.equal(await readFile(path, "utf8"), source);
  await rm(output);
  await mkdir(output);
  assert.equal((await run()).status, "failed");
  await rm(output, { recursive: true });
  assert.equal((await run()).status, "exported");
  await assert.rejects(
    handlers["artifacts.document.export"]({ key: "../bad.md", base: doc.revision }),
  );
  assert.deepEqual((await readdir(dir)).sort(), ["Notes.md", "day-in-lisbon.docx", "photos"]);
});
test("unsupported content and unsafe image references produce visible warnings", async (t) => {
  const { root, dir, run, output } = await setup(
    t,
    "# Heading\n\n<div>Custom</div>\n\n![Remote](https://example.org/image.png) ![Outside](../../secret.png) ![Link](link.png) ![Lost](missing.png)",
  );
  await writeFile(join(root, "secret.png"), png);
  await symlink(join(root, "secret.png"), join(dir, "link.png"));
  const result = await run();
  assert.equal(result.status, "exported");
  assert.match(result.warnings.join(" "), /HTML/);
  assert.match(result.warnings.join(" "), /image/i);
  assert.ok(!JSON.stringify(result).includes(root));
  assert.ok(
    !Object.keys(unzipSync(await readFile(output))).some((k) => k.startsWith("word/media/")),
  );
});

test("text, headings, lists and rules right after a table get normal spacing above", async (t) => {
  const table = "| Stop |\n| --- |\n| Museum |";
  const { run, output } = await setup(
    t,
    ["Before", table, "After", "Later", table, "## Next", table, "- Item", table, "---", "End"].join("\n\n"),
  );
  assert.equal((await run()).status, "exported");
  const xml = strFromU8(unzipSync(await readFile(output))["word/document.xml"]);
  const after = xml.split("</w:tbl>").slice(1).map((part) => part.slice(0, part.indexOf("</w:pPr>")));
  assert.equal(after.length, 4);
  for (const paragraph of after) assert.match(paragraph, /<w:spacing [^>]*w:before="140"/);
  assert.equal(xml.match(/w:before="140"/g)?.length, 4, "other paragraphs keep their spacing");
});
test("tables in a row stay separate, also in lists and quotes, with the usual space between them", async (t) => {
  const table = "| Stop |\n| --- |\n| Museum |";
  const inside = (prefix: string, first: string) =>
    [first, "", ...[table, "", table].join("\n").split("\n").map((line) => prefix + line)].join("\n");
  const { run, output } = await setup(
    t,
    [table, table, table, "Text", inside("  ", "- Item"), "Text", inside("> ", "> Quote\n>"), "Text", table, "End"].join("\n\n"),
  );
  assert.equal((await run()).status, "exported");
  const xml = strFromU8(unzipSync(await readFile(output))["word/document.xml"]);
  assert.equal(xml.match(/<w:tbl>/g)?.length, 8);
  // Word joins tables with nothing between them into one.
  assert.doesNotMatch(xml, /<\/w:tbl><w:tbl>/);
  const separators = xml.match(/<\/w:tbl><w:p>(?:(?!<w:t[ >]).)*?<\/w:p><w:tbl>/g) ?? [];
  assert.equal(separators.length, 4, "only between tables");
  for (const separator of separators)
    assert.match(separator, /<w:spacing w:after="0" w:before="0" w:line="140" w:lineRule="exact"\/>/);
});
test("Word embeds the supplied picture of each Mermaid and SVG block, and nothing is left as code", async (t) => {
  const { run, output } = await setup(
    t,
    "# Flow\n\n- Step\n\n  ```Mermaid\n  graph TD; A-->B\n  ```\n\n```svg\n<svg viewBox='0 0 8 8'><title>Red &amp; round</title></svg>\n```",
  );
  const data = png.toString("base64");
  const { warnings } = await run(undefined, [
    { source: "graph TD; A-->B", png: data, width: 300 },
    { source: "<svg viewBox='0 0 8 8'><title>Red &amp; round</title></svg>", png: data, width: 40 },
  ]);
  assert.deepEqual(warnings, []);
  const parts = unzipSync(await readFile(output));
  const xml = strFromU8(parts["word/document.xml"]);
  assert.equal(xml.match(/<w:drawing>/g)?.length, 2);
  // 300 and 40 px in English Metric Units, whatever the PNG's own resolution.
  assert.match(xml, /<wp:extent cx="2857500" cy="2857500"\/>/);
  assert.match(xml, /<wp:extent cx="381000" cy="381000"\/>/);
  assert.match(xml, /descr="Red &amp; round"/);
  assert.doesNotMatch(xml, /graph TD|viewBox/);
});

test("a diagram or SVG without a usable picture stays as code with a note, and other code gets none", async (t) => {
  const note = "Some diagrams or SVG pictures couldn’t be drawn. Their source is shown as code.";
  const { run, output } = await setup(t, "# Flow\n\n- Step\n\n  ```Mermaid\n  graph TD; A-->B\n  ```");
  for (const pictures of [
    undefined,
    [{ source: "another", png: png.toString("base64"), width: 9 }],
    [{ source: "graph TD; A-->B", png: Buffer.from("<svg/>").toString("base64"), width: 9 }],
  ]) {
    assert.deepEqual((await run(undefined, pictures)).warnings, [note]);
    assert.match(strFromU8(unzipSync(await readFile(output))["word/document.xml"]), /graph TD; A--&gt;B/);
  }
  const plain = await setup(t, "# Plain\n\n```js\nconst mermaid = 1;\n```");
  assert.deepEqual((await plain.run()).warnings, []);
});

test("Word uses native document structure, stable relationships and embedded image bytes", async (t) => {
  const { run, output } = await setup(
    t,
    source + "\n\n- [ ] Raincoat\n- [x] Passport\n\nA &amp; B [second](mailto:crew@example.org)",
  );
  assert.deepEqual((await run()).warnings, []);
  const parts = unzipSync(await readFile(output));
  const xml = strFromU8(parts["word/document.xml"]);
  const rels = strFromU8(parts["word/_rels/document.xml.rels"]);
  const numbers = strFromU8(parts["word/numbering.xml"]);
  const metadata = strFromU8(parts["docProps/core.xml"]);
  assert.equal(metadata.match(/2000-01-01T00:00:00Z/g)?.length, 2);
  assert.match(xml, /w:pStyle w:val="Heading1"/);
  assert.match(xml, /w:pStyle w:val="Heading2"/);
  assert.match(xml, /<w:b\/>.*?bold/);
  assert.match(xml, /<w:i\/>.*?start/);
  assert.match(xml, /w:pBdr><w:left/);
  assert.match(xml, /w:ascii="Consolas"/);
  assert.match(xml, /let count = 2;.*?<w:br\/>.*?alert\(count\);/);
  assert.match(xml, /w:ilvl w:val="1"/);
  assert.match(numbers, /<w:start w:val="3"\/><w:numFmt w:val="decimal"/);
  assert.match(numbers, /<w:numFmt w:val="bullet"/);
  assert.match(xml, /☒ .*Passport/);
  assert.match(xml, /☐ .*Raincoat/);
  assert.match(xml, /A &amp; B/);
  assert.match(xml, /w:tbl>.*Museum.*15:00/);
  assert.equal(xml.match(/<w:tblHeader/g)?.length, 1);
  assert.match(xml, /w:drawing/);
  assert.deepEqual(Buffer.from(parts["word/media/image1.png"]), png);
  assert.match(rels, /Id="rIdLink1"[^>]+Target="https:\/\/example.org\/\?a=1&amp;b=2"/);
  assert.match(rels, /Id="rIdLink2"[^>]+Target="mailto:crew@example.org"/);
  assert.match(xml, /w:hyperlink[^>]+r:id="rIdLink1"/);
  assert.match(xml, /w:hyperlink[^>]+r:id="rIdLink2"/);
});

test("unsupported math, footnotes and raw HTML remain visible with a warning", async (t) => {
  const { run, output } = await setup(
    t,
    "# Trip\n\n$$\nx+2\n$$\n\nNotes[^a]\n\n[^a]: More\n\n<aside>Warning</aside>",
  );
  const { warnings } = await run();
  for (const reason of [/math/i, /footnote/i, /HTML/]) assert.match(warnings.join(" "), reason);
  const xml = strFromU8(unzipSync(await readFile(output))["word/document.xml"]);
  assert.match(xml, /x\+2/);
  assert.match(xml, /\[\^a\]: More/);
  assert.match(xml, /&lt;aside&gt;Warning/);
});

test("monetary amounts are plain text and unsupported control characters are reported", async (t) => {
  const { run, output, path, read } = await setup(t, "# Budget\n\nOnly $10 and $15 today.");
  assert.deepEqual((await run()).warnings, []);
  const before = await readFile(output);
  await writeFile(path, "# Budget\n\nA\u0007B");
  const result = await run((await read()).revision);
  assert.match(result.warnings.join(" "), /control character/i);
  assert.notDeepEqual(await readFile(output), before);
});

test("#7: Word export is named after the title, short, and never replaces another document's export", async (t) => {
  const long = "# Day in Lisbon: old town, river & the best pastéis de nata on the hill\n\nText";
  const { dir, run, handlers } = await setup(t, long);
  assert.equal((await run()).file, "day-in-lisbon-old-town-river-the-best.docx");
  const exportDoc = async (key: string) =>
    handlers["artifacts.document.export"]({ key, base: (await handlers["artifacts.document"]({ key })).revision });
  // The later document sorts first by key and used to take the earlier one's name.
  await writeFile(join(dir, "zz-trip.md"), "# Trip notes\n\nA");
  await writeFile(join(dir, "aa-trip.md"), "# Trip notes\n\nB");
  assert.equal((await exportDoc("zz-trip.md")).file, "trip-notes.docx");
  await writeFile(join(dir, "trip-notes.docx"), "the user's Word edits");
  assert.equal((await exportDoc("aa-trip.md")).file, "trip-notes-2.docx");
  assert.equal(await readFile(join(dir, "trip-notes.docx"), "utf8"), "the user's Word edits");
  assert.equal((await exportDoc("zz-trip.md")).file, "trip-notes.docx", "an artifact keeps the name it wrote");
  // After a rename, the next export takes the new title and leaves the old file.
  const earlier = await readFile(join(dir, "trip-notes-2.docx"));
  await writeFile(join(dir, "aa-trip.md"), "# Trip diary\n\nB");
  assert.equal((await exportDoc("aa-trip.md")).file, "trip-diary.docx");
  assert.deepEqual(await readFile(join(dir, "trip-notes-2.docx")), earlier);
  // A file the user put there with the plain name is never replaced.
  await writeFile(join(dir, "packing.docx"), "user file");
  await writeFile(join(dir, "packing.md"), "# Packing\n\nC");
  assert.equal((await exportDoc("packing.md")).file, "packing-2.docx");
  assert.equal(await readFile(join(dir, "packing.docx"), "utf8"), "user file");
});

test("a shorter title never reuses the longer title's export, and a title's own name comes back", async (t) => {
  const { dir, handlers } = await setup(t, "# Notes\n\nA");
  const exportDoc = async (key: string) =>
    (await handlers["artifacts.document.export"]({ key, base: (await handlers["artifacts.document"]({ key })).revision })).file;
  const rename = (key: string, title: string) => writeFile(join(dir, key), `# ${title}\n\nText for ${title}`);
  await rename("year.md", "Trip 2026");
  assert.equal(await exportDoc("year.md"), "trip-2026.docx");
  const year = await readFile(join(dir, "trip-2026.docx"));
  await rename("year.md", "Trip");
  assert.equal(await exportDoc("year.md"), "trip.docx");
  assert.deepEqual(await readFile(join(dir, "trip-2026.docx")), year, "the old export's bytes are unchanged");
  const trip = await readFile(join(dir, "trip.docx"));
  await rename("year.md", "Trip 2");
  assert.equal(await exportDoc("year.md"), "trip-2.docx");
  assert.deepEqual(await readFile(join(dir, "trip.docx")), trip);
  const two = await readFile(join(dir, "trip-2.docx"));
  await rename("year.md", "Trip");
  assert.equal(await exportDoc("year.md"), "trip.docx", "the title's own name comes back");
  assert.deepEqual(await readFile(join(dir, "trip-2.docx")), two);
  // A suffix taken for a collision belongs to its title, not to the title it spells.
  await writeFile(join(dir, "walk.docx"), "the user's file");
  await rename("walk.md", "Walk");
  assert.equal(await exportDoc("walk.md"), "walk-2.docx");
  const collided = await readFile(join(dir, "walk-2.docx"));
  await rename("walk.md", "Walk 2");
  assert.equal(await exportDoc("walk.md"), "walk-2-2.docx");
  assert.deepEqual(await readFile(join(dir, "walk-2.docx")), collided);
});

test("Word export warns once for multiword Markdown footnotes, even when parsed as plain text", async (t) => {
  const markdown = "Lunch[^1] and dinner[^menu].\n\n[^1]: At the market.\n\n[^menu]:\n    Ask for the menu.";
  const { run, read, path } = await setup(t, markdown);
  assert.deepEqual((await run()).warnings, ["Footnotes aren't exported yet."]);
  assert.equal(await readFile(path, "utf8"), markdown);
  await writeFile(path, "Literal `[^1]` and \\[^2].\n\n    [^3]: sample code");
  assert.deepEqual((await run((await read()).revision)).warnings, []);
});

test("the Word export path shown to the user is relative to the workspace and names the written file", async (t) => {
  const { root, run, output } = await setup(t);
  const { file } = await run();
  assert.equal(wordPath(file), "artifacts/documents/" + file);
  assert.equal(join(root, wordPath(file)), output);
  assert.ok((await stat(output)).isFile());
});
