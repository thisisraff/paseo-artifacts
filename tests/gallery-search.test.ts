import { home } from "./home";
import { test } from "node:test";
import assert from "node:assert/strict";
import { cp, readFile, mkdtemp, writeFile, mkdir, rm, readdir } from "node:fs/promises";
import { join } from "node:path";
import { archive, archived } from "../server/revisions";
import { initialize, publish } from "../server/store";
import { searchWorkspace, searchArchives } from "../server/gallery-search";

import { prepareDelete, confirmDelete } from "../server/delete";
import { documentRoot, writeDocument, saveDocument } from "../server/documents";
import { gallery, scanGallery } from "../server/gallery";
import { sourceRevision } from "../server/files";
import { recent } from "../shared/gallery";
import { withSummary } from "../server/change-summary";

const html =
  '<html><head><style>body{color:purple}</style></head><body><main data-art-id="route">Café &amp; rivière</main><script>const secret="never index";</script></body></html>';
test("searches visible board text and complete Markdown, invalidates edits, and rebuilds from archived snapshots", async () => {
  const root = await mkdtemp(join(home, "route-"));
  const project = "travel";
  const key = await initialize(root, "Journey", project);
  await publish(
    root,
    key,
    html,
    undefined,
    { mode: "interactive", id: "cover", title: "River", width: 800, height: 480 },
    undefined,
    project,
  );
  const docs = join(root, "artifacts/documents");
  await mkdir(docs);
  await writeFile(join(docs, "notes.md"), "# Journey\n" + "x".repeat(600) + "\nCAFÉ & rivière");
  const search = (q: string) => searchWorkspace(root, project, q);
  const found = await search("cafe & RIVIERE");
  assert.equal(found.length, 2);
  assert.equal(new Set(found.map((hit) => hit.artifactId)).size, 2);
  for (const hit of found) {
    assert.equal(hit.field, "Text");
    assert.match(hit.snippet, /rivière/);
  }
  for (const query of ["purple", "never index", "data-art-id"])
    assert.equal((await search(query)).length, 0);
  assert.equal((await search("Journey"))[0].field, "Title");
  const cache = join(home, "plugin-data/paseo-artifacts/gallery");
  assert.ok((await readdir(cache)).some((f) => f.startsWith("search-")));
  await writeFile(
    join(root, "artifacts/designs", key, "first.html"),
    html.replace("Café", "Bistro"),
  );
  assert.equal((await search("cafe")).length, 1);
  assert.equal((await search("bistró")).length, 1);
  await archive(project, root, "Trips");
  await rm(root, { recursive: true });
  await rm(cache, { recursive: true });
  const [result] = await searchArchives("cafe");
  assert.equal(result.artifactId, (await archived(project))[0].artifactId);
  assert.match(result.snippet, /Café & rivière/);
  assert.equal((await searchArchives("never index")).length, 0);
});

test("a note-only query finds the slide's words in live and archived decks over old text caches", async () => {
  const root = await mkdtemp(join(home, "deck-"));
  const key = await initialize(root, "Weekly report", root, undefined, "deck");
  const slide = { id: "intro", title: "Intro", width: 1920, height: 1080 };
  const content = '<html><body><main data-art-id="heading">Deliveries</main></body></html>';
  await publish(root, key, content, undefined, slide);
  const notes = "Review the umbernote forecast.";
  await publish(root, key, content, undefined, { ...slide, id: "end", title: "End", notes });

  const [
    {
      item: { artifactId },
      fingerprint,
    },
  ] = await scanGallery(root, root);
  const cache = join(
    home,
    "plugin-data/paseo-artifacts/gallery",
    "search-" + sourceRevision(artifactId) + ".txt",
  );
  const stale = (stamp: string) =>
    writeFile(cache, sourceRevision("text-v3:" + stamp) + "\nIntro Deliveries End Deliveries " + notes);
  assert.ok(fingerprint);
  await stale(fingerprint);
  const hits = await searchWorkspace(root, root, "umbernote");
  assert.equal(hits.length, 1);
  assert.equal(hits[0].artifactId, artifactId);
  assert.equal(hits[0].field, "Notes");
  assert.equal(hits[0].snippet, notes);
  const [body] = await searchWorkspace(root, root, "Deliveries");
  assert.equal(body.field, "Text");
  assert.ok(!body.snippet.includes(notes));
  assert.deepEqual(await searchWorkspace(root, root, "UMBERNOTE"), hits);

  await archive(root, root, "Studio");
  await rm(root, { recursive: true });
  await stale((await archived(root))[0].snapshot);
  assert.deepEqual(await searchArchives("umbernote"), hits);
});

for (const scenario of ["archived", "live"]) {
  test(
    "deletion refreshes Recent and search before and after cache rebuild: " + scenario,
    async () => {
      const root = await mkdtemp(join(home, "delete-"));
      const project = "project-" + scenario;
      await documentRoot(root, true);
      const before = "# Travel\n\nEarlier draft";
      const { key } = await writeDocument(
        root,
        "pending-12345678.md",
        before,
        project,
        "synthetic",
      );
      const current = "Current " + scenario;
      await saveDocument(root, project, key, sourceRevision(before), "# Travel\n\n" + current);
      const [{ artifactId }] = await gallery(root, project);
      assert.ok(artifactId);
      const store = join(home, "plugin-data/paseo-artifacts");
      const cache = join(store, "gallery");
      const path = join(store, sourceRevision(project), artifactId, "log.json");
      const log = JSON.parse(await readFile(path, "utf8"));
      const summary = "Earlier draft " + scenario;
      log.entries[0].summary = summary;
      await writeFile(path, JSON.stringify(log));
      const archivedOnly = scenario === "archived";
      if (archivedOnly) {
        await archive(project, root, "Trips");
        await rm(root, { recursive: true });
      }
      const list = async () =>
        recent(
          archivedOnly
            ? []
            : [{ id: "trips", label: "Trips", items: await gallery(root, project) }],
          await archived(project),
        );
      const search = async (q: string) => [
        ...(await searchArchives(q)),
        ...(archivedOnly ? [] : await searchWorkspace(root, project, q)),
      ];
      assert.equal((await list()).length, 1);
      assert.equal((await search(summary))[0]?.field, "Change");
      assert.equal((await search(current)).length, 1);
      const token = await prepareDelete(
        archivedOnly
          ? { archive: (await archived(project))[0] }
          : { root, project, key, type: "document", artifactId },
      );
      assert.equal((await search(current)).length, 1);
      await confirmDelete(token, true, async () => false);
      for (const file of await readdir(cache))
        assert.equal((await readFile(join(cache, file), "utf8")).includes(current), false);
      for (const rebuild of [false, true]) {
        if (rebuild) await rm(cache, { recursive: true, force: true });
        assert.equal((await list()).length, 0);
        assert.equal((await search(current)).length, 0);
        assert.deepEqual(await search(summary), []);
      }
    },
  );
}

test("SDK title lookup accepts only the linked design and workspace, without reading messages", async () => {
  const { chatTitles } = await import("../server/gallery-metadata");
  const agent = {
    workspaceId: "studio",
    refresh: async () => true,
    current: () => ({ title: "Island routes" }),
    metadata: {
      "paseo-artifacts.latest": {
        agentId: "guide",
        key: "map",
        workspaceId: "studio",
        rootId: sourceRevision(home),
      },
    },
  };
  const paseo = { agents: { ref: () => agent } } as unknown as Parameters<typeof chatTitles>[0];
  const titles = chatTitles(paseo, "studio", home);
  assert.equal(await titles("guide", "map", false), "Island routes");
  assert.equal(await titles("guide", "other", false), undefined);
  assert.equal(await titles("someone", "map", false), undefined);
  assert.equal(await chatTitles(paseo, "other", home)("guide", "map", true), undefined);
});

test("Change shows the full latest matching summary of this copy, including in archives", async () => {
  const project = "twins";
  const a = await mkdtemp(join(home, "first-")),
    b = await mkdtemp(join(home, "second-"));
  const key = await initialize(a, "Morning", project);
  const first = "Sketched a harbor map";
  const latest = "Replaced the old street layout with a detailed harbor map";
  const board = (name: string) =>
    '<html><body><main data-art-id="route">' + name + "</main></body></html>";
  await withSummary(first, () =>
    publish(a, key, board("One"), undefined, undefined, undefined, project),
  );
  await cp(join(a, "artifacts"), join(b, "artifacts"), { recursive: true });
  const revise = (root: string, title: string) =>
    publish(
      root,
      key,
      board(title),
      undefined,
      undefined,
      sourceRevision(board("One")),
      project,
      undefined,
      "revise",
    );
  await withSummary(latest, () => revise(a, "Two"));
  await withSummary("Removed the harbor map", () => revise(b, "Three"));
  const find = (q: string) => searchWorkspace(a, project, q);
  const [hit] = await find("HÁRBOR");
  assert.equal(hit.field, "Change");
  assert.equal(hit.snippet, latest);
  assert.equal((await find("sketched"))[0].snippet, first);
  assert.deepEqual(await find("map Replaced"), []);
  assert.deepEqual(await find("Removed"), []);
  await archive(project, a, "First");
  assert.equal((await searchArchives("harbor"))[0].snippet, latest);
});

test("document hits read as text, without Markdown syntax", async () => {
  const root = await mkdtemp(join(home, "porto-"));
  const docs = join(root, "artifacts/documents");
  await mkdir(docs, { recursive: true });
  await writeFile(
    join(docs, "porto.md"),
    "# Rainy Porto\n\n## Saturday\n\n1. **Lunch:** try a *francesinha* near [Bolhão](https://example.com) and `cash`.\n- [ ] Pack an umbrella\n> Azulejo tiles ~~everywhere~~ in snake_case_name\n",
  );
  const snippet = async (q: string) => (await searchWorkspace(root, "porto", q))[0]?.snippet;
  assert.equal(
    await snippet("francesinha"),
    // The H1 is the title, so documentText leaves it out of the text.
    "Saturday Lunch: try a francesinha near Bolhão and cash. Pack an umbrella Azulejo tiles e…",
  );
  assert.match((await snippet("lunch: try"))!, /Lunch: try/, "a phrase across bold markers still matches");
  assert.match((await snippet("umbrella"))!, /Pack an umbrella Azulejo tiles everywhere in snake_case_name/);
});

test("document cards and search show readable text across old caches and archive", async () => {
  const root = await mkdtemp(join(home, "crew-"));
  const project = "crew";
  await documentRoot(root, true);
  const short =
    "# Crew guide\n\n## Before leaving\n- **Passport**\n- `power bank`\n- [Gate A-2](https://example.org)";
  const expected = "Before leaving Passport power bank Gate A-2";
  const { key } = await writeDocument(root, "pending-12345678.md", short, project, "synthetic");
  await gallery(root, project);
  const cache = join(home, "plugin-data/paseo-artifacts/gallery");
  const path = join(cache, sourceRevision(root) + ".json");
  const rows = JSON.parse(await readFile(path, "utf8"));
  rows[0].stamp = rows[0].stamp.replace(/^v\d+:/, "v5:");
  rows[0].item.excerpt = short;
  await writeFile(path, JSON.stringify(rows));
  const [card] = await gallery(root, project);
  assert.equal(card.excerpt?.replace(/\s+/g, " "), expected);
  const query = "passport power bank";
  assert.equal((await searchWorkspace(root, project, query))[0]?.snippet, expected);
  const long = short + "\n\n" + "Line. ".repeat(70) + "\n\n**Last** `train`";
  await saveDocument(root, project, key, sourceRevision(short), long);
  assert.match((await searchWorkspace(root, project, "last train"))[0]?.snippet, /Last train$/);
  await archive(project, root, "Studio");
  await rm(root, { recursive: true });
  const [item] = await archived(project);
  assert.ok(item.excerpt?.replace(/\s+/g, " ").startsWith(expected));
  const file = join(cache, "search-" + sourceRevision(item.artifactId) + ".txt");
  await writeFile(file, sourceRevision("text-v1:" + item.snapshot) + "\n" + long);
  assert.match(
    (await searchArchives(query))[0]?.snippet,
    /^Before leaving Passport power bank Gate A-2/,
  );
});

test("archived document search drops SVG source that an older cache still holds", async () => {
  const root = await mkdtemp(join(home, "badge-"));
  const project = "badge";
  await documentRoot(root, true);
  const svg = '<svg><rect fill="red"/></svg>';
  const markdown = "# Badge\n\nHarbour pass\n\n```svg\n" + svg + "\n```\n";
  await writeDocument(root, "pending-12345678.md", markdown, project, "synthetic");
  await archive(project, root, "Studio");
  await rm(root, { recursive: true });
  const [item] = await archived(project);
  const cache = join(home, "plugin-data/paseo-artifacts/gallery");
  await mkdir(cache, { recursive: true });
  await writeFile(
    join(cache, "search-" + sourceRevision(item.artifactId) + ".txt"),
    sourceRevision("text-v3:" + item.snapshot) + "\nHarbour pass\n" + svg,
  );
  assert.deepEqual(await searchArchives("rect"), []);
  assert.equal((await searchArchives("harbour pass"))[0]?.snippet, "Harbour pass");
});

test("a 0.3 MB document of unclosed * markers doesn't stall search", async () => {
  const root = await mkdtemp(join(home, "unclosed-"));
  const docs = join(root, "artifacts/documents");
  await mkdir(docs, { recursive: true });
  await writeFile(join(docs, "notes.md"), "# Notes\n\n" + "*harbour ".repeat(33_400) + "ferry\n");
  // The first search indexes the document and the next warms the JIT; the old regex took seconds on every search.
  for (const query of ["index", "warm-up"]) await searchWorkspace(root, "unclosed", query);
  const started = performance.now();
  const hits = await searchWorkspace(root, "unclosed", "ferry");
  const elapsed = performance.now() - started;
  assert.equal(hits.length, 1);
  // Normally 1-2 ms, and up to 450 ms on an overloaded machine. The old regex took over 2 s.
  assert.ok(elapsed < 1000, `search took ${elapsed.toFixed(0)} ms`);
});
