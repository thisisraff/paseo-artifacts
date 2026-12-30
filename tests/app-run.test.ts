import { home } from "./home";
import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, symlink, unlink, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { BoardValidationError, ChangedDesign } from "../server/files";
import { readArchive } from "../server/library";
import { crashPoster, loadPoster, readStill, storePoster } from "../server/posters";
import { formatSchema, inspectArchive } from "../shared/library";
import { quickLook } from "../server/quick-look";
import { readBoard } from "../server/read-board";
import { archive, archived, commit, posterDirectory } from "../server/revisions";
import { edit, initialize, openApp, preview, publish, sourceRevision, updatePins } from "../server/store";

const app = (title: string) => `export default function App() {
  return <h1 data-art-id="app">${title}</h1>;
}
`;
const screen = { id: "sales", title: "Sales", width: 1000, height: 700, mode: "component" as const };
const shot = (text: string) => ({ html: `<html><body><h1 data-art-id="app">${text}</h1></body></html>`, width: 1000, height: 700 });

const neverWorked = { html: "", width: 1, height: 1, needsFix: true };

async function studio(...versions: string[]) {
  const root = await mkdtemp(join(home, "run-"));
  const key = await initialize(root, "Sales");
  let base: string | undefined;
  for (const [i, source] of versions.entries())
    base = (
      await publish(root, key, source, "Sales", screen, base, root, undefined, i ? "turn-" + i : undefined)
    ).sourceRevision;
  const file = join(root, "artifacts/designs", key, "sales.tsx");
  const board = async () => (await preview(root, key)).boards[0];
  const open = async () => openApp(root, key, "sales", (await board()).sourceRevision!);
  return { root, key, file, board, open };
}

test("the studio opens the saved App and nothing else", async () => {
  const { root, key, board, open } = await studio(app("One"));
  const page = await board();
  assert.deepEqual([page.html, page.error, (page as { source: string }).source], [null, null, app("One")]);
  const { code, revision, savedAt } = await open();
  assert.match(code!, /One/);
  assert.equal(revision, page.sourceRevision);
  assert.equal(savedAt, undefined);
  await assert.rejects(openApp(root, key, "sales", "0".repeat(64)));
  await assert.rejects(openApp(root, key, "other", page.sourceRevision!));
});

test("a hand edit that doesn't compile opens the last version that did", async () => {
  const { file, board, open } = await studio(app("One"), app("Two"));
  await writeFile(file, app("Three").replace("</h1>", ""));
  const page = await board();
  assert.match(page.error!, /^Syntax error at line \d+, column \d+/);
  const { code, revision, savedAt } = await open();
  assert.match(code!, /Two/);
  assert.equal(revision, sourceRevision(app("Two")));
  assert.ok(Date.now() - savedAt! < 60_000);
  await unlink(file);
  assert.match((await board()).error!, /sales\.tsx is missing or empty/);
  assert.match((await open()).code!, /Two/);
});

test("an App that never compiled has nothing to open", async () => {
  const { root, key, file, board } = await studio(app("One"));
  const broken = "export default () => <p>";
  await writeFile(file, broken);
  // History that Artifacts never wrote for this copy, as after a clone.
  const manifest = join(root, "artifacts/designs", key, "design.json");
  await writeFile(manifest, (await readFile(manifest, "utf8")).replace(/"artifactId": "[^"]+",/, ""));
  assert.deepEqual(await openApp(root, key, "sales", (await board()).sourceRevision!), {
    code: null, revision: undefined, savedAt: undefined,
  });
});

test("the still stays on the last good run, and says when the App needs a fix", async () => {
  const { root, key, file, board } = await studio(app("One"), app("Two"));
  const [one, two] = [app("One"), app("Two")].map(sourceRevision);
  const still = async () => {
    const poster = await loadPoster(root, key, "sales");
    return poster && [poster.html.match(/<h1[^>]*>(.*?)</)?.[1], poster.needsFix];
  };
  // It never ran.
  assert.equal(await still(), null);
  assert.equal(await readStill(root, key, "sales"), null);
  assert.equal(await crashPoster(root, key, "sales", two), true);
  assert.equal(await still(), null);
  assert.deepEqual(await readStill(root, key, "sales"), neverWorked, "it never worked");
  await storePoster(root, key, "sales", two, shot("Two"));
  assert.deepEqual(await still(), ["Two", undefined]);
  // Running it again without a crash clears the mark.
  assert.equal(await crashPoster(root, key, "sales", two), true);
  assert.deepEqual(await still(), ["Two", true]);
  await storePoster(root, key, "sales", two, shot("Two again"));
  assert.deepEqual(await still(), ["Two again", undefined]);
  // A report about another version changes nothing.
  await assert.rejects(crashPoster(root, key, "sales", one));
  const { revision } = await preview(root, key);
  await edit(root, key, revision, { kind: "undo" });
  assert.equal((await board()).sourceRevision, one);
  assert.deepEqual(await still(), ["Two again", undefined], "not run since, so the last good still");
  await writeFile(file, app("Three").replace("</h1>", ""));
  assert.deepEqual(await still(), ["Two again", true]);
  const phone = await readBoard(root, key, 0);
  assert.deepEqual([phone.interactive, phone.capture?.width], [true, 1000]);
});

test("the phone dates an App's older still, and a crash report doesn't change when it was saved", async () => {
  const { root, key, file } = await studio(app("One"), app("Two"));
  const two = sourceRevision(app("Two"));
  await storePoster(root, key, "sales", two, shot("Two"));
  const current = await readBoard(root, key, 0);
  assert.deepEqual([current.staleSavedAt, current.page], [undefined, { deviceWidth: false }]);
  const path = join(
    await posterDirectory(sourceRevision(await realpath(root)), false),
    sourceRevision(JSON.stringify([key, "sales"])) + ".json",
  );
  const saved = new Date("2026-04-01T10:00:00Z");
  await utimes(path, saved, saved);
  await writeFile(file, app("Three"));
  const older = await readBoard(root, key, 0);
  assert.match(older.capture!.html, />Two</);
  assert.equal(older.staleSavedAt, saved.getTime());
  await crashPoster(root, key, "sales", sourceRevision(app("Three")));
  const crashed = await readBoard(root, key, 0);
  assert.deepEqual([crashed.capture?.needsFix, crashed.staleSavedAt], [true, saved.getTime()]);
});

test("an App whose first version can't compile needs a fix, without a still", async () => {
  const { root, key, file } = await studio(app("One"));
  await writeFile(file, "export default () => <p>");
  assert.deepEqual(await readStill(root, key, "sales"), neverWorked);
});

test("Quick look says an App that never worked needs a fix", async () => {
  const { root, key, file } = await studio(app("One"));
  const { artifactId } = JSON.parse(await readFile(join(root, "artifacts/designs", key, "design.json"), "utf8"));
  const source = { root, project: root, key, type: formatSchema.enum.design, artifactId, workspaceId: "studio" };
  const capture = async () => (await quickLook(source as never, false)).capture;
  assert.equal(await capture(), null, "it never ran");
  await crashPoster(root, key, "sales", sourceRevision(app("One")));
  assert.deepEqual(await capture(), neverWorked, "it crashed");
  await writeFile(file, "export default () => <p>");
  assert.deepEqual(await capture(), neverWorked, "it doesn't compile");
});

test("an App whose source file is empty needs a fix in Quick look and the archive", async () => {
  const captures = async (still: boolean) => {
    const { root, key, file } = await studio(app("One"));
    if (still) await storePoster(root, key, "sales", sourceRevision(app("One")), shot("One"));
    const dir = await realpath(join(root, "artifacts/designs", key));
    const design = await readFile(join(dir, "design.json"), "utf8");
    const { artifactId } = JSON.parse(design);
    const source = { root, project: root, key, type: formatSchema.enum.design, artifactId, workspaceId: "studio" };
    await writeFile(file, "");
    const look = (await quickLook(source as never, false)).capture;
    // History can have recorded the empty file too.
    const files = { "design.json": design, "sales.tsx": "" };
    await commit(dir, root, root, artifactId, "text", files, { ...files }, undefined, { observed: true });
    await archive(root, root, "Studio");
    const item = (await archived()).find((entry) => entry.artifactId === artifactId)!;
    return [look, inspectArchive.output.parse(await readArchive(item, 0)).capture];
  };
  assert.deepEqual(await captures(false), [neverWorked, neverWorked], "without a still");
  for (const capture of await captures(true)) {
    assert.deepEqual([capture?.needsFix, capture?.width], [true, 1000], "with a still");
    assert.match(capture!.html, />One</);
  }
});

test("the phone keeps the last good still of an App whose source file is empty", async () => {
  const { root, key, file } = await studio(app("One"));
  await storePoster(root, key, "sales", sourceRevision(app("One")), shot("One"));
  await writeFile(file, "");
  const { interactive, capture } = await readBoard(root, key, 0);
  assert.deepEqual([interactive, capture?.needsFix], [true, true]);
  assert.match(capture!.html, />One</);
});

test("a full render repairs an App whose file is empty or gone, with every check still in place", async () => {
  for (const damage of [(file: string) => writeFile(file, ""), unlink]) {
    const { root, key, file, board } = await studio(app("One"));
    const save = (source: string, base?: string) => publish(root, key, source, undefined, screen, base, root, undefined, "fix");
    await damage(file);
    const base = (await board()).sourceRevision!;
    const now = () => readFile(file, "utf8").catch(() => null);
    const damaged = await now();
    await assert.rejects(save(app("Two")), ChangedDesign);
    await assert.rejects(save(app("Two"), sourceRevision(app("One"))), ChangedDesign);
    await assert.rejects(save("", base), BoardValidationError);
    await assert.rejects(save(app("Two").replace("</h1>", ""), base), /Syntax error/);
    await assert.rejects(save(app(`<img src="artifact-image:${"0".repeat(64)}.png" />`), base), /no imported picture/);
    assert.equal(await now(), damaged);
    await save(app("Two"), base);
    assert.equal(await now(), app("Two"));
    assert.equal((await board()).error, null);
  }
});

test("a render never replaces an App file that is there but can't be read", async () => {
  const large = "x".repeat(2_000_001);
  const linked = async (file: string) => {
    await writeFile(file + ".txt", app("Linked"));
    await unlink(file);
    await symlink(file + ".txt", file);
  };
  for (const [damage, content] of [[(file: string) => writeFile(file, large), large], [linked, app("Linked")]] as const) {
    const { root, key, file, board } = await studio(app("One"));
    await damage(file);
    const { error, sourceRevision: base } = await board();
    assert.match(error!, /sales\.tsx can’t be read/);
    await assert.rejects(publish(root, key, app("Two"), undefined, screen, base), /sales\.tsx can’t be read/);
    assert.ok((await readFile(file, "utf8")) === content);
  }
});

test("pins on an App whose file is empty, gone or can't be read aren't called removed or resolved", async () => {
  const damages: ((file: string) => Promise<void>)[] = [
    (file) => writeFile(file, ""), unlink, (file) => writeFile(file, "x".repeat(2_000_001)), (file) => writeFile(file, app("One").replace("</h1>", "")),
  ];
  for (const damage of damages) {
    const { root, key, file } = await studio(app("One"));
    const pin = async () => (await preview(root, key)).pins[0];
    await updatePins(root, key, root, { kind: "pin", board: "sales", element: "app", u: 0, v: 0, text: "Shorter" });
    await updatePins(root, key, root, { kind: "receive", id: "r", pins: [{ pin: 1, generation: 0 }] });
    const resolve = () => updatePins(root, key, root, { kind: "resolve", id: "r", batch: "b", resolutions: [{ pin: 1, note: "Done" }] });
    await damage(file);
    assert.equal((await pin()).missing, false);
    assert.equal((await resolve()).length, 1, "nothing shows that it changed");
    assert.equal((await pin()).resolution, undefined);
    await writeFile(file, app("Two"));
    assert.deepEqual([(await resolve()).length, (await pin()).resolution], [0, "Done"]);
    await writeFile(file, app("Two").replace(' data-art-id="app"', ""));
    assert.equal((await pin()).missing, true);
  }
});

test("a pin says the agent changed nothing only when the App is still the same", async () => {
  const source = `const r: number[] = []; for (let i = 0; i < 9; i++) r.push(i);
export default () => <main>{r.length > 2 && <p data-art-id="app">{r.join()}</p>}</main>;`;
  const pinned = async (change: (source: string) => string) => {
    const { root, key, file } = await studio(source);
    await updatePins(root, key, root, { kind: "pin", board: "sales", element: "app", u: 0, v: 0, text: "Shorter" });
    await updatePins(root, key, root, { kind: "receive", id: "r", pins: [{ pin: 1, generation: 0 }] });
    await writeFile(file, change(source));
    const refused = await updatePins(root, key, root, { kind: "resolve", id: "r", batch: "b", resolutions: [{ pin: 1, note: "Done" }] });
    await updatePins(root, key, root, { kind: "end", id: "r", published: true });
    const pin = (await preview(root, key)).pins[0]!;
    assert.equal(pin.sentSource === undefined, refused.length > 0);
    return pin.resolution ?? pin.retry;
  };
  assert.equal(await pinned((s) => s), "not-applied");
  assert.equal(await pinned((s) => s.replace("push(i)", "push(i * 2)")), "Done");
  // These may change the part in ways that can't be followed, so neither claim would be true.
  assert.equal(await pinned((s) => s.replace("i < 9", "i < 5")), "unverified");
  assert.equal(await pinned((s) => s.replace("> 2", "> 20")), "unverified");
});

test("an emptied HTML screen still refuses a render", async () => {
  const root = await mkdtemp(join(home, "run-"));
  const key = await initialize(root, "Page");
  const page = { ...screen, id: "page", mode: "static" as const };
  await publish(root, key, shot("One").html, "Page", page);
  const { file } = (await preview(root, key)).boards[0];
  await writeFile(join(root, "artifacts/designs", key, file), "");
  await assert.rejects(publish(root, key, shot("Two").html, undefined, page, sourceRevision("")), ChangedDesign);
});

test("an App without a single data-art-id gets a still too", async () => {
  const { root, key } = await studio("export default function App() { return <p>bare</p>; }");
  const revision = sourceRevision("export default function App() { return <p>bare</p>; }");
  await storePoster(root, key, "sales", revision, { ...shot(""), html: "<html><body><p>bare</p></body></html>" });
  assert.match((await loadPoster(root, key, "sales"))!.html, /bare/);
});

test("Quick look and archives show the last good still, never the source", async () => {
  const { root, key } = await studio(app("One"), app("Two"));
  await storePoster(root, key, "sales", sourceRevision(app("Two")), shot("Two"));
  await crashPoster(root, key, "sales", sourceRevision(app("Two")));
  const artifactId = JSON.parse(await readFile(join(root, "artifacts/designs", key, "design.json"), "utf8")).artifactId;
  const source = { root, project: root, key, type: formatSchema.enum.design, artifactId, workspaceId: "studio" };
  const look = await quickLook(source as never, false);
  assert.deepEqual([look.capture?.needsFix, look.capture?.width], [true, 1000]);
  assert.equal((await quickLook(source as never, true)).capture, null, "the previous version never ran");
  await archive(root, root, "Studio");
  const item = (await archived()).find((entry) => entry.artifactId === artifactId)!;
  const kept = inspectArchive.output.parse(await readArchive(item, 0));
  assert.deepEqual([kept.capture?.needsFix, kept.capture?.width], [true, 1000]);
  assert.doesNotMatch(JSON.stringify([look, kept]), /export default/);
});

test("an archived App that never worked says so on its card and in its dialog", async () => {
  const capture = async (crash: boolean, cover: boolean) => {
    const { root, key } = await studio(app("One"));
    if (crash) await crashPoster(root, key, "sales", sourceRevision(app("One")));
    const { artifactId } = JSON.parse(await readFile(join(root, "artifacts/designs", key, "design.json"), "utf8"));
    await archive(root, root, "Studio");
    const item = (await archived()).find((entry) => entry.artifactId === artifactId)!;
    return inspectArchive.output.parse(await readArchive(item, 0, cover)).capture;
  };
  assert.equal(await capture(false, true), null, "it never ran");
  assert.deepEqual(await capture(true, true), neverWorked, "it crashed");
  assert.deepEqual(await capture(true, false), neverWorked, "its dialog says so too");
});

test("an App's still leaves out what only works while it runs", async () => {
  const { root, key, board } = await studio(app("Trip"));
  const html = `<html><body><form action="javascript:throw 1" class="flex"><input name="city" checked=""><button formaction="/x">Add</button></form>
<a href="https://example.com/x" target="_blank">Map</a><a href="#top">Top</a><img src="https://example.com/a.png" alt="Pier">
<p data-art-id="row">One</p><p data-art-id="row">Two</p><svg><circle r="4"><animate attributeName="r"></animate></circle></svg></body></html>`;
  const revision = (await board()).sourceRevision!;
  await storePoster(root, key, "sales", revision, { html, width: 800, height: 600 });
  const still = (await loadPoster(root, key, "sales"))!.html;
  assert.match(still, /<div class="flex"><input name="city" checked=""><button>Add<\/button><\/div>/);
  assert.match(still, /<a>Map<\/a><a href="#top">Top<\/a><img alt="Pier">/);
  assert.match(still, /<p data-art-id="row">One<\/p><p>Two<\/p><svg><circle r="4"><\/circle><\/svg>/);
  // Anything that could still load or run is refused, as on boards.
  await assert.rejects(storePoster(root, key, "sales", revision, { ...shot("x"), html: "<html><body><script>1</script></body></html>" }), /scripts/);
  await assert.rejects(storePoster(root, key, "sales", revision, { ...shot("x"), html: "<html><body style='background:url(https://a.b)'></body></html>" }), /inline styles/);
});

test("an App's still keeps its imported pictures", async () => {
  const { root, key, board } = await studio(app("Trip"));
  const picture = `<img src="artifact-image:${"a".repeat(64)}.png" alt="Pier">`;
  const html = `<html><body>${picture}<img src="artifact-image:nope" alt="Bad"></body></html>`;
  await storePoster(root, key, "sales", (await board()).sourceRevision!, { ...shot(""), html });
  const still = (await loadPoster(root, key, "sales"))!.html;
  assert.ok(still.includes(picture + '<img alt="Bad">'), still);
});
