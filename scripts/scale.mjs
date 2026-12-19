// Start a fresh credential-free npm run qa, then pass its printed Travel directory:
// node --import tsx scripts/scale.mjs <Travel directory>
// After browsing, optionally measure 100 consecutive editor saves (~200 MB of history):
// node --import tsx --import ./tests/bytes.mjs scripts/scale.mjs <Travel directory> --edits
// Browse in the QA window. Ctrl+C in the launcher discards the entire fixture.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, readdir, realpath, rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { artifactRoot, documentLimit, folder, safe, sourceRevision } from "../server/files";
import { commit, personalDirectory, version } from "../server/revisions";

const serial = (n) => String(n).padStart(2, "0");
function ledger(large, target) {
  // Exact 200-byte ASCII rows, including LF. B2 can change without growing the file.
  const rows = Array.from({ length: large ? 10000 : 40 }, (_, i) => {
    const cells = i
      ? { A: "Batch " + i, B: "10000000", C: "West" }
      : { A: "Dispatch", B: "Units", C: "Area" };
    if (target && i === 9999) cells.C = "quartzcell";
    const prefix = JSON.stringify(cells).slice(0, -1) + ',"D":"';
    return prefix + "Scheduled delivery. ".repeat(10).slice(0, 197 - prefix.length) + '"}\n';
  });
  return rows.join("");
}

// Ten workspaces of 30 artifacts, each with a single real revision per artifact.
export function* scaleArtifacts(workspace) {
  const large = workspace === 1 || workspace === 10;
  for (let n = 1; n <= 10; n++) {
    const key = "handbook-" + serial(workspace) + "-" + serial(n) + ".md";
    const title = "# Operations " + workspace + " / " + n + "\n\n";
    const line = "Each team reviews the dispatch list before the depot opens.\n\n";
    const end = workspace === 1 && n === 1 ? "\n\nindigochapter\n" : "\n";
    const size = large && n === 1 ? documentLimit : 2400;
    const body = line
      .repeat(Math.ceil(size / line.length))
      .slice(0, size - title.length - end.length);
    yield { id: randomUUID(), key, files: { [key]: title + body + end } };
  }
  for (let n = 1; n <= 6; n++) {
    const id = randomUUID();
    const key = "dispatch-" + serial(workspace) + "-" + serial(n);
    const manifest = {
      artifactId: id,
      title: "Dispatch " + workspace + " / " + n,
      sheets: [{ name: "Volume", file: "volume.jsonl" }],
    };
    yield {
      id,
      key,
      files: {
        "spreadsheet.json": JSON.stringify(manifest),
        "volume.jsonl": ledger(large && n === 1, workspace === 1 && n === 1),
      },
    };
  }
  for (let n = 1; n <= 14; n++) {
    const count = [10, 15, 25, 30][n - 11] ?? 1;
    const deck = count > 1;
    const id = randomUUID();
    const key = (deck ? "report-" : "board-") + serial(workspace) + "-" + serial(n);
    const title = deck
      ? "Report " + serial(workspace) + " / " + count
      : "Board " + workspace + " / " + n;
    const files = {};
    const boards = Array.from({ length: count }, (_, i) => {
      const page = "page-" + (i + 1);
      const file = page + ".html";
      const heading = "Depot " + workspace + " · Week " + (i + 1);
      files[file] = `<!doctype html><html><head><style>
body{margin:0;background:#133f37;color:#f6f4df;font:32px system-ui}
main{padding:72px}h1{font:80px Georgia}b{color:#ffc17a}
</style></head><body><main data-art-id="report">${title}
<h1 data-art-id="heading">${heading}</h1>
<b data-art-id="total">${workspace * 1000 + n * 10 + i} deliveries</b></main></body></html>`;
      return {
        id: page,
        file,
        title: heading,
        width: deck ? 1920 : 1200,
        height: deck ? 1080 : 800,
        ...(deck
          ? {
              notes:
                workspace === 1 && count === 30 && i === 29
                  ? "Review the umbernote forecast."
                  : "Discuss the weekly delivery totals.",
            }
          : {}),
      };
    });
    files["design.json"] = JSON.stringify({
      artifactId: id,
      title,
      boards,
      ...(deck ? { kind: "deck" } : {}),
    });
    yield { id, key, files };
  }
}

// Allocated bytes, including the gallery cache. Keep the disk walk outside the save timer.
async function allocated(path) {
  const stat = await lstat(path);
  let size = stat.blocks * 512;
  if (stat.isDirectory())
    for (const name of await readdir(path)) size += await allocated(join(path, name));
  return size;
}

async function editSeries({ cwd, projectId }) {
  const { editSpreadsheet, spreadsheetFolder } = await import("../server/spreadsheet");
  const key = "dispatch-01-01";
  const dir = await spreadsheetFolder(cwd, key);
  const sheet = await readFile(join(dir, "volume.jsonl"), "utf8");
  assert.ok(sheet === ledger(true, true), "Expected the unedited scale fixture");
  const manifest = await readFile(join(dir, "spreadsheet.json"), "utf8");
  let base = version({ "spreadsheet.json": manifest, "volume.jsonl": sheet });
  const store = await personalDirectory();
  const history = await safe(
    join(store, sourceRevision(projectId), JSON.parse(manifest).artifactId),
    true,
  );
  const sizes = async () => ({ store: await allocated(store), history: await allocated(history) });
  const before = await sizes();
  const start = performance.now();
  for (let i = 1; i <= 100; i++) {
    const op = { op: "set", sheet: "Volume", cell: "B2", values: [[String(10000000 + i)]] };
    const { revision } = await editSpreadsheet(cwd, projectId, key, base, [op], "text");
    assert.notEqual(revision, base);
    base = revision;
  }
  console.log("100 editor saves (ms)", Math.round(performance.now() - start));
  const after = await sizes();
  console.log("Allocated bytes", { before, after, growth: after.store - before.store });
}

async function seed(travel) {
  const root = dirname(await realpath(travel));
  assert.equal(dirname(root), await realpath(tmpdir()));
  assert.match(basename(root), /^artifacts-qa-[a-zA-Z0-9]{6}$/);
  assert.equal(await realpath(travel), join(root, "Travel"));
  assert.equal(await readFile(join(root, ".artifacts-review"), "utf8"), process.cwd());
  const home = await safe(join(root, ".paseo"), true);
  const html = await readFile(join(root, "web", "index.html"), "utf8");
  const address = html.match(/connect-src 'self' ws:\/\/(127\.0\.0\.1:\d+) /)?.[1];
  assert.ok(address && address !== "127.0.0.1:6767");
  const env = {
    PATH: process.env.PATH,
    HOME: root,
    PASEO_HOME: home,
    PASEO_LISTEN: address,
    PASEO_RELAY_ENABLED: "false",
    PASEO_SERVICE_PROXY_ENABLED: "false",
  };
  const cli = (...args) =>
    promisify(execFile)("paseo", [...args, "--home", home], {
      cwd: root,
      env,
      timeout: 30000,
    });
  const entries = async () =>
    JSON.parse(await readFile(join(home, "projects/workspaces.json"), "utf8"));
  process.env.PASEO_HOME = home;
  const initial = await entries();
  if (process.argv[3] === "--edits") {
    assert.equal(initial.length, 10);
    const studio = initial.find((w) => w.title === "Studio");
    assert.equal(await realpath(studio.cwd), join(root, "Travel"));
    return editSeries(studio);
  }
  assert.equal(initial.length, 2, "Start a fresh QA profile");
  const names = ["Travel", "Workshop"];
  for (let n = 3; n <= 10; n++) {
    const name = "Depot-" + serial(n);
    names.push(name);
    const path = join(root, name);
    await mkdir(path);
    await cli("workspace", "create", "--isolation", "local", "--path", path, "--title", name);
  }
  const all = await entries();
  assert.equal(all.length, 10);
  // Move the launcher's sample outside the scan so the measured count is exactly 300.
  const designs = await safe(join(root, "Travel", "artifacts", "designs"), true);
  assert.deepEqual(await readdir(designs), ["planner"]);
  await rename(join(designs, "planner"), join(root, "sample-planner"));
  // Seed Studio last so the 30-slide deck is in the first page of Recent.
  for (let n = 10; n >= 1; n--) {
    const workspace = all.find((w) => basename(w.cwd) === names[n - 1]);
    const { cwd, projectId, workspaceId } = workspace;
    const dir = await realpath(cwd);
    assert.equal(dir, join(root, names[n - 1]));
    const docs = await artifactRoot(dir, "documents", true);
    const sheets = join(dir, "artifacts", "spreadsheets");
    await mkdir(sheets);
    for (const { id, key, files } of scaleArtifacts(n)) {
      let target;
      if (files["design.json"]) target = await folder(dir, key, true);
      else if (files["spreadsheet.json"]) {
        target = join(sheets, key);
        await mkdir(target);
      } else target = docs;
      await commit(target, projectId, cwd, id, "create", {}, files);
    }
    if (n >= 8) await cli("workspace", "archive", workspaceId);
    console.log(names[n - 1], 30, n >= 8 ? "archived" : "live");
  }
  assert.equal((await entries()).filter((w) => w.archivedAt).length, 3);
  console.log(
    "Search cell quartzcell, note umbernote, document indigochapter. Open Report 01 / 30.",
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await seed(process.argv[2]);
