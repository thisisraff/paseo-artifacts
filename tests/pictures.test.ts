import "./home";
import assert from "node:assert/strict";
import { test } from "node:test";
import { drawDiagram } from "../server/diagrams";
import { documentText } from "../server/gallery-text";
import { documentParts, pictureBlocks, svgImage } from "../shared/pictures";

test("a document without pictures stays one untouched piece", () => {
  const markdown = "# Plan\r\n\n```js\nconst svg = 1;\n```\n\n[a]: https://example.org\n";
  assert.deepEqual(documentParts(markdown), [{ text: markdown, diagrams: [] }]);
});

test("pictures split a document in order, and links keep their definitions in every piece", () => {
  const parts = documentParts(
    "# Plan\n\nSee [run][r].\n\n```mermaid\ngraph TD; A-->B\n```\n\n1. Step\n\n   ```mermaid\n   nested\n   ```\n\n```SVG\n<svg/>\n```\n\nEnd [run][r].\n\n````md\n```svg\nquoted\n```\n````\n\n[r]: https://example.org\n",
  );
  assert.deepEqual(
    parts.map((p) => [p.svg, p.diagrams]),
    [[undefined, []], [undefined, ["graph TD; A-->B"]], [undefined, ["nested"]], ["<svg/>", []], [undefined, []]],
  );
  for (const part of parts) assert.match(part.text, /\n\n\[r\]: https:\/\/example\.org/);
  assert.match(parts[4].text, /End \[run\]\[r\][^]*quoted/);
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

test("a Library card and search leave SVG markup out but keep a diagram's words", () => {
  const text = documentText("# Flow\n\nIntro\n\n```svg\n<svg><path d='M0 0'/></svg>\n```\n\n```mermaid\ngraph TD; Merge-->Deploy\n```");
  assert.equal(text, "Intro\ngraph TD; Merge-->Deploy");
});
