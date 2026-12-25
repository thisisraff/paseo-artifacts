import { home } from "./home";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile, utimes, rm, readdir, symlink } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { sourceRevision } from "../server/files";
import { loadPoster, storePoster } from "../server/posters";
import { posterLimit } from "../shared/poster";

import { gallery } from "../server/gallery";
import { galleryBatch, loadingNotice, recent, resultCount } from "../shared/gallery";
import { duplicateDetails } from "../client/artifact-labels";
import { chooserRows } from "../client/workspace";
import { formatSchema } from "../shared/library";

test("Library and chooser distinguish same-title files even when edited together", () => {
  const now = 1_800_000_000_000;
  const plan = { type: formatSchema.enum.design, title: "Harbor plan", edited: now };
  const items = [
    { ...plan, key: "harbor-east" },
    { ...plan, key: "harbor-west" },
    { ...plan, key: "early", edited: now - 10_800_000, openedAt: now },
    { ...plan, key: "guide", title: "Crew guide" },
  ];
  const library = recent([{ id: "a", label: "Studio", items }]);
  for (const list of [library, chooserRows(items, items)]) {
    const labels = duplicateDetails(list, now);
    assert.equal(labels.size, 3);
    const detail = (key: string) => labels.get(list.find(item => item.key === key)!);
    assert.match(detail("harbor-east")!, /harbor-east/);
    assert.match(detail("harbor-west")!, /harbor-west/);
    assert.equal(detail("early"), "Edited 3h ago");
    assert.equal(detail("guide"), undefined);
    assert.equal(duplicateDetails(list.slice(0, 1), now).size, 0);
  }
  const imports = ["east", "west"].map(side => ({ ...plan, type: "document", key: side + "-harbor-plans-2027.md" }));
  assert.equal(new Set(duplicateDetails(imports, now).values()).size, 2);
});

const board = { id: "cover", file: "cover.html", width: 800, height: 480 };
const html = '<html><body><h1 data-art-id="a">Cover</h1></body></html>';
async function design() {
  const root = await mkdtemp(join(home, "studio-"));
  const folder = join(root, "artifacts/designs/planner");
  await mkdir(folder, { recursive: true });
  const manifest = join(folder, "design.json");
  const file = join(folder, board.file);
  await writeFile(manifest, JSON.stringify({ title: "Planner", boards: [board] }));
  await writeFile(file, html);
  return { root, manifest, file, folder };
}

test("a static first board is validated on every poster read and cannot accept captures", async () => {
  const { root, file } = await design();
  const read = () => loadPoster(root, "planner", "cover");
  const shot = { html, width: 800, height: 480 };
  assert.deepEqual(await read(), shot);
  await assert.rejects(storePoster(root, "planner", "cover", sourceRevision(html), shot));
  await assert.rejects(loadPoster(root, "planner", "cover", "0".repeat(64)));
  for (const content of [
    html.replace("Cover", "<script>bad()</script>"),
    html.replace("Cover", "x".repeat(posterLimit)),
  ]) {
    await writeFile(file, content);
    assert.equal(await read(), null);
  }
  await writeFile(file, html);
  assert.deepEqual(await read(), shot);
});

test("Recent interleaves workspaces, tracks board-only edits, and rebuilds after cache deletion", async () => {
  const { root, manifest, file, folder } = await design();
  const other = await mkdtemp(join(home, "copy-"));
  const docs = join(other, "artifacts/documents");
  await mkdir(docs, { recursive: true });
  const note = join(docs, "plan.md");
  await writeFile(note, "# Packing\n\nBring a hat");
  const second = join(folder, "map.html");
  await writeFile(second, html);
  await writeFile(
    manifest,
    JSON.stringify({
      title: "Planner",
      boards: [board, { ...board, id: "map", file: "map.html", mode: "interactive" }],
    }),
  );
  for (const path of [manifest, file, second]) await utimes(path, 100, 100);
  await utimes(note, 200, 200);
  const list = async () =>
    recent([
      { id: "studio", label: "Travel / Studio", items: await gallery(root) },
      { id: "copy", label: "Writing / Copy", items: await gallery(other) },
    ]);
  const initial = await list();
  assert.deepEqual(
    initial.map((x) => [x.id, x.title, x.edited]),
    [
      ["copy", "Packing", 200000],
      ["studio", "Planner", 100000],
    ],
  );
  assert.match(initial[0].excerpt!, /Bring a hat/);
  assert.equal(initial[1].poster, "cover");
  assert.equal(initial[1].boards, 2);
  const cache = join(home, "plugin-data/paseo-artifacts/gallery");
  assert.equal((await readdir(cache)).length, 2);
  await utimes(second, 300, 300);
  assert.equal((await list())[0].title, "Planner");
  await writeFile(note, "# Edited");
  assert.equal((await list())[0].title, "Edited");
  await rm(note);
  await rm(cache, { recursive: true });
  const rebuilt = await list();
  assert.deepEqual(
    rebuilt.map((x) => x.title),
    ["Planner"],
  );
  assert.equal((await readdir(cache)).length, 2);
});

test("an unchanged document cached with diagram source in its excerpt gets a prose card", async () => {
  const root = await mkdtemp(join(home, "harbor-"));
  const docs = join(root, "artifacts/documents");
  await mkdir(docs, { recursive: true });
  await writeFile(join(docs, "route.md"), "# Route\n\n```mermaid\nflowchart LR\n```\n\nProse here.");
  await gallery(root);
  const cache = join(home, "plugin-data/paseo-artifacts/gallery", sourceRevision(root) + ".json");
  const rows = JSON.parse(await readFile(cache, "utf8"));
  // The row 0.1.0 left for this file.
  rows[0].stamp = rows[0].stamp.replace(/^v\d+:/, "v7:");
  rows[0].item.excerpt = "flowchart LR\nProse here.";
  await writeFile(cache, JSON.stringify(rows));
  assert.equal((await gallery(root))[0].excerpt, "Prose here.");
});

test("a missing still leaves a card and an unavailable workspace remains named", async () => {
  const { root, file } = await design();
  await rm(file);
  const options = [
    { id: "one", label: "Project / One" },
    { id: "two", label: "Project / Two" },
  ];
  const rows = await galleryBatch(options, async ({ workspaceId }) =>
    gallery(workspaceId === "one" ? root : join(home, "gone")),
  );
  assert.equal(rows[1].unavailable, true);
  assert.equal(rows[1].label, "Project / Two");
  const [card] = recent(rows);
  assert.equal(card.title, "Planner");
  assert.equal(card.boards, 1);
  assert.equal(card.broken, undefined);
  assert.equal(await loadPoster(root, "planner", "cover"), null);
  await symlink(join(root, "README"), file);
  assert.equal(await loadPoster(root, "planner", "cover"), null);
});

test("interactive covers require a validated capture tied to the current source", async () => {
  const { root, file, manifest } = await design();
  await writeFile(
    manifest,
    JSON.stringify({ title: "Trip", boards: [{ ...board, mode: "interactive" }] }),
  );
  const read = () => loadPoster(root, "planner", "cover");
  assert.equal(await read(), null);
  const shot = { html, width: 800, height: 480 };
  await storePoster(root, "planner", "cover", sourceRevision(html), shot);
  assert.deepEqual(await read(), shot);
  await writeFile(file, html.replace("Cover", "New"));
  assert.equal(await read(), null);
  await assert.rejects(storePoster(root, "planner", "cover", sourceRevision(html), shot));
  await assert.rejects(loadPoster(root, "planner", "cover", "0".repeat(64)));
});

test("the Library says Loading only until the first cards show, then only for later pages", () => {
  assert.equal(loadingNotice({ cards: 0, fetching: true, more: false }), "Loading artifacts…");
  assert.equal(loadingNotice({ cards: 0, fetching: false, more: true }), "Loading artifacts…");
  assert.equal(loadingNotice({ cards: 3, fetching: true, more: true }), "Loading more workspaces…");
  assert.equal(loadingNotice({ cards: 3, fetching: true, more: false }), undefined, "a background refresh stays quiet");
  assert.equal(loadingNotice({ cards: 0, fetching: false, more: false }), undefined);
});

test("the Library count names what it counts, so it can't read as a Starred total", () => {
  assert.equal(resultCount(3), "3 results");
  assert.equal(resultCount(1), "1 result");
  assert.equal(resultCount(0), "0 results");
});
