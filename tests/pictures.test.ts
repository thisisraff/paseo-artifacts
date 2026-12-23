import "./home";
import assert from "node:assert/strict";
import { test } from "node:test";
import { drawnPictures, drawPicture } from "../server/pictures";
import { documentExcerpt, documentText } from "../server/gallery-text";
import { documentId, documentParts, pictureBlocks, svgImage } from "../shared/pictures";

test("a document without pictures stays one untouched piece", () => {
  const markdown = "# Plan\r\n\n```js\nconst svg = 1;\n```\n\n[a]: https://example.org\n";
  assert.deepEqual(documentParts(markdown), [{ text: markdown }]);
});

test("pictures split a document in order, and links keep their definitions in every piece", () => {
  const parts = documentParts(
    "# Plan\n\nSee [run][r].\n\n```mermaid\ngraph TD; A-->B\n```\n\nMiddle.\n\n```SVG\n<svg/>\n```\n\nEnd [run][r].\n\n````md\n```svg\nquoted\n```\n````\n\n[r]: https://example.org\n",
  );
  assert.deepEqual(parts.map((p) => p.picture?.source), [undefined, "graph TD; A-->B", undefined, "<svg/>", undefined]);
  for (const part of parts) if (!part.picture) assert.match(part.text, /\n\n\[r\]: https:\/\/example\.org/);
  assert.match(parts[4].text, /End \[run\]\[r\][^]*quoted/);
});

test("a picture inside a list or quote is drawn there, and the numbers go on", () => {
  const block = (indent: string) => `${indent}\`\`\`mermaid\n${indent}graph TD\n${indent}\`\`\`\n`;
  const show = (markdown: string) =>
    documentParts(markdown).map((p) => (p.picture ? "[" + p.picture.source + "]" : p.text.trimEnd()));
  assert.deepEqual(show(`1. One\n2. Two\n\n   More\n\n${block("   ")}\n   After\n3. Three\n\nEnd`), [
    "1. One\n2. Two\n\n   More", "[graph TD]", "After\n\n3. Three\n\n\nEnd",
  ]);
  assert.deepEqual(show(`> Quote\n>\n${block("> ")}> Rest\n`), ["> Quote", "[graph TD]", "> Rest"]);
  assert.deepEqual(show(`- ${block("  ").trimStart()}`), ["-", "[graph TD]"]);
  assert.deepEqual(show(`- A\n  - B\n\n${block("    ")}`), ["- A\n  - B", "[graph TD]"]);
});

test("Preview and Word stop at the same hundred pictures", async () => {
  const many = Array.from({ length: 101 }, (_, i) => `\`\`\`svg\n<svg id="n${i}"/>\n\`\`\`\n`).join("\n");
  const shown = documentParts(many).filter((p) => !p.over).map((p) => p.picture!.source);
  assert.equal(shown.length, 100);
  assert.deepEqual([...(await drawnPictures(many)).keys()], shown);
});

test("reading a hostile document stays quick, because nothing can interrupt it", () => {
  const long = 300_000;
  const start = performance.now();
  for (const source of [
    "<svg ".repeat(long), "<svg>" + "<title ".repeat(long), "<svg>" + "<title>".repeat(long), "<svg>" + "<!--".repeat(long),
    "<svg><style>" + "a".repeat(long) + "</style></svg>", "<svg " + "a='".repeat(long), "<svg" + " width".repeat(long), "<svg" + " ".repeat(long),
  ]) {
    documentId(source);
    documentParts("```svg\n" + source + "\n```\n");
    svgImage(source);
  }
  // Anything that rereads the text at each step would take minutes.
  assert.ok(performance.now() - start < 5000);
});

// Thousands of blurs over the whole picture. The renderer has no limit of its own for these.
const slow = (name: string) =>
  `<svg viewBox="0 0 800 800"><title>${name}</title>${'<rect width="800" height="800" style="filter:blur(60px) blur(60px) drop-shadow(0 0 40px red)"/>'.repeat(4000)}</svg>`;
const good = (name: string) => `<svg viewBox="0 0 30 20"><title>${name}</title><rect width="30" height="20" fill="red"/></svg>`;
const svg = (source: string) => ({ kind: "svg" as const, source });
const document = (...sources: string[]) => sources.map((source) => "```svg\n" + source + "\n```\n").join("\n");

test("a picture that never finishes stays code, and nothing else waits for it", async () => {
  let held = 0;
  let last = performance.now();
  const ticks = setInterval(() => {
    const now = performance.now();
    held = Math.max(held, now - last);
    last = now;
  }, 5);
  const markdown = document(good("A"), slow("B"), good("C"), good("D"));
  const drawn = await drawnPictures(markdown);
  clearInterval(ticks);
  assert.deepEqual([...drawn.values()].map((p) => p.title), ["A", "C", "D"]);
  assert.ok(held < 1000, `the plugin was held up for ${held} ms`);
  // Word asks again after Preview, and gets the same answers at once.
  const start = performance.now();
  assert.deepEqual([...(await drawnPictures(markdown)).keys()], [...drawn.keys()]);
  assert.ok(performance.now() - start < 1000);
});

test("leaving a slow document lets the next one draw first, and a document has 15 seconds at most", async () => {
  const start = performance.now();
  const left = drawnPictures(document(...Array.from({ length: 7 }, (_, i) => slow("left " + i)), good("left")));
  const next = await drawnPictures(document(good("next")));
  assert.equal(next.size, 1);
  // One slow picture may already be on its way.
  assert.ok(performance.now() - start < 8000);
  assert.equal((await left).size, 0);
  assert.ok(performance.now() - start < 25_000);
});

test("a picture's size is bounded, whatever it holds", async () => {
  const noise = '<svg width="500" height="700"><filter id="f" x="0" y="0" width="1" height="1"><feTurbulence type="fractalNoise" baseFrequency=".9"/></filter><rect width="500" height="700" filter="url(#f)"/></svg>';
  for (const source of [noise, '<svg width="2000" height="1"><rect width="9" height="1"/></svg>', '<svg width="9" height="60000"><rect width="9" height="9"/></svg>']) {
    const drawn = await drawPicture("size", svg(source));
    assert.ok("png" in drawn, JSON.stringify(drawn));
    assert.ok(drawn.png.length <= 4_000_000);
    const [width, height] = [16, 20].map((at) => Buffer.from(drawn.png, "base64").readUInt32BE(at));
    assert.ok(width * height <= 4_100_000 && width >= 1 && height >= 1, width + " by " + height);
  }
});

test("a picture that asks for gigabytes is ended before it gets them", async () => {
  let most = 0;
  const watch = setInterval(() => (most = Math.max(most, process.memoryUsage.rss())), 20);
  const layers = `<svg viewBox="0 0 800 2000">${'<g opacity=".9">'.repeat(900)}<rect width="800" height="2000"/>${"</g>".repeat(900)}</svg>`;
  const before = process.memoryUsage.rss();
  assert.match(JSON.stringify(await drawPicture("layers", svg(layers))), /too long to draw/);
  clearInterval(watch);
  assert.ok(most - before < 2e9, Math.round((most - before) / 1e6) + " MB");
  assert.ok("png" in (await drawPicture("layers", svg(good("Next")))));
});

test("a character no font has is named, not drawn as an empty box", async () => {
  const text = (words: string) => svg(`<svg viewBox="0 0 90 20"><title>\u6771</title><!-- \u4eac --><text y="15">${words}</text></svg>`);
  assert.ok("png" in (await drawPicture("text", text("Za\u017c\u00f3\u0142\u0107 \u041f\u0440\u0438 \u20ac5 \u2192 \u2705 \ud83d\ude80 \u26a0\ufe0f"))));
  for (const words of ["\u6771\u4eac", "&#x6771;&#20140;"]) {
    const drawn = await drawPicture("text", text(words));
    assert.ok("reason" in drawn);
    assert.match(drawn.reason, /no font for these characters: \u6771 \u4eac$/);
  }
});

test("Export finds nested blocks once each", () => {
  const block = "```mermaid\ngraph TD; A-->B\n```\n\n";
  assert.deepEqual(pictureBlocks(block + block + "- Step\n\n  ```svg\n  <svg/>\n  ```"), [
    { kind: "mermaid", source: "graph TD; A-->B" },
    { kind: "svg", source: "<svg/>" },
  ]);
});

test("an SVG becomes a sized standalone image, whatever its root leaves out", () => {
  const bare = svgImage('<!DOCTYPE svg><svg viewBox="0 0 320 120"><title>A "b" &amp; c</title><rect stroke-width="3" width="5"/></svg>')!;
  assert.deepEqual([bare.width, bare.height, bare.title], [320, 120, 'A "b" &amp; c']);
  assert.match(bare.svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" xmlns:xlink="[^"]+" width="320" height="120" viewBox="0 0 320 120"><title>/);
  assert.match(bare.svg, /<rect stroke-width="3" width="5"\/>/);
  const sizes: [string, number, number][] = [
    ['<svg width="50px" height="20"/>', 50, 20],
    ['<svg width="100%" viewBox="0,0,40,10"/>', 40, 10],
    ['<svg width="80" viewBox="0 0 40 10"/>', 80, 20],
    ["<svg/>", 300, 150],
    ['<svg width="0" height="-4" viewBox="0 0 0 0"/>', 300, 150],
  ];
  for (const [source, width, height] of sizes) {
    const image = svgImage(source)!;
    assert.deepEqual([image.width, image.height], [width, height], source);
    assert.equal(image.svg.match(/\sxmlns=/g)?.length, 1);
    assert.equal(image.svg.match(/\swidth=/g)?.length, 1);
  }
  assert.equal(svgImage("not a picture"), null);
});

const mermaid = (source: string) => drawPicture("diagrams", { kind: "mermaid", source });

test("a diagram is drawn without a browser, and a broken one says where", async () => {
  const drawn = await mermaid("flowchart LR\n  A[Merge] --> B[Deploy]");
  assert.ok("png" in drawn && drawn.width > 50 && drawn.title === "Diagram");
  const broken = await mermaid("flowchart LR\n  A --> --> [");
  assert.ok("reason" in broken);
  assert.match(broken.reason, /can’t draw this diagram.*line 2/);
  assert.doesNotMatch(broken.reason, /\n/);
  for (const source of ["", "nonsense", "flowchart LR\n" + "A-->B\n".repeat(20000)])
    assert.ok("reason" in (await mermaid(source)), source.slice(0, 20));
});

test("a diagram is drawn in its own colours", async (t) => {
  // The renderer has no CSS variables, and paints what depends on one black.
  const drawn = await mermaid("flowchart LR\n  A[ ]");
  assert.ok("png" in drawn);
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: "chrome" }).catch((error) => {
    if (/is not found/.test(error.message)) return null;
    throw error;
  });
  if (!browser) return t.skip("needs Google Chrome");
  t.after(() => browser.close());
  const page = await browser.newPage();
  const pixel = await page.evaluate<number[]>(`(async () => {
    const image = new Image();
    image.src = "data:image/png;base64,${drawn.png}";
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.width; canvas.height = image.height;
    const context = canvas.getContext("2d");
    context.drawImage(image, 0, 0);
    return [...context.getImageData(image.width / 2, image.height / 2, 1, 1).data];
  })()`);
  assert.ok(pixel.slice(0, 3).every((value) => value > 200) && pixel[3] === 255, pixel.join());
});

test("a card opens with prose, and search keeps a diagram's words but no SVG markup", () => {
  const markdown = "# Flow\n\n```mermaid\ngraph TD; Merge-->Deploy\n```\n\n```svg\n<svg><path d='M0 0'/></svg>\n```\n\nIntro with `code`.\n\n```sh\nnpm ci\n```\n\nEnd";
  assert.equal(documentExcerpt(markdown), "Intro with code.\nEnd");
  assert.equal(documentText(markdown), "graph TD; Merge-->Deploy\nIntro with code.\nnpm ci\nEnd");
  const nested = "1. One\n\n   ```mermaid\n   graph TD; A-->B\n   ```\n2. Two\n\n> ```sh\n> npm ci\n> ```\n> Quoted\n";
  assert.equal(documentExcerpt(nested), "One\nTwo\nQuoted");
  assert.equal(documentText(nested), "One\ngraph TD; A-->B\nTwo\nnpm ci\nQuoted");
});
