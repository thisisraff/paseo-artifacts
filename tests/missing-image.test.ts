import "./home";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { test } from "node:test";
import { deflateSync, crc32 } from "node:zlib";
import { environmentManager, QueryClient, QueryObserver } from "@tanstack/react-query";
import { imageQuery } from "../client/images";
import { importImage, imagePart } from "../server/images";
import { imageRefs } from "../shared/images";

// Each seed gives a different valid picture of one pixel.
function picture(seed: number) {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const length = Buffer.alloc(4), sum = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, sum]);
  };
  const header = Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]);
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.from([0, seed, 0, 0]))), chunk("IEND", Buffer.alloc(0)),
  ]);
}

test("an open page finds a picture imported later, and doesn't read or redraw what it has", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "missing-image-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "here.png"), picture(1));
  await writeFile(join(root, "later.png"), picture(2));
  const here = (await importImage(root, "here.png")).src;
  // The name the file gets is known before it's here, as in a workspace from another computer.
  const later = `artifact-image:${createHash("sha256").update(picture(2)).digest("hex")}.png`;
  const html = `<img src="${here}"><img src="${later}">`;
  assert.equal(imageRefs(html).length, 2);

  environmentManager.setIsServer(() => false);
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  const asked: string[] = [];
  const read = ({ image, offset }: { image: string; offset: number }) => (asked.push(image), imagePart(image, offset));
  const client = new QueryClient();
  t.after(() => client.clear());
  const viewer = new QueryObserver(client, imageQuery(html, read));
  let blanked = false;
  t.after(viewer.subscribe(({ isLoading, data }) => { blanked ||= !!data && isLoading; }));
  const settle = async () => {
    do { t.mock.timers.tick(1); for (let i = 0; i < 20; i++) await setImmediate(); } while (client.isFetching());
  };
  const count = (ref: string) => asked.filter((image) => image === ref).length;

  await settle();
  const first = viewer.getCurrentResult().data!;
  assert.equal(first[here], picture(1).toString("base64"));
  assert.equal(first[later], null);
  t.mock.timers.tick(5000);
  await settle();
  assert.equal(count(later), 2, "a missing picture is looked for again");
  assert.equal(viewer.getCurrentResult().data, first, "the page isn't redrawn for the same pictures");

  // The page itself stays the same.
  assert.equal((await importImage(root, "later.png")).src, later);
  t.mock.timers.tick(5000);
  await settle();
  const found = viewer.getCurrentResult().data!;
  assert.equal(found[later], picture(2).toString("base64"));
  assert.equal(found[here], first[here]);
  assert.equal(blanked, false);

  t.mock.timers.tick(60_000);
  await settle();
  t.after(new QueryObserver(client, imageQuery(html, read)).subscribe(() => {}));
  await settle();
  assert.equal(count(later), 3, "nothing is read once every picture is here");
  assert.equal(count(here), 1, "a found picture is read once");
});
