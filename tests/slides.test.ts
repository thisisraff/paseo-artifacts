import { home } from "./home";
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { initialize, publish, preview, edit } from "../server/store";
import { manifestSchema } from "../shared/design";
import { gallery } from "../server/gallery";
import { archive, archived } from "../server/revisions";

const html = '<html><body><main data-art-id="answer">42</main></body></html>';
const screen = (id: string) => ({ id, title: id, width: 1920, height: 1080 });
const make = async () => {
  const root = await mkdtemp(join(home, "deck-"));
  const key = await initialize(root, "Field notes", root, undefined, "deck");
  const dir = join(root, "artifacts/designs", key);
  return {
    root,
    key,
    dir,
    view: () => preview(root, key),
    show: (id: string) => publish(root, key, html, undefined, screen(id)),
  };
};

test("decks are explicit, one size and listed once as designs even after archive", async () => {
  const { root, key, show, view } = await make();
  const plain = await initialize(root, "Widescreen");
  await publish(root, plain, html, undefined, screen("first"));
  const ordinary = await preview(root, plain);
  assert.equal(ordinary.kind, undefined);
  await assert.rejects(
    edit(root, plain, ordinary.revision, {
      kind: "slide",
      board: "first",
      change: { op: "notes", text: "No deck" },
    }),
    /existing slide/,
  );
  assert.equal((await view()).kind, "deck");
  assert.equal((await view()).boards[0].width, 1920);
  await assert.rejects(
    publish(root, key, html, undefined, { ...screen("bad"), height: 800 }),
    /16:9/,
  );
  await show("intro");
  await assert.rejects(
    publish(root, key, html, undefined, { ...screen("next"), width: 1280, height: 720 }),
    /1920/,
  );
  await show("finish");
  const cards = await gallery(root, root);
  assert.equal(cards.length, 2);
  assert.equal(cards.find((c) => c.key === plain)?.kind, undefined);
  assert.equal(cards.find((c) => c.key === key)?.kind, "deck");
  assert.equal(cards.find((c) => c.key === key)?.boards, 2);
  await archive(root, root, "Home");
  assert.equal((await archived(root)).filter((c) => c.kind === "deck").length, 1);
});

test("slide 101 is refused before publication and ordinary designs still stop at 24", async () => {
  const { root, key, dir, show } = await make();
  await show("intro");
  const path = join(dir, "design.json");
  const manifest = JSON.parse(await readFile(path, "utf8"));
  for (let i = 2; i <= 100; i++) {
    const id = "s" + i;
    manifest.boards.push({ ...screen(id), file: id + ".html" });
    await writeFile(join(dir, id + ".html"), html);
  }
  assert.ok(manifestSchema.safeParse(manifest).success);
  assert.ok(
    !manifestSchema.safeParse({
      ...manifest,
      kind: undefined,
      boards: manifest.boards.slice(0, 25),
    }).success,
  );
  assert.ok(
    manifestSchema.safeParse({ ...manifest, kind: undefined, boards: manifest.boards.slice(0, 24) })
      .success,
  );
  const raw = JSON.stringify(manifest);
  await writeFile(path, raw);
  await assert.rejects(publish(root, key, html, undefined, screen("extra")), /100 slides/);
  assert.equal(await readFile(path, "utf8"), raw);
  await assert.rejects(readFile(join(dir, "extra.html")), { code: "ENOENT" });
});
