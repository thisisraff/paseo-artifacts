// Disposable, real-daemon upgrade rehearsal. Only trusted local commits.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { launchChrome } from "./chrome.mjs";
import { unzipSync } from "fflate";
import { createPaseoClient } from "@getpaseo/client";

const output = ".qa/upgrade";
const plugin = "paseo-artifacts";
const store = "plugin-data/" + plugin + "/";
const indexPattern = /^plugin-data\/paseo-artifacts\/gallery\/(?:[a-f0-9]{64}\.json|search-[a-f0-9]{64}\.txt)$/;
const digest = value => createHash("sha256").update(value).digest("hex");
const json = async path => JSON.parse(await readFile(path, "utf8"));

export function changes(before, after) {
  const delta = { added: [], removed: [], changed: [], caches: [] };
  for (const file of Object.keys(before).sort()) {
    if (!Object.hasOwn(after, file)) delta.removed.push(file);
    else if (before[file] !== after[file])
      (indexPattern.test(file) ? delta.caches : delta.changed).push(file);
  }
  delta.added = Object.keys(after).filter(file => !Object.hasOwn(before, file)).sort();
  return delta;
}

export function checkAdditions(added, allowed) {
  const unexpected = added.filter(file => !allowed.includes(file));
  assert.ok(!unexpected.length, "Unexpected new files: " + unexpected.join(", "));
}

export function checkBaseline(delta, allowedChanges = []) {
  const changed = delta.changed.filter(file => !allowedChanges.includes(file));
  const issues = [];
  if (changed.length) issues.push("Baseline files changed: " + changed.join(", "));
  if (delta.removed.length) issues.push("Baseline files removed: " + delta.removed.join(", "));
  assert.ok(!issues.length, issues.join(" | "));
}

// Each index belongs to one artifact. Its header proves the version, so only a
// version or gallery schema change for that artifact explains a rebuild.
export function checkRebuilt(actual, previous, current) {
  const expected = {};
  for (const [file, now] of Object.entries(current.indexes)) {
    const old = previous.indexes[file];
    if (old.schema !== now.schema)
      (expected[current.name] ??= []).push(now.title + " " + old.schema + " → " + now.schema);
    if (old.schema !== now.schema || old.version !== now.version)
      expected[file] = now.title + " search " + old.version + " → " + now.version;
  }
  const extra = actual.filter(file => !Object.hasOwn(expected, file));
  const missing = Object.keys(expected).filter(file => !actual.includes(file));
  const issues = [];
  if (extra.length) issues.push("rebuilt " + extra.join(", "));
  if (missing.length) issues.push("not rebuilt " + missing.join(", "));
  assert.ok(!issues.length, "Unexpected cache changes during reload: " + issues.join(" | "));
  return Object.entries(expected).map(([file, reason]) =>
    file === current.name ? "gallery " + reason.join(", ") : reason);
}

async function snapshot(name, roots) {
  const files = {};
  async function collect(dir, prefix) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      const relative = prefix + "/" + entry.name;
      if (entry.isDirectory()) await collect(path, relative);
      else {
        assert.ok(entry.isFile(), "Unexpected link or special file: " + relative);
        files[relative] = digest(await readFile(path));
      }
    }
  }
  for (const [label, dir] of Object.entries(roots)) await collect(dir, label);
  await writeFile(join(output, name + ".json"), JSON.stringify(files, null, 2) + "\n");
  return files;
}

export async function prepareUpgrade({ root, home, studio, empty, env, from }) {
  await mkdir(output, { recursive: true });
  const path = join(root, "plugin");
  const run = promisify(execFile);
  const git = async (...args) => (await run("git", args, { env })).stdout.trim();
  const commit = ref => git("rev-parse", "--verify", "--end-of-options", ref + "^{commit}");
  const base = await commit(from);
  const head = await commit("HEAD");
  const close = () => git("worktree", "remove", "--force", path);
  async function install() {
    await run("npm", ["ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"], { cwd: path, env });
  }
  const report = ["# Upgrade rehearsal", "", base + " → " + head, ""];
  async function note(line) {
    console.log(line);
    report.push("- " + line);
    await writeFile(join(output, "report.md"), report.join("\n") + "\n");
  }
  await note("Preparing a detached worktree at " + base.slice(0, 9));
  await git("worktree", "add", "--detach", path, base);
  try {
    await install();
  } catch (error) {
    await close();
    throw error;
  }
  return {
    path, close,
    async run(url, cli) {
      assert.equal(new URL(url).hostname, "127.0.0.1");
      assert.notEqual(new URL(url).port, "6767");
      const reload = async () => {
        await git("-C", path, "switch", "--detach", head);
        await install();
        assert.equal(await git("-C", path, "rev-parse", "HEAD"), head);
        await cli("plugin", "reload", plugin);
        const plugins = JSON.parse(await cli("plugin", "ls", "--json"));
        assert.ok(plugins.some(p => p.id === plugin && p.status === "running"));
        await note("Reloaded " + head.slice(0, 9) + " in the same daemon.");
      };
      const browser = await launchChrome();
      try {
        await rehearse({ browser, url, home, studio, empty, path, note, reload });
        await note("PASS");
      } catch (error) {
        const [reason] = error.message.split("\n");
        const fileList = /^(Baseline files |Unexpected new files:|Unexpected cache changes|Stale or unknown search cache:)/.test(reason);
        await note("FAIL — " + (fileList ? reason : reason.slice(0, 180)));
        throw error;
      } finally {
        await browser.close();
      }
    },
  };
}

async function library(browser, url) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  page.setDefaultTimeout(15000);
  const button = name => page.getByRole("button", { name, exact: true }).locator("visible=true").first();
  const text = name => page.getByText(name, { exact: true }).locator("visible=true").first();
  const sidebar = () => button("Artifacts").click();
  await page.goto(url);
  await button("Allow").click();
  await sidebar();
  for (const name of ["Winter service", "Seat booking", "Crew guide", "Ticket sales", "Launch plan"])
    await text(name).waitFor();
  return { page, button, text, sidebar };
}

async function archive({ browser, url }) {
  const { page, text, button } = await library(browser, url);
  await text("Winter service").click();
  // Releases before 0.2.0 show these as buttons.
  const menu = button("Artifact actions");
  await menu.or(button("Source")).first().waitFor();
  if (await menu.count()) {
    await menu.click();
    await page.getByRole("menuitem", { name: "Edit source", exact: true }).click();
  } else await button("Source").click();
  await page.getByLabel("Markdown source").fill("# Winter service\n\nFerries leave at noon.\n");
  await button("Save").click();
  await text("Saved").waitFor();
  await page.close();
  const client = createPaseoClient({ url: url.replace("http:", "ws:") + "ws" });
  try {
    await client.connect();
    const workspace = (await client.workspaces.list()).entries.find(w => w.name === "Sandbox");
    assert.ok(workspace);
    const result = await client.workspaces.archive(workspace.id);
    assert.ok(result.archivedAt, result.error ?? "Archive did not finish");
  } finally {
    await client.close();
  }
}

export function searchVersion(header, stamp, deck = false) {
  const versions = ["text-v1", "text-v2", "text-v3", deck ? "deck-v4" : "text-v4"];
  return versions.find(v => digest(v + ":" + stamp) === header);
}

// Match the actual snippet on the expected card. These phrases are in the
// seeded body, cells and notes, never in the artifact title.
export function searchChecks(deckVersion) {
  const checks = [
    ["Seat booking", "coast calls", "Text"],
    ["Crew guide", "record the delay", "Text"],
    ["Ticket sales", "Pine Bay", "Text"],
    ["Launch plan", "full platforms", "Text"],
    ["Winter service", "Ferries leave at noon", "Text"],
  ];
  const notes = { "text-v3": "Text", "deck-v4": "Notes" }[deckVersion];
  if (notes) checks.push(["Launch plan", "busiest midday services", notes]);
  return checks;
}

async function search({ page, text }, checks = searchChecks().slice(0, 1)) {
  const box = page.getByRole("searchbox", { name: "Search artifacts" });
  for (const [title, phrase, label] of checks) {
    await box.fill(phrase);
    const name = new RegExp(title + " .*" + label + " .*" + phrase, "i");
    await page.getByRole("button", { name }).first().waitFor();
  }
  await box.fill("");
  await text("Crew guide").waitFor();
}

const exportMessage = extension => new RegExp("(?:Saved|Exported) (\\S+\\." + extension + ")", "i");
export function exportedFile(confirmation, extension) {
  return "Northwind/" + confirmation.match(exportMessage(extension))[1];
}

async function openFiles({ page, text, button }, exportAll) {
  const written = [];
  await text("Seat booking").click();
  await page.locator("[data-art-board=booking]").frameLocator("iframe").getByRole("heading", { name: /Coast calls/i }).waitFor();
  async function choose(title) {
    const picker = page.getByLabel("Artifact file", { exact: true });
    const option = picker.locator("option").filter({ hasText: title });
    await picker.selectOption(await option.getAttribute("value"));
  }
  async function save(label, extension) {
    if (!exportAll && extension !== "xlsx") return;
    const menu = button("Artifact actions");
    await menu.or(button(label)).first().waitFor();
    if (await menu.count()) {
      await menu.click();
      await page.getByRole("menuitem", { name: /^Export to / }).click();
    } else await button(label).click();
    const confirmation = await page.getByText(exportMessage(extension)).first().innerText();
    written.push(exportedFile(confirmation, extension));
  }
  await choose("Crew guide");
  await text("Before the first train").waitFor();
  await save("Export", "docx");
  await choose("Ticket sales");
  await page.locator('[data-cell="F18"]').click();
  assert.equal(await page.getByLabel("Cell input").inputValue(), "=SUM(F2:F17)");
  await save("Export .xlsx", "xlsx");
  await choose("Launch plan");
  await text("Slide 1 of 5").waitFor();
  await button("Slide 3 · Demand").click();
  await text("Slide 3 of 5").waitFor();
  await save("Export", "pptx");
  return written;
}

async function rehearse(options) {
  const { browser, url, home, studio, empty, note, reload } = options;
  const roots = {
    "plugin-data": join(home, "plugin-data"),
    "Northwind/artifacts": join(studio, "artifacts"),
    "Workshop/artifacts": join(empty, "artifacts"),
  };
  const data = join(home, store);
  const sheet = join(studio, "artifacts/spreadsheets/forecast");
  await archive(options);
  await note("Saved and archived the Winter service document.");
  const old = await library(browser, url);
  await old.button("Star Ticket sales Northwind / Studio").click();
  await old.button("Unstar Ticket sales Northwind / Studio").waitFor();
  const exports = await openFiles(old, true);
  await old.sidebar();
  await search(old);
  await old.page.close();
  await writeFile(join(sheet, "receipts.xlsx"), "User file, do not delete", { flag: "wx" });
  const before = await snapshot("before", roots);
  await checkOffice(studio, exports);
  const exported = join(studio, exports.find(file => file.endsWith(".xlsx")).slice("Northwind/".length));
  // Builds before 0.1.0 kept no record of their exports.
  const recorded = Object.hasOwn(before, store + "exports.json");
  const workbook = await workbookState(exported);
  const previous = await cacheInfo(home, before);
  await note("Opened four live artifacts. Exports: " + exports.join(", "));
  await reload();
  const current = await library(browser, url);
  await search(current);
  const after = await snapshot("after", roots);
  checkWorkbook(workbook, await workbookState(exported));
  const delta = changes(before, after);
  checkBaseline(delta);
  const cache = await cacheInfo(home, after);
  checkAdditions(delta.added, [cache.name, ...cache.searchFiles]);
  const rebuilt = checkRebuilt(delta.caches, previous, cache);
  await note(Object.keys(before).length + " baseline files preserved except " + rebuilt.length +
    " versioned cache changes" + (rebuilt.length ? ": " + rebuilt.join("; ") : "") + ".");
  await verifyUpgrade({ ...options, roots, current, after, data, cache, workbook, exported, recorded });
}

async function cacheInfo(home, after) {
  const gallery = Object.keys(after).filter(name => indexPattern.test(name) && name.endsWith(".json"));
  const found = [];
  for (const name of gallery) {
    const rows = await json(join(home, name));
    if (rows.some(row => row.item.key === "forecast")) found.push({ name, rows });
  }
  assert.equal(found.length, 1);
  const [{ name, rows }] = found;
  assert.deepEqual(rows.map(({ item }) => [item.key, item.title]).sort(), [
    ["coast", "Seat booking"], ["forecast", "Ticket sales"],
    ["launch", "Launch plan"], ["opening.md", "Crew guide"],
  ]);
  const searchFiles = Object.keys(after).filter(file => indexPattern.test(file) && file.endsWith(".txt"));
  assert.equal(searchFiles.length, 5);
  const artifacts = rows.map(({ item, fingerprint, stamp }) => ({
    title: item.title, stamp: fingerprint, deck: item.kind === "deck", schema: stamp.split(":")[0],
  }));
  // The archived document is indexed by its latest snapshot and has no gallery row.
  for (const file of Object.keys(after).filter(file => file.startsWith(store) && file.endsWith("/log.json")))
    artifacts.push({ title: "Winter service", stamp: (await json(join(home, file))).entries.at(-1).after });
  const indexes = {};
  for (const file of searchFiles) {
    const header = (await readFile(join(home, file), "utf8")).split("\n")[0];
    const artifact = artifacts.find(({ stamp, deck }) => searchVersion(header, stamp, deck));
    assert.ok(artifact, "Stale or unknown search cache: " + file);
    const { title, stamp, deck, schema } = artifact;
    indexes[file] = { title, version: searchVersion(header, stamp, deck), schema };
  }
  const versions = Object.fromEntries(Object.values(indexes).map(({ title, version }) => [title, version]));
  assert.equal(Object.keys(versions).length, 5, "Expected one search cache per artifact");
  return { name, searchFiles, indexes, deckVersion: versions["Launch plan"] };
}

// Rebuild from cold *after* comparing the undisturbed upgrade. A warm cache
// left on a stale schema cannot pass by merely making the gallery look right.
async function checkCaches({ browser, url, home, current, after, note, cache }) {
  const files = [cache.name, ...cache.searchFiles];
  const checks = searchChecks(cache.deckVersion);
  await search(current, checks.slice(1)); // First query already ran to populate the indexes.
  await current.page.close();
  for (const file of files) await unlink(join(home, file));
  const cold = await library(browser, url);
  await search(cold, checks);
  for (const file of files) assert.equal(digest(await readFile(join(home, file))), after[file], file);
  await note("All five artifacts listed before and after a cold rebuild. Gallery and five text indexes matched.");
  await note(checks.length + " searches passed both times: design, document, sheet cell, deck, archive" +
    (checks.length === 6 ? " and speaker notes." : ". This index predates speaker notes."));
  return cold;
}

async function checkOffice(studio, files) {
  const entries = { docx: "word/document.xml", xlsx: "xl/workbook.xml", pptx: "ppt/slides/slide5.xml" };
  for (const file of files) {
    const archive = unzipSync(await readFile(join(studio, file.slice("Northwind/".length))));
    assert.ok(archive[entries[file.split(".").at(-1)]]?.length, "Invalid export: " + file);
  }
}

// Export ownership can be recorded lazily. Check the old file itself so that
// adopting it and leaving it unrecorded are both safe outcomes.
async function workbookState(path) {
  const { ino, mtimeNs } = await stat(path, { bigint: true });
  return { hash: digest(await readFile(path)), ino, mtimeNs };
}

export function checkWorkbook(before, after) {
  assert.deepEqual(after, before, "Legacy forecast.xlsx was replaced or rewritten");
}

async function verifyUpgrade(options) {
  const { after, data, note, path, roots, exported, recorded, workbook } = options;
  const personal = join(data, "personal.json");
  const baseline = await json(personal);
  // Only repeat Word and PowerPoint exports on builds that choose fresh names.
  const exportAll = (await readdir(join(path, "server"))).includes("exports.ts");
  const lib = await checkCaches(options);
  const { page, text, button } = lib;
  await button("Unstar Ticket sales Northwind / Studio").waitFor();
  await text("Winter service").click();
  await page.getByText(/Ferries leave at noon/).first().waitFor();
  await button("Continue in…").waitFor();
  await button("Back to gallery").click();
  const written = await openFiles(lib, exportAll);
  // Exporting again replaces only a file that the records say Artifacts wrote.
  const kept = recorded ? await workbookState(exported) : workbook;
  if (recorded) await checkOffice(options.studio, written);
  checkWorkbook(kept, await workbookState(exported));
  await note("Reopened four live artifacts and the archived document. Star preserved.");
  await lib.sidebar();
  await button("Manage Ticket sales Northwind / Studio").click();
  await button("Delete…").click();
  await button("Delete").click();
  await page.getByText(/Move .*receipts\.xlsx|Couldn’t delete this copy/).first().waitFor();
  await page.close();
  checkWorkbook(kept, await workbookState(exported));
  await note(recorded
    ? "Workbook export kept its SHA-256, inode and modification time through reload and refused Delete."
    : "Old unrecorded forecast.xlsx kept its SHA-256, inode and modification time through reload, export and refused Delete.");
  const final = await snapshot("exercised", roots);
  const delta = changes(after, final);
  // These are explicit user exports after the strict reload comparison.
  checkAdditions(delta.added, [...written, store + "exports.json"]);
  // The old build had no exports.json. The new one may update it on each export.
  checkBaseline(delta, [store + "personal.json", store + "exports.json", ...(recorded ? written : [])]);
  assert.deepEqual(delta.caches, []);
  // Opening editors intentionally advances last-open times. Check every other field.
  const latest = await json(personal);
  for (const [id, entry] of Object.entries(baseline.records)) {
    for (const [workspace, time] of Object.entries(entry.openedByWorkspace ?? {})) {
      const opened = latest.records[id].openedByWorkspace[workspace];
      assert.ok(opened >= time);
      entry.openedByWorkspace[workspace] = opened;
    }
  }
  assert.deepEqual(latest, baseline);
  await note("Delete refused the copy containing receipts.xlsx. Only last-open times changed in personal settings.");
  await note("SHA-256 manifests: before.json, after.json (reload), exercised.json (after user actions).");
}
