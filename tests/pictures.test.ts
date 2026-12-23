import "./home";
import assert from "node:assert/strict";
import { test } from "node:test";
import { drawDiagram } from "../server/diagrams";
import { documentExcerpt, documentText } from "../server/gallery-text";
import { documentParts, pictureBlocks, svgImage } from "../shared/pictures";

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

test("a document asking for too many pictures leaves them to Paseo", () => {
  const many = (count: number) => Array.from({ length: count }, (_, i) => "```svg\n<svg id='" + i + "'/>\n```").join("\n\n");
  assert.equal(documentParts(many(100)).length, 100);
  assert.deepEqual(documentParts(many(101)), [{ text: many(101) }]);
});

test("reading a hostile document stays quick, because Paseo's page does it", () => {
  const long = 300_000;
  const start = performance.now();
  for (const source of [
    "<svg ".repeat(long), "<svg>" + "<title ".repeat(long), "<svg>" + "<title>".repeat(long), "<svg>" + "<!--".repeat(long),
    "<svg><style>" + "a".repeat(long) + "</style></svg>", "<svg " + "a='".repeat(long), "<svg" + " width".repeat(long), "<svg" + " ".repeat(long),
  ]) {
    documentParts("```svg\n" + source + "\n```\n");
    svgImage(source);
  }
  // Anything that rereads the text at each step would take minutes.
  assert.ok(performance.now() - start < 5000);
});

test("a picture that never finishes is left as code, and the page and the next picture carry on", async (t) => {
  const { build } = await import("esbuild");
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: "chrome" }).catch((error) => {
    if (/is not found/.test(error.message)) return null;
    throw error;
  });
  if (!browser) return t.skip("needs Google Chrome");
  t.after(() => browser.close());
  const { outputFiles } = await build({
    entryPoints: ["client/pictures.web.tsx"], bundle: true, write: false, format: "iife", globalName: "pictures", jsx: "automatic",
    plugins: [{
      name: "stubs",
      setup(b) {
        b.onResolve({ filter: /^(react|react\/jsx-runtime|@getpaseo\/plugin)$/ }, ({ path }) => ({ path, namespace: "stub" }));
        b.onLoad({ filter: /.*/, namespace: "stub" }, () => ({
          contents: "export const useEffect = 0, useState = 0, jsx = 0, jsxs = 0, defineRpc = (rpc) => rpc;",
        }));
      },
    }],
  });
  const page = await browser.newPage();
  await page.route("http://pictures.test/", (route) => route.fulfill({ contentType: "text/html", body: "<body></body>" }));
  await page.goto("http://pictures.test/");
  await page.addScriptTag({ content: outputFiles[0].text });
  // Ten levels of four ask for a million shapes. The empty twin of each ID hides that from a count.
  const levels = Array.from({ length: 10 }, (_, i) => `<g id="a${i + 1}">${`<use href="#a${i}"/>`.repeat(4)}</g>`).join("");
  const twins = Array.from({ length: 11 }, (_, i) => `<g id="a${i}"/>`).join("");
  const cards = '<filter id="s"><feDropShadow dy="2" stdDeviation="3"/></filter>' + '<rect width="60" height="50" filter="url(#s)"/>'.repeat(70);
  const blocks = [
    '<svg viewBox="0 0 30 20"><rect width="30" height="20" fill="red"/></svg>',
    `<svg viewBox="0 0 90 40"><g id="a0"><rect width="9" height="9"/></g>${levels}${twins}</svg>`,
    "<svg><g></svg>",
    `<svg viewBox="0 0 800 640">${cards}</svg>`,
  ];
  const markdown = blocks.map((b) => "```svg\n" + b + "\n```\n").join("\n");
  const result = await page.evaluate<{ drawn: number[]; again: number; held: number }>(`(async () => {
    const markdown = ${JSON.stringify(markdown)}, blocks = ${JSON.stringify(blocks)};
    let held = 0, last = performance.now();
    setInterval(() => { const now = performance.now(); held = Math.max(held, now - last); last = now; }, 10);
    const drawn = (await pictures.drawPictures(markdown)).map((p) => blocks.indexOf(p.source));
    const start = performance.now();
    await pictures.drawPictures(markdown);
    return { drawn, again: performance.now() - start, held };
  })()`);
  assert.deepEqual(result.drawn, [0, 3]);
  assert.ok(result.held < 1500, `the page was held up for ${result.held} ms`);
  assert.ok(result.again < 1000, "the second export reuses what the first found");
});

test("Export finds nested blocks once each", () => {
  const block = "```mermaid\ngraph TD; A-->B\n```\n\n";
  assert.deepEqual(pictureBlocks(block + block + "- Step\n\n  ```svg\n  <svg/>\n  ```"), [
    { kind: "mermaid", source: "graph TD; A-->B" },
    { kind: "svg", source: "<svg/>" },
  ]);
});

test("an SVG becomes a sized standalone image, whatever its root leaves out", () => {
  const decode = (source: string) => {
    const image = svgImage(source);
    return image && { ...image, uri: decodeURIComponent(image.uri.slice(image.uri.indexOf(",") + 1)) };
  };
  const bare = decode('<!DOCTYPE svg><svg viewBox="0 0 320 120"><title>A "b" &amp; c</title><rect stroke-width="3" width="5"/></svg>')!;
  assert.deepEqual([bare.width, bare.height, bare.title], [320, 120, 'A "b" &amp; c']);
  assert.match(bare.uri, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" xmlns:xlink="[^"]+" width="320" height="120" viewBox="0 0 320 120"><title>/);
  assert.match(bare.uri, /<rect stroke-width="3" width="5"\/>/);
  const sizes: [string, number, number][] = [
    ['<svg width="50px" height="20"/>', 50, 20],
    ['<svg width="100%" viewBox="0,0,40,10"/>', 40, 10],
    ['<svg width="80" viewBox="0 0 40 10"/>', 80, 20],
    ["<svg/>", 300, 150],
    ['<svg width="0" height="-4" viewBox="0 0 0 0"/>', 300, 150],
  ];
  for (const [source, width, height] of sizes) {
    const image = decode(source)!;
    assert.deepEqual([image.width, image.height], [width, height], source);
    assert.equal(image.uri.match(/\sxmlns=/g)?.length, 1);
    assert.equal(image.uri.match(/\swidth=/g)?.length, 1);
  }
  assert.equal(svgImage("not a picture"), null);
  assert.equal(svgImage("<svg>\ud800</svg>"), null);
});

test("a diagram is drawn without a browser, and a broken one says where", async () => {
  const good = await drawDiagram("flowchart LR\n  A[Merge] --> B[Deploy]");
  assert.ok("svg" in good && good.svg.includes("Deploy") && svgImage(good.svg)!.width > 50);
  const broken = await drawDiagram("flowchart LR\n  A --> --> [");
  assert.ok("error" in broken);
  assert.match(broken.error, /line 2/);
  assert.doesNotMatch(broken.error, /\n/);
  for (const source of ["", "nonsense", "flowchart LR\n" + "A-->B\n".repeat(20000)])
    assert.ok("error" in (await drawDiagram(source)), source.slice(0, 20));
});

test("a diagram can't carry scripts, handlers or script links into its SVG", async () => {
  const drawn = await drawDiagram(
    '%%{init: {"securityLevel":"loose","themeCSS":"@import url(http://evil.test/x.css)"}}%%\nflowchart LR\n  A["<img src=x onerror=alert(1)>"] --> B["<script>alert(1)</script>"]\n  click A href "javascript:alert(1)"\n  click B call foo()',
  );
  assert.ok("svg" in drawn);
  assert.doesNotMatch(drawn.svg, /<script|<img|<foreignObject|\son\w+=(?![^<]*<\/t)|href="javascript|@import/i);
});

test("the same diagram is drawn once while it is recent", () => {
  assert.equal(drawDiagram("graph TD; A-->B"), drawDiagram("graph TD; A-->B"));
  assert.notEqual(drawDiagram("graph TD; A-->B"), drawDiagram("graph TD; A-->C"));
});

test("a card opens with prose, and search keeps a diagram's words but no SVG markup", () => {
  const markdown = "# Flow\n\n```mermaid\ngraph TD; Merge-->Deploy\n```\n\n```svg\n<svg><path d='M0 0'/></svg>\n```\n\nIntro with `code`.\n\n```sh\nnpm ci\n```\n\nEnd";
  assert.equal(documentExcerpt(markdown), "Intro with code.\nEnd");
  assert.equal(documentText(markdown), "graph TD; Merge-->Deploy\nIntro with code.\nnpm ci\nEnd");
  const nested = "1. One\n\n   ```mermaid\n   graph TD; A-->B\n   ```\n2. Two\n\n> ```sh\n> npm ci\n> ```\n> Quoted\n";
  assert.equal(documentExcerpt(nested), "One\nTwo\nQuoted");
  assert.equal(documentText(nested), "One\ngraph TD; A-->B\nTwo\nnpm ci\nQuoted");
});
