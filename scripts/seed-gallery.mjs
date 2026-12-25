// With npm run qa -- --review running, pass the printed Review fixture directory:
// node --import tsx --import ./tests/bytes.mjs scripts/seed-gallery.mjs <Review directory>
// Then use the QA launcher's archive command and open Artifacts.
import { tmpdir } from "node:os";
import { basename, dirname } from "node:path";
import { documentRoot } from "../server/documents";
import { initialize, publish, sourceRevision } from "../server/store";
import { writeDocument, saveDocument } from "../server/documents";
import { storePoster } from "../server/posters";
import { readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import assert from "node:assert/strict";
const root = await realpath(process.argv[2]);
const home = dirname(dirname(dirname(root)));
const base = dirname(home);
assert.equal(basename(home), ".paseo");
assert.equal(dirname(base), await realpath(tmpdir()));
assert.match(basename(base), /^artifacts-qa-[a-zA-Z0-9]{6}$/);
assert.equal(await readFile(join(base, ".artifacts-review"), "utf8"), process.cwd());
const entries = JSON.parse(await readFile(join(home, "projects/workspaces.json"), "utf8"));
const review = entries.find((w) => w.title === "Review" && w.isPaseoOwnedWorktree && !w.archivedAt);
assert.equal(root, await realpath(review.cwd));
assert.ok(root.startsWith(join(home, "worktrees") + "/"));
const project = review.projectId;
process.env.PASEO_HOME = home;
const html =
  '<html><body style="margin:0;background:#e3f3ef;color:#103b34;font:26px system-ui;text-align:center;padding:75px"><main data-art-id="title">RIVER SERVICE<h1 style="font:82px Georgia">Island ferry</h1>Departures · 08:30 / 12:00 / 16:45</main></body></html>';
const key = await initialize(root, "Ferry timetable", project);
await publish(
  root,
  key,
  html,
  undefined,
  { id: "cover", title: "Timetable", width: 840, height: 540 },
  undefined,
  project,
);
const clock = html.replace("Island ferry", "08:30");
const js = clock.replace("</body>", "<script>document.body.dataset.active='1'</script></body>");
await publish(
  root,
  key,
  js,
  undefined,
  { id: "clock", title: "Clock", width: 840, height: 540, mode: "interactive" },
  undefined,
  project,
);
await storePoster(root, key, "clock", sourceRevision(js), { html: clock, width: 840, height: 540 });
await documentRoot(root, true);
const first = "# River guide\n\nDraft";
const doc = await writeDocument(root, "pending-12345678.md", first, project, "synthetic");
await saveDocument(
  root,
  project,
  doc.key,
  sourceRevision(first),
  "# River guide\n\nLatest route\n\n- Take the morning ferry\n- Walk the north shore",
);
const destination = join(base, "Travel");
assert.equal(await realpath(destination), destination);
const dir = await documentRoot(destination, true);
await writeFile(join(dir, doc.key), "# Existing file", { flag: "wx" });
console.log("Review fixtures prepared", key, doc.key);
