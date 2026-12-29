import "./home";
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { imageSize } from "image-size";
import { chromium } from "playwright-core";
import { interactiveDocument } from "../client/frame";
import { validateBoard } from "../server/board";
import { draw, footprint, pss } from "../server/browser";
import { withImages } from "../shared/images";
import { drawScreens } from "../server/previews";
import { confirmDelete, prepareDelete } from "../server/delete";
import { createDesign, preview, publish } from "../server/store";
import { formatSchema } from "../shared/library";

const page = (body: string) => `<!doctype html><html><head><style>body{margin:0}</style></head><body data-art-id="root">${body}</body></html>`;

test("screens are drawn from their saved revision, offline, and kept out of Git", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "preview-check-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const size = { width: 400, height: 300 };
  const { key, revision } = await createDesign(root, root, "a1b2c3d4e5f6", {
    title: "Ferry", owner: "chat",
    screens: [
      { id: "fine", ...size, html: page("Hello") },
      { id: "tall", ...size, html: page('<div style="height:900px">Tall</div>') },
      { id: "live", ...size, mode: "interactive", html: page('<p id="out"></p><script>fetch("http://127.0.0.1:1/").catch(() => { out.textContent = "offline" }); null.x</script>') },
      { id: "leaves", ...size, mode: "interactive", html: page('<script>location = "http://example.com/"</script>') },
    ],
  });
  const design = await preview(root, key);
  assert.equal(design.revision, revision);
  const now = async () => (await preview(root, key)).revision === revision;
  const result = await drawScreens(root, key, design, design.boards, now);
  assert.ok("checked" in result, JSON.stringify(result));
  const [fine, tall, live, leaves] = result.checked;
  assert.deepEqual([fine.status, fine.findings], ["preview-checked", undefined]);
  assert.match(fine.shows!, new RegExp(`fine at revision ${revision}, in a 400×300`));
  assert.match(tall.findings!.join(), /900px tall on a 300px screen/);
  assert.match(live.findings!.join(), /Script error: TypeError/);
  assert.deepEqual([leaves.status, leaves.image], ["failed", undefined]);
  const file = fine.image!;
  assert.ok(file.startsWith(root));
  assert.match(file.slice(root.length), /^\/artifacts\/\.previews\/[a-f0-9]{6}-[a-f0-9]{6}\.png$/);
  const { width, height, type } = imageSize(await readFile(file));
  assert.deepEqual([width, height, type], [400, 300, "png"]);
  const dir = join(root, "artifacts/.previews");
  assert.equal(await readFile(join(dir, ".gitignore"), "utf8"), "*\n");

  // Only the newest pictures of an artifact stay, and another artifact's are left alone.
  const own = fine.image!.split("/").at(-1)!.slice(0, 7);
  for (let i = 0; i < 15; i++) {
    await writeFile(join(dir, `${own}old${i}.png`), "");
    await utimes(join(dir, `${own}old${i}.png`), 1, i + 1);
  }
  await writeFile(join(dir, "other-old.png"), "");
  await drawScreens(root, key, design, [design.boards[0]], now);
  const names = await readdir(dir);
  assert.equal(names.filter((name) => name.startsWith(own)).length, 12);
  assert.ok(names.includes("other-old.png") && names.includes(fine.image!.split("/").at(-1)!));

  // Someone saves while the picture is being drawn.
  const { sourceRevision } = design.boards[0];
  const late = await drawScreens(root, key, design, [design.boards[0]], async () => {
    await publish(root, key, page("New"), undefined, { id: "fine", title: "Fine", ...size }, sourceRevision);
    return now();
  });
  assert.deepEqual(late, { stale: true });

  // Its pictures go when it's deleted. Another artifact's stay.
  const { artifactId } = JSON.parse(await readFile(join(root, "artifacts/designs", key, "design.json"), "utf8"));
  const ticket = await prepareDelete({ root, project: root, type: formatSchema.enum.design, key, artifactId });
  await confirmDelete(ticket, true, async () => false);
  assert.deepEqual((await readdir(dir)).sort(), [".gitignore", "other-old.png"]);
});

test("a browser that stops ends the job at once instead of blaming the page", async () => {
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 1500);
  const began = Date.now();
  await assert.rejects(
    draw([{ html: page("<script>for (;;);</script>"), width: 300, height: 200, scripts: true }], stop.signal),
    /cancelled/,
  );
  assert.ok(Date.now() - began < 8000);
});

test("a still of a running page names its imported pictures instead of copying them", async (t) => {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  t.after(() => browser.close());
  const tab = await browser.newPage();
  const ref = "artifact-image:" + "ab".repeat(32) + ".gif";
  const html = withImages(page(`<img src="${ref}">`), { [ref]: "R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==" });
  await tab.route("**/*", (route) => route.fulfill({ contentType: "text/html", body: "<body></body>" }));
  await tab.goto("http://viewer.invalid/");
  const still = await tab.evaluate<{ html: string }>(`new Promise((resolve) => {
    addEventListener("message", ({ data }) => resolve(data));
    const frame = document.createElement("iframe");
    frame.sandbox.add("allow-scripts");
    frame.srcdoc = ${JSON.stringify(interactiveDocument(html, "one")).replaceAll("</", "<\\/")};
    document.body.append(frame);
  })`);
  assert.ok(still.html.includes(`src="${ref}"`), still.html);
  assert.ok(!still.html.includes("base64"));
  validateBoard(still.html);
});

test("on Linux a preview's memory is its share of pages, read from smaps_rollup", () => {
  const rollup = "55d0c0000000-7ffd0b5e4000 ---p 00000000 00:00 0 [rollup]\nRss:              412340 kB\nPss:               96512 kB\nPss_Anon:          60000 kB\n";
  assert.equal(pss(rollup), 96512);
  assert.equal(pss("Rss: 10 kB\n"), undefined);
  // A process whose share can't be read counts its whole RSS, never nothing.
  assert.equal(footprint([{ rss: 400_000, pss: 90_000 }, { rss: 300_000, pss: undefined }, { rss: 50_000 }]), 440_000);
});

test("an App is opened and drawn at its own width and the panel's, with its crash", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "preview-app-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const app = (body: string, before = "") =>
    `import { useBoardData } from "artifacts";\nimport { BarChart, Bar } from "recharts";\nexport default function App() {\n  const [items] = useBoardData("items", ["Towel"]);\n  ${before}\n  return ${body};\n}`;
  const size = { width: 900, height: 300, mode: "component" as const };
  const { key } = await createDesign(root, root, "a1b2c3d4e5f7", {
    title: "List", owner: "chat",
    screens: [
      { id: "fine", ...size, html: app('<main className="bg-red-600" style={{ height: 1200 }}><p>{items[0]}</p><BarChart width={300} height={200} data={[{ a: 1 }]}><Bar dataKey="a" isAnimationActive={false} /></BarChart></main>') },
      { id: "wide", ...size, html: app("<div style={{ width: 700 }}>Wide</div>") },
      { id: "crash", ...size, html: app("<p>{items.missing.length}</p>") },
      { id: "loop", ...size, html: app("<p>Never</p>", "for (;;) {}") },
    ],
  });
  const design = await preview(root, key);
  const board = (id: string) => design.boards.filter((item) => item.id === id);
  const now = async () => true;
  const result = await drawScreens(root, key, design, [...board("fine"), ...board("wide"), ...board("crash")], now);
  assert.ok("checked" in result, JSON.stringify(result));
  assert.deepEqual(result.checked.map(({ screen, status }) => [screen, status]),
    ["fine", "fine", "wide", "wide", "crash", "crash"].map((id) => [id, "preview-checked"]));
  const [fine, narrow, wide, cut, crash] = result.checked;
  assert.deepEqual([fine.findings, narrow.findings, wide.findings], [undefined, undefined, undefined]);
  assert.match(fine.shows!, /App just opened.*no saved data/);
  assert.match(cut.findings!.join(), /700px wide on a 480px screen/);
  assert.match(crash.findings!.join(), /The App crashed: .*undefined/);
  const sizes = await Promise.all([fine, narrow].map(async ({ image }) => imageSize(await readFile(image!))));
  assert.deepEqual(sizes.map(({ width }) => width), [900, 480]);
  assert.ok(sizes.every(({ height }) => height >= 1200));
  const stuck = await drawScreens(root, key, design, board("loop"), now);
  assert.ok("checked" in stuck && stuck.checked.every(({ status }) => status === "failed"), JSON.stringify(stuck));
});
