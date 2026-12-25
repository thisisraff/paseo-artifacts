import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

const areas = ["localStorage", "sessionStorage"];
// What the board's own script finds as it starts, before the test touches anything.
const script = `document.body.dataset.ran=${JSON.stringify(areas)}.map(a=>{try{return window[a].length}catch{return "blocked"}})`;

// Two designs, so a write can be looked for next door and in another design.
export async function seedStorage(studio) {
  for (const [name, ids] of [["Vault", ["first", "second"]], ["Cellar", ["third"]]]) {
    const dir = join(studio, "artifacts/designs", name.toLowerCase());
    await mkdir(dir, { recursive: true });
    const boards = ids.map((id, i) => ({
      id, title: id, file: id + ".html", mode: "interactive",
      width: 480, height: 360, x: i * 560, y: 0,
    }));
    for (const { id, file } of boards)
      await writeFile(
        join(dir, file),
        `<html><body><h1 data-art-id="title">${id}</h1><script>${script}</script></body></html>`,
      );
    await writeFile(join(dir, "design.json"), JSON.stringify({ title: name, boards }));
  }
}

// Paseo may block a board's storage or, since 0.22, give each frame an empty in-memory copy.
// Either passes. A board that sees or leaves anything beyond its own run fails.
export async function verifyStorage(page, choose) {
  const live = page.getByTestId("interactive-preview");
  const button = (name) => page.getByRole("button", { name, exact: true }).first();
  const marks = [];
  const results = {};
  // Runs in a board that has just started: read everything it can see, then write a new mark.
  async function visit(id, when) {
    const frame = page.locator(`[data-art-board="${id}"]`).getByTestId("interactive-preview");
    const body = frame.contentFrame().frameLocator("iframe").locator("body[data-ran]");
    // A frame that is being replaced still carries the note of its own visit.
    await frame.contentFrame().frameLocator("iframe").locator("body[data-ran]:not([data-visited])").waitFor();
    await page.getByText("Starting preview…").waitFor({ state: "detached" });
    assert.equal(await live.count(), 1);
    assert.equal(await frame.getAttribute("sandbox"), "allow-scripts");
    // Never in the page or its source, so a still or cached file can't be taken for a leak.
    const mark = "qa-mark-" + crypto.randomUUID();
    marks.push(mark);
    const early = (await body.getAttribute("data-ran")).split(",");
    const seen = await body.evaluate((el, { areas, mark }) => {
      el.dataset.visited = "yes";
      return areas.map((area) => {
        let store, found;
        try {
          store = window[area];
          found = Array.from({ length: store.length }, (_, i) => store.key(i));
        } catch {
          return { blocked: true };
        }
        store.setItem(mark, mark);
        store[mark + "-property"] = mark;
        return { found, kept: [store.getItem(mark), store.getItem(mark + "-property")] };
      });
    }, { areas, mark });
    for (const [i, area] of areas.entries()) {
      const { blocked, found, kept } = seen[i];
      assert.equal(early[i], blocked ? "blocked" : "0", `${area} isn't empty ${when}`);
      if (!blocked) {
        assert.deepEqual(found, [], `${area} isn't empty ${when}`);
        assert.deepEqual(kept, [mark, mark], `${area} doesn't keep a write ${when}`);
      }
      results[area] ??= blocked ? "blocked" : "private to each run";
      assert.equal(results[area], blocked ? "blocked" : "private to each run", `${area} changed ${when}`);
    }
  }
  // Everything Paseo's own page can keep: both storages, IndexedDB and cookies.
  async function host(when) {
    const kept = JSON.stringify([
      await page.context().storageState({ indexedDB: true }),
      await page.evaluate(() => [{ ...localStorage }, { ...sessionStorage }, window.name]),
    ]);
    assert.ok(kept.includes("paseo"), "read none of Paseo's own storage");
    for (const mark of marks) assert.ok(!kept.includes(mark), `Paseo's storage holds a board's write ${when}`);
  }
  // A design opens running, or stopped if it has a saved still. Run can show just before it starts.
  async function start(id) {
    const frame = page.locator(`[data-art-board="${id}"]`).getByTestId("interactive-preview");
    for (const deadline = Date.now() + 12500; !(await frame.count()); await page.waitForTimeout(100)) {
      assert.ok(Date.now() < deadline, id + " didn't start");
      const run = button("Run " + id).or(button("Run")).first();
      if (await run.count()) await run.click({ timeout: 500 }).catch(() => {});
    }
  }

  await choose("Vault");
  await start("first");
  await visit("first", "on first open");
  await button("Restart").click();
  await visit("first", "after Restart");
  await start("second");
  await visit("second", "on another board");
  await choose("Cellar");
  await start("third");
  await visit("third", "in another design");
  await host("while the board runs");
  await page.reload();
  await start("third");
  await visit("third", "after a page reload");
  await choose("Vault");
  await start("first");
  await visit("first", "back on the first board");
  await host("after a page reload");
  console.log("Board storage", results);
}
