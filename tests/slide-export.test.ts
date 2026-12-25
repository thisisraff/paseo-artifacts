import { home } from "./home";
import { test } from "node:test";
import assert from "node:assert/strict";
import { crc32, deflateSync } from "node:zlib";
import { unzipSync, strFromU8 } from "fflate";
import { powerpoint } from "../server/powerpoint";

import { mkdtemp, readFile, writeFile, readdir, rename, stat, symlink, unlink } from "node:fs/promises";
import { join } from "node:path";
import type { PluginRpcContract, RpcInput, RpcOutput } from "@getpaseo/plugin";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { exportDeck, chunkSize } from "../shared/slide-export";
import { initialize, publish, preview, edit } from "../server/store";
import { gallery } from "../server/gallery";
import contribute from "../index.server";

import { storePoster } from "../server/posters";
import { dataRevision } from "../server/board-data";

function chunk(name: string, content: Buffer) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(content.length);
  const data = Buffer.concat([Buffer.from(name), content]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(data));
  return Buffer.concat([length, data, crc]);
}
function picture(value = 1) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(320);
  header.writeUInt32BE(180, 4);
  header[8] = 8;
  header[9] = 6;
  const pixels = Buffer.alloc(180 * 1281, value);
  for (let y = 0; y < 180; y++) pixels[y * 1281] = 0;
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(pixels)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

test("a one-slide PowerPoint contains the original image and text notes, with deterministic ZIP and core metadata", async () => {
  const image = picture();
  const build = () => powerpoint("Blue & green", [{ image, notes: "Pause & listen\n<one> café" }]);
  const bytes = await build();
  const parts = unzipSync(bytes);
  assert.deepEqual(Buffer.from(parts["ppt/media/image-1-1.png"]), image);
  assert.match(
    strFromU8(parts["ppt/notesSlides/notesSlide1.xml"]),
    /Pause &amp; listen<\/a:t>[^]*?<\/a:p><a:p>[^]*?<a:t>&lt;one&gt; café/,
  );
  assert.match(strFromU8(parts["ppt/slides/slide1.xml"]), /cx="12192000" cy="6858000"/);
  assert.match(strFromU8(parts["docProps/core.xml"]), /2000-01-01T00:00:00Z/);
  assert.deepEqual(Object.keys(parts), Object.keys(parts).sort());
  assert.deepEqual(bytes, await build());
});

test("PowerPoint notes preserve blank lines and escaped text in separate paragraphs", async () => {
  const notes = "First\r\n\n<x> & café\rLast";
  const parts = unzipSync(await powerpoint("Tour", [{ notes, image: picture() }]));
  const xml = strFromU8(parts["ppt/notesSlides/notesSlide1.xml"]);
  const body = xml.split('<p:ph type="body"')[1].split("</p:txBody>")[0];
  assert.deepEqual(
    [...body.matchAll(/<a:p>.*?<a:t>(.*?)<\/a:t>.*?<\/a:p>/gs)].map((m) => m[1]),
    ["First", "", "&lt;x&gt; &amp; café", "Last"],
  );
});

test("each slide picture is described by its title, or by its slide number", async () => {
  const image = picture();
  const files = unzipSync(await powerpoint("Tour", [{ image, title: `Fish & "chips" <b>` }, { image }]));
  const description = (n: number) => strFromU8(files["ppt/slides/slide" + n + ".xml"]).match(/descr="([^"]*)"/)?.[1];
  assert.equal(description(1), "Fish &amp; &quot;chips&quot; &lt;b&gt;");
  assert.equal(description(2), "Slide 2");
});

test("100 slides keep image, relationship and speaker note order", async () => {
  const pages = Array.from({ length: 100 }, (_, i) => ({
    image: picture(i),
    notes: "Cue " + (i + 1),
  }));
  const files = unzipSync(await powerpoint("Tour", pages));
  assert.equal(Object.keys(files).filter((k) => k.startsWith("ppt/media/")).length, 100);
  for (const [index, { image, notes }] of pages.entries()) {
    const id = index + 1;
    assert.deepEqual(Buffer.from(files["ppt/media/image-" + id + "-1.png"]), image);
    assert.ok(
      strFromU8(files["ppt/slides/_rels/slide" + id + ".xml.rels"]).includes(
        "image-" + id + "-1.png",
      ),
    );
    assert.ok(
      strFromU8(files["ppt/notesSlides/notesSlide" + id + ".xml"]).includes(">" + notes + "<"),
    );
  }
});
test("oversize decks are refused before packaging", async () => {
  const image = Buffer.alloc(2 * 1024 * 1024);
  await assert.rejects(
    powerpoint(
      "Big",
      Array.from({ length: 100 }, () => ({ image })),
    ),
    /too large/i,
  );
});

async function fixture() {
  const root = await mkdtemp(join(home, "export-"));
  const key = await initialize(root, "Coast", root, undefined, "deck");
  const html = '<html><body><p data-art-id="port">Bay</p></body></html>';
  await publish(root, key, html, undefined, { id: "bay", width: 320, height: 180, title: "Bay" });
  await edit(root, key, (await preview(root, key)).revision, {
    kind: "slide",
    board: "bay",
    change: { op: "notes", text: "Ask for questions" },
  });
  const initial = await preview(root, key);
  const dir = join(root, "artifacts/designs");
  const path = join(dir, "coast.pptx");
  const workspace = { directory: root, refresh: async () => true, current: () => ({}) };
  const paseo = { workspaces: { ref: () => workspace } };
  let send!: (input: RpcInput<typeof exportDeck>) => Promise<RpcOutput<typeof exportDeck>>;
  const dispose = contribute({
    registerSettings: () => ({ read: async () => ({ status: "ready", values: { automatic: true } }) }),
    addHook() {
      return () => {};
    },
    handle(contract: PluginRpcContract, handler: Function) {
      if (contract.name === exportDeck.name)
        send = async (input) =>
          exportDeck.output.parse(await handler(contract.input.parse(input), { paseo }));
    },
  } as unknown as PluginServerContext);
  async function start() {
    const result = await send({
      action: "start",
      workspaceId: "qa",
      key,
      revision: initial.revision,
    });
    assert.equal(result.status, "ready", JSON.stringify(result));
    return result.ticket;
  }
  const part = (ticket: string, data: string, offset = 0, last = true) =>
    send({ action: "part", ticket, data, offset, index: 0, last });
  return {
    root,
    key,
    initial,
    dir,
    path,
    workspace,
    send,
    start,
    part,
    finish: (ticket: string) => send({ action: "finish", ticket }),
    dispose,
  };
}

test("only a complete ordered upload publishes a sibling of the deck, without touching the deck or history", async (t) => {
  const f = await fixture();
  t.after(f.dispose);
  const image = picture().toString("base64");
  const ticket = await f.start();
  assert.equal((await f.part(ticket, image.slice(0, 32), 0, false)).status, "ok");
  assert.deepEqual(await readdir(f.dir), [f.key]);
  assert.equal((await f.part(ticket, image.slice(32), 32)).status, "ok");
  assert.deepEqual(await readdir(f.dir), [f.key]);
  assert.deepEqual(await f.finish(ticket), {
    status: "exported",
    file: "artifacts/designs/" + "coast.pptx",
  });
  const saved = await readFile(f.path);
  assert.match(strFromU8(unzipSync(saved)["ppt/notesSlides/notesSlide1.xml"]), /Ask for questions/);
  const again = await f.start();
  await f.part(again, image);
  assert.equal((await f.finish(again)).status, "exported");
  assert.deepEqual(await readFile(f.path), saved);
  assert.deepEqual(await preview(f.root, f.key), f.initial);
  assert.equal((await gallery(f.root, f.root)).length, 1);
});

test("invalid, incomplete, out-of-order, redirected and stale exports leave no partials and preserve previous output", async (t) => {
  const f = await fixture();
  t.after(f.dispose);
  const original = Buffer.from("previous export");
  const data = picture().toString("base64");
  const first = await f.start();
  await f.part(first, data);
  assert.equal((await f.finish(first)).status, "exported");
  await writeFile(f.path, original);
  const bad = await f.start();
  assert.equal((await f.part(bad, data.slice(0, -12))).status, "failed");
  assert.equal((await f.finish(bad)).status, "failed");
  const missing = await f.start();
  assert.equal((await f.finish(missing)).status, "failed");
  const next = await f.start();
  assert.equal((await f.part(next, data, 4)).status, "failed");
  assert.deepEqual(await readFile(f.path), original);
  const blocked = await f.start();
  await f.part(blocked, data);
  await unlink(f.path);
  const other = join(f.root, "other");
  await writeFile(other, original);
  await symlink(other, f.path);
  assert.equal((await f.finish(blocked)).status, "failed");
  assert.deepEqual(await readFile(other), original);
  await unlink(f.path);
  await writeFile(f.path, original);
  const stale = await f.start();
  await f.part(stale, data);
  await edit(f.root, f.key, f.initial.revision, {
    kind: "slide",
    board: "bay",
    change: { op: "notes", text: "Changed" },
  });
  assert.equal((await f.finish(stale)).status, "failed");
  assert.deepEqual(await readFile(f.path), original);
  assert.deepEqual((await readdir(f.dir)).sort(), [f.key, "coast.pptx"]);
});

test("a workspace lost during final validation removes even the staged file", async (t) => {
  const f = await fixture();
  t.after(f.dispose);
  const ticket = await f.start();
  await f.part(ticket, picture().toString("base64"));
  f.workspace.refresh = async () => false;
  assert.equal((await f.finish(ticket)).status, "failed");
  assert.deepEqual(await readdir(f.dir), [f.key]);
});

test("a browser-sized upload can cross 4 MiB without a large RPC", async (t) => {
  const f = await fixture();
  t.after(f.dispose);
  const base = picture();
  const bytes = Buffer.concat([
    base.subarray(0, 33),
    chunk("teSt", Buffer.alloc(4 * 1024 * 1024)),
    base.subarray(33),
  ]);
  const data = bytes.toString("base64");
  const ticket = await f.start();
  assert.ok(
    !exportDeck.input.safeParse({ action: "part", ticket, index: 0, offset: 0, data, last: true })
      .success,
  );
  for (let i = 0; i < data.length; i += chunkSize) {
    const piece = data.slice(i, i + chunkSize);
    assert.ok(
      Buffer.byteLength(
        JSON.stringify({ action: "part", ticket, index: 0, offset: i, data: piece, last: false }),
      ) <
        4 * 1024 * 1024,
    );
    assert.equal((await f.part(ticket, piece, i, i + piece.length === data.length)).status, "ok");
  }
  assert.equal((await f.finish(ticket)).status, "exported");
  assert.deepEqual(
    Buffer.from(unzipSync(await readFile(f.path))["ppt/media/image-1-1.png"]),
    bytes,
  );
});

test("interactive slides require the validated still for the current source", async (t) => {
  const f = await fixture();
  t.after(f.dispose);
  const screen = { id: "bay", width: 320, height: 180, title: "Bay", mode: "interactive" as const };
  const source =
    '<html><body><main data-art-id="stage"></main><script>document.title="Bay"</script></body></html>';
  await publish(f.root, f.key, source, undefined, screen, f.initial.boards[0].sourceRevision);
  async function begin() {
    const current = await preview(f.root, f.key);
    return f.send({ action: "start", workspaceId: "qa", key: f.key, revision: current.revision });
  }
  const missing = await begin();
  assert.equal(missing.status, "failed");
  assert.match(missing.message, /Slide 1.*Bay.*Run and save still/);
  assert.equal(missing.missingStill, "bay");
  const hash = (await preview(f.root, f.key)).boards[0].sourceRevision!;
  await storePoster(f.root, f.key, "bay", hash, {
    html: '<html><body><p data-art-id="stage">Still</p></body></html>',
    width: 320,
    height: 180,
  });
  const ok = await begin();
  assert.equal(ok.status, "ready");
  await f.send({ action: "cancel", ticket: ok.ticket });
  assert.equal((await f.finish(ok.ticket)).status, "failed");
  await publish(f.root, f.key, source.replace("Bay", "Port"), undefined, screen, hash);
  assert.equal((await begin()).status, "failed");
  assert.deepEqual(await readdir(f.dir), [f.key]);
});

test("an export whose saved data changed midway is refused, unless no slide uses that data", async (t) => {
  const f = await fixture();
  t.after(f.dispose);
  const state = join(f.dir, f.key, "state.json");
  const save = async (total: number) => {
    const raw = JSON.stringify({ version: 1, data: { total } });
    await writeFile(state, raw);
    return dataRevision(raw);
  };
  const image = picture().toString("base64");
  const begin = async () => {
    const { revision } = await preview(f.root, f.key);
    const started = await f.send({ action: "start", workspaceId: "qa", key: f.key, revision });
    assert.equal(started.status, "ready", JSON.stringify(started));
    return started.ticket;
  };
  const upload = async (ticket: string, index: number) =>
    assert.equal(
      (await f.send({ action: "part", ticket, data: image, offset: 0, index, last: true })).status,
      "ok",
    );

  const plain = await begin();
  await upload(plain, 0);
  await save(1);
  assert.equal((await f.finish(plain)).status, "exported");
  await unlink(f.path);

  const source =
    '<html><body><main data-art-id="stage"></main><script>boardData.get("total")</script></body></html>';
  const ids = ["first", "second"];
  for (const id of ids)
    await publish(f.root, f.key, source, undefined, { id, width: 320, height: 180, title: id, mode: "interactive" });
  const capture = async (total: number) => {
    const taken = await save(total);
    const { boards } = await preview(f.root, f.key);
    for (const { id, sourceRevision } of boards.filter((board) => ids.includes(board.id))) {
      const html = `<html><body><p data-art-id="stage">${total}</p></body></html>`;
      await storePoster(f.root, f.key, id, sourceRevision!, { html, width: 320, height: 180 }, taken);
    }
  };
  await capture(1);
  const mixed = await begin();
  await upload(mixed, 0);
  await upload(mixed, 1);
  await capture(2);
  await upload(mixed, 2);
  const refused = await f.finish(mixed);
  assert.equal(refused.status, "failed", JSON.stringify(refused));
  assert.match(refused.message, /changed.*retry Export/);
  assert.deepEqual(await readdir(f.dir), [f.key]);

  const retry = await begin();
  for (const index of [0, 1, 2]) await upload(retry, index);
  assert.equal((await f.finish(retry)).status, "exported");
});

test("unrepresentable notes are flagged instead of publishing invalid XML", async (t) => {
  const f = await fixture();
  t.after(f.dispose);
  await edit(f.root, f.key, f.initial.revision, {
    kind: "slide",
    board: "bay",
    change: { op: "notes", text: "Cue\u000bnotes" },
  });
  const revision = (await preview(f.root, f.key)).revision;
  const result = await f.send({ action: "start", workspaceId: "qa", key: f.key, revision });
  assert.equal(result.status, "failed");
  assert.match(result.message, /Slide 1.*notes/);
  assert.deepEqual(await readdir(f.dir), [f.key]);
});

test("an exported deck describes a slide by its title, without characters XML can't hold", async (t) => {
  const f = await fixture();
  t.after(f.dispose);
  const description = async () =>
    strFromU8(unzipSync(await readFile(f.path))["ppt/slides/slide1.xml"]).match(/descr="([^"]*)"/)?.[1];
  const run = async () => {
    const { revision } = await preview(f.root, f.key);
    const started = await f.send({ action: "start", workspaceId: "qa", key: f.key, revision });
    assert.equal(started.status, "ready", JSON.stringify(started));
    await f.part(started.ticket, picture().toString("base64"));
    assert.equal((await f.finish(started.ticket)).status, "exported");
    return description();
  };
  assert.equal(await run(), "Bay");
  const manifest = join(f.dir, f.key, "design.json");
  const rename = async (title: string) =>
    writeFile(manifest, (await readFile(manifest, "utf8")).replace(/("id": ?"bay"[^}]*?"title": ?)"[^"]*"/, (_, start) => start + JSON.stringify(title)));
  await rename("Bay\u0001 & port");
  assert.equal(await run(), "Bay &amp; port");
  await rename("\u0001");
  assert.equal(await run(), "Slide 1");
});

test("a missing deck and a redirected designs directory explain why export stopped", async (t) => {
  const f = await fixture();
  t.after(f.dispose);
  const start = () =>
    f.send({ action: "start", workspaceId: "qa", key: f.key, revision: f.initial.revision });
  await rename(join(f.dir, f.key), join(f.dir, "moved"));
  const missing = await start();
  assert.equal(missing.status, "failed");
  assert.match(missing.message, /deck was moved or deleted/i);
  await rename(f.dir, f.dir + "-old");
  await symlink(f.dir + "-old", f.dir);
  const redirected = await start();
  assert.equal(redirected.status, "failed");
  assert.match(redirected.message, /designs folder/i);
});

test("#7: a deck exports under its title and never replaces another deck's or the user's .pptx", async (t) => {
  const f = await fixture();
  t.after(f.dispose);
  const manifest = join(f.dir, f.key, "design.json");
  await writeFile(manifest, JSON.stringify({ ...JSON.parse(await readFile(manifest, "utf8")), title: "Porto pitch" }));
  const other = await initialize(f.root, "Porto pitch", f.root, undefined, "deck");
  await publish(f.root, other, "<html><body><p data-art-id=\"port\">Port</p></body></html>", undefined, { id: "bay", width: 320, height: 180, title: "Bay" });
  const exportAs = async (key: string) => {
    const started = await f.send({ action: "start", workspaceId: "qa", key, revision: (await preview(f.root, key)).revision });
    assert.equal(started.status, "ready", JSON.stringify(started));
    await f.part(started.ticket, picture().toString("base64"));
    return f.finish(started.ticket);
  };
  // The later deck exports first; the earlier one must not take its file.
  assert.deepEqual(await exportAs(other), { status: "exported", file: "artifacts/designs/porto-pitch.pptx" });
  assert.equal((await stat(join(f.dir, "porto-pitch.pptx"))).mode & 0o777, 0o644 & ~process.umask(), "shareable");
  await writeFile(join(f.dir, "porto-pitch.pptx"), "edited in PowerPoint");
  assert.deepEqual(await exportAs(f.key), { status: "exported", file: "artifacts/designs/porto-pitch-2.pptx" });
  assert.equal(await readFile(join(f.dir, "porto-pitch.pptx"), "utf8"), "edited in PowerPoint");
  assert.deepEqual(await exportAs(other), { status: "exported", file: "artifacts/designs/porto-pitch.pptx" });
});
