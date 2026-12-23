import "./home";
import assert from "node:assert/strict";
import { test } from "node:test";
import { drawDiagram } from "../server/diagrams";
import { documentExcerpt, documentText } from "../server/gallery-text";
import { documentParts, drawingCost, drawingLimit, pictureBlocks, svgImage } from "../shared/pictures";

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

// Ten levels of four: a few lines that ask a browser for over a million shapes.
const levels = (first: string, next: (i: number) => string) =>
  `<svg viewBox="0 0 100 40">${first}${Array.from({ length: 10 }, (_, i) => next(i + 1)).join("")}</svg>`;
const rects = (attributes: string) => `<rect ${attributes} width="9" height="9"/>`.repeat(4);

test("Export refuses an SVG whose references multiply, however they are written", () => {
  const bombs = {
    use: levels('<g id="a0"><rect/></g>', (i) => `<g id="a${i}">${`<use href="#a${i - 1}"/>`.repeat(4)}</g>`),
    pattern: levels('<pattern id="a0"><rect/></pattern>', (i) => `<pattern id="a${i}">${rects(`fill="url(#a${i - 1})"`)}</pattern>`),
    inherited: levels('<pattern id="a0"><rect/></pattern>', (i) => `<pattern id="a${i}"><g style="fill:url('#a${i - 1}')">${rects("")}</g></pattern>`),
    stylesheet: levels('<pattern id="a0"><rect/></pattern>', (i) => `<style><![CDATA[.c${i}{fill:url(#a${i - 1})}]]></style><pattern id="a${i}">${rects(`class="c${i}"`)}</pattern>`),
    nestedSheet: levels('<pattern id="a0"><rect/></pattern>', (i) => `<style>@media all{*{}.c${i}:not(b){fill:url(#a${i - 1})}}</style><pattern id="a${i}">${rects(`class="c${i}"`)}</pattern>`),
    variable: levels('<pattern id="a0"><rect/></pattern>', (i) => `<pattern id="a${i}" style="--p${i}:url(#a${i - 1})">${rects(`fill="var(--p${i})"`)}</pattern>`),
    escaped: levels('<pattern id="a0"><rect/></pattern>', (i) => `<pattern id="a${i}">${rects(`style="fill:url(\\23 a${i - 1})"`)}</pattern>`),
    disguised: levels('<g id="a0"><rect/></g>', (i) => `<g id="&#97;${i}"><!-- </g> -->${`<s:use xlink:href="&#x23;a${i - 1}"/>`.repeat(4)}</g>`),
    animated: levels('<g id="a0"><rect/></g>', (i) => `<g id="a${i}">${`<use><set attributeName="href" to="#a${i - 1}"/></use>`.repeat(4)}</g>`),
    image: '<svg><image href="data:image/svg+xml,%3Csvg/%3E"/></svg>',
    deep: "<svg>" + "<g>".repeat(5000) + "</svg>",
    filters: "<svg>" + "<filter><feTurbulence/></filter>".repeat(500) + "</svg>",
  };
  for (const [name, source] of Object.entries(bombs)) assert.ok(drawingCost(source) > drawingLimit, name);
});

test("ordinary drawings cost about their size, and a loop ends", async () => {
  const icons = `<svg><defs><linearGradient id="g"><stop/><stop/></linearGradient><g id="icon"><path/><path/></g><clipPath id="c"><rect/></clipPath></defs>${'<g fill="url(#g)"><g fill="url(#g)" clip-path="url(#c)"><use href="#icon" stroke="#fff"/></g></g>'.repeat(200)}</svg>`;
  assert.ok(drawingCost(icons) < 5000, String(drawingCost(icons)));
  // As drawing apps export it: a class for each clip path.
  const clips = Array.from({ length: 60 }, (_, i) => `<clipPath id="k${i}"><rect class="r"/></clipPath><g class="c${i}"><g class="c${i}"><path/></g></g>`).join("");
  const sheet = Array.from({ length: 60 }, (_, i) => `.c${i}{clip-path:url(#k${i});}`).join("");
  assert.ok(drawingCost(`<svg><style>.r{fill:red}${sheet}</style>${clips}</svg>`) < 1000);
  assert.ok(drawingCost('<svg><g id="a"><use href="#b"/></g><g id="b"><use href="#a"/></g></svg>') < 20);
  const drawn = await drawDiagram("flowchart TD\n" + Array.from({ length: 200 }, (_, i) => `N${i} --> N${i + 1}`).join("\n"));
  assert.ok("svg" in drawn && drawingCost(drawn.svg) < drawingLimit / 4);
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
