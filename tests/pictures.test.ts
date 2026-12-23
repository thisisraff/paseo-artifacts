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
  const markdown = document(...Array.from({ length: 7 }, (_, i) => slow("left " + i)), good("left"));
  // Export has less than Paseo's 30 seconds, so here it says why it stopped.
  const left = drawnPictures(markdown, 25_000);
  await assert.rejects(drawnPictures(markdown, 500), /Export took too long\. Try again, or simplify the pictures\./);
  const next = await drawnPictures(document(good("next")));
  assert.equal(next.size, 1);
  // One slow picture may already be on its way.
  assert.ok(performance.now() - start < 8000);
  assert.equal((await left).size, 0);
  assert.ok(performance.now() - start < 25_000);
  // The good one never had its turn, so opening the document again draws it.
  assert.ok("png" in (await drawPicture(documentId(markdown), svg(good("left")))));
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
  assert.ok("png" in (await drawPicture("text", text("Za\u017c\u00f3\u0142\u0107 \u041f\u0440\u0438 \u20ac5 \u2192 \u2705 \ud83d\ude80 \u26a0\ufe0f \u2713 \u2717 \u2605 \u2606 \u25c6"))));
  for (const words of ["\u6771\u4eac", "&#x6771;&#20140;"])
    assert.deepEqual(await drawPicture("text", text(words)), { reason: "Picture not drawn. Artifacts has no font for: \u6771 \u4eac" });
  // Paseo draws this one itself in Preview, so the note is about Word.
  assert.deepEqual(await drawPicture("text", { kind: "mermaid", source: "graph TD; A[\u6771]" }), {
    reason: "Word will show this as code. Artifacts has no font for: \u6771",
  });
});

test("what the renderer would silently skip is named, and the block stays code", async () => {
  const shape = (attributes: string, css = "", more = "") =>
    `<svg viewBox="0 0 90 40"><style>${css}</style><rect width="90" height="40" ${attributes}/>${more}</svg>`;
  const refused: [string, string][] = [
    [shape("", "", '<foreignObject width="9" height="9"/>'), "foreignObject"],
    [shape('class="a"', ":root{--a:red}.a{fill:var(--a)}"), "var()"],
    [shape('style="fill:&#118;ar(--a)"'), "var()"],
    [shape('fill="oklch(70% .15 200)"'), "oklch()"],
    [shape('fill="rgb(none 0 0)"'), "rgb(none 0 0)"],
    [shape('fill="hsl(.5turn 50% 50%)"'), "hsl(.5turn 50% 50%)"],
    [shape('stroke-width="1rem"'), "the unit rem"],
    [shape('style="font:caption"'), "font: caption"],
    [shape("", "rect:nth-child(2){fill:red}"), "the selector rect:nth-child(2)"],
    [shape("", "@supports (x:y){rect{fill:red}}"), "@supports"],
    [shape('style="transform-origin:center;transform:rotate(9deg)"'), "CSS transform-origin"],
    [shape('style="transform:translate(10%, 0)"'), "% in transform"],
  ];
  for (const [source, feature] of refused)
    assert.deepEqual(await drawPicture("skipped", svg(source)), {
      reason: "Picture not drawn. Artifacts can\u2019t draw what it uses: " + feature,
    });
});

test("CSS the renderer can't read is drawn from its exact equivalent", async () => {
  const draw = async (source: string) => {
    const drawn = await drawPicture("same", svg(source));
    assert.ok("png" in drawn, source + JSON.stringify(drawn));
    return drawn.png;
  };
  const rect = (attributes: string, css = "", root = "") =>
    `<svg viewBox="0 0 90 40"${root}><style>${css}</style><rect x="5" y="5" width="50" height="30" ${attributes}/></svg>`;
  const text = (attributes: string) => `<svg viewBox="0 0 90 40"><text x="5" y="30" ${attributes}>Plan</text></svg>`;
  const pairs: [string, string][] = [
    [rect('fill="rgb(255 0 0 / .4)"'), rect('fill="#ff000066"')],
    [rect('fill="hsl(120deg 100% 50% / 40%)"'), rect('fill="#00ff0066"')],
    [rect('fill="currentcolor" color="red"'), rect('fill="red"')],
    [rect('style="transform:translate(4px, 2px)"'), rect('transform="translate(4 2)"')],
    [rect('fill="red"', "/* } */ rect:hover, rect { FILL: rgb(0 0 255) }"), rect('fill="blue"')],
    [rect('fill="red"', "@media (prefers-color-scheme: dark) { rect { fill: blue } }"), rect('fill="red"')],
    [text('style="font:italic 600 20px/1.5 system-ui"'), text('font-size="20" font-weight="700" font-style="italic"')],
    [text(""), text('font-size="16"')],
  ];
  for (const [given, plain] of pairs) assert.equal(await draw(given), await draw(plain), given);
  assert.notEqual(await draw(rect("", "", ' style="background:#0f172a"')), await draw(rect("")));
  // Text that only mentions a feature isn't one.
  await draw('<svg viewBox="0 0 9 9"><!-- oklch() --><title>var(--a)</title><text>fill:var(--a)</text></svg>');
});

const image = async (source: string) => {
  const drawn = await drawPicture("polish", svg(source));
  assert.ok("png" in drawn, source + JSON.stringify(drawn));
  return drawn.png;
};
const refusal = async (source: string) => {
  const drawn = await drawPicture("polish", svg(source));
  assert.ok("reason" in drawn, "drawn: " + source);
  return drawn.reason.replace(/^Picture not drawn\. Artifacts (?:can\u2019t draw what it uses|has no font for): /, "");
};

test("a symbol in a label leaves the rest of the label in its own font", async () => {
  // The symbol is past the right edge, so only the words before it show.
  const label = (words: string, attributes = "") =>
    `<svg viewBox="0 0 90 40"><text x="5" y="30" ${attributes}>${words}</text></svg>`;
  for (const bold of ["", 'font-weight="700"'])
    for (const end of ["\u2713", "\u2713 24", "\u2705", "\u{1f6e0}\ufe0f"])
      assert.equal(await image(label("Checks passed 24 " + end, bold)), await image(label("Checks passed 24", bold)), end + bold);
  assert.equal(await image(label("Cafe\u0301 checks \u2713")), await image(label("Caf\u00e9 checks \u2713")));
  // The accent, or what makes the symbol an emoji, can be written as a code.
  for (const words of ["Cafe&#x301; \u2713", "Cafe&#769; &#10003;&#xFE0F;"])
    assert.equal(await image(label(words)), await image(label("Caf\u00e9 \u2713")), words);
  assert.equal(await image(label("a &#60; b &#38; c \u2713")), await image(label("a &lt; b &amp; c \u2713")));
  assert.equal(await image(label("Checks\u200b passed 24 \u2713")), await image(label("Checks passed 24")));
  // Digits, which the emoji font also has.
  const start = (words: string) => `<svg viewBox="0 0 24 40"><text x="5" y="30">${words}</text></svg>`;
  assert.equal(await image(start("24 \u2705")), await image(start("24")));
});

test("joined emoji are drawn on their own, and named beside other text", async () => {
  const label = (words: string) => `<svg viewBox="0 0 90 40"><text x="5" y="30">${words}</text></svg>`;
  for (const emoji of ["\u{1f469}\u200d\u{1f4bb}", "\u{1f1f5}\u{1f1f1}", "\u{1f44d}\u{1f3fd}", "\u2764\u200d\u{1f525}"]) {
    assert.notEqual(await image(label(emoji)), await image(label("")));
    assert.equal(await refusal(label("Go " + emoji)), emoji);
  }
  assert.equal(await refusal(label("1\ufe0f\u20e3")), "1\u20e3");
});

test("font-size keywords have a browser's sizes", async () => {
  const text = (attributes: string) =>
    `<svg viewBox="0 0 200 60"><g font-size="10"><text x="5" y="50" ${attributes}>Plan</text></g></svg>`;
  for (const [word, size] of Object.entries({ "xx-small": 9, "x-small": 10, small: 13, medium: 16, large: 18, "x-large": 24, "XX-Large": 32, "xxx-large": 48, larger: 12 })) {
    const plain = await image(text(`font-size="${size}"`));
    assert.equal(await image(text(`font-size="${word}"`)), plain, word);
    assert.equal(await image(text(`style="font:${word} sans-serif"`)), plain, "font: " + word);
  }
});

test("a turn around a shape's own box is named", async () => {
  const shape = (css: string, attributes = "") =>
    `<svg viewBox="0 0 90 40"><style>rect{transform-box:fill-box;${css}}</style><rect x="30" y="10" width="20" height="9" ${attributes}/></svg>`;
  for (const source of [shape("transform:rotate(45deg)"), shape("", 'transform="rotate(45)"'), shape("", 'style="transform:scale(2)"')])
    assert.equal(await refusal(source), "transform-box: fill-box");
  // Where the box is makes no difference to these.
  await image(shape(""));
  await image(shape("transform:translate(4px, 2px)"));
});

test("equal-width digits need nothing, because the font has them", async () => {
  const text = (style: string) => `<svg viewBox="0 0 90 40"><text x="5" y="30" style="${style}">1011</text></svg>`;
  for (const style of ["font-variant-numeric:tabular-nums", "font-variant-numeric: lining-nums tabular-nums", "font-variant:tabular-nums"])
    assert.equal(await image(text(style)), await image(text("")), style);
  assert.equal(await refusal(text("font-variant-numeric:slashed-zero")), "CSS font-variant-numeric");
});

test("a picture that fades in is drawn as it ends, or named", async () => {
  const shape = (css: string, attributes = "", more = "") =>
    `<svg viewBox="0 0 90 40"><style>${css}</style><rect class="a" id="i" x="5" y="5" width="50" height="30" ${attributes}>${more}</rect></svg>`;
  const fade = "@keyframes fade{from{opacity:0}to{opacity:1}}";
  const plain = await image(shape(""));
  for (const source of [
    shape(fade + ".a{opacity:0;animation:fade 1s ease-out .2s forwards}"),
    shape(".a{animation:fade 1s cubic-bezier(.2, 0, 0, 1) both;opacity:0}" + fade),
    shape(".a{opacity:0;animation-name:fade;animation-duration:1s;animation-fill-mode:forwards}" + fade),
    shape(fade, 'style="opacity:0;animation:fade 1s forwards"'),
    shape(fade + ".a{animation:fade 1s forwards}rect{opacity:0}", 'opacity="0"'),
    shape(".a{opacity:0;animation:rise 1s both}@keyframes rise{0%{opacity:0;transform:translateY(9px)}100%{opacity:1;transform:translateY(0)}}"),
    shape(".a{opacity:0;animation:fade 1s both, move 1s both}@keyframes move{to{transform:none}}" + fade),
    // These beat the class, but not the animation.
    shape(fade + ".a{animation:fade 1s forwards}#i{opacity:0}"),
    shape(fade + ".a{animation:fade 1s forwards}", 'style="opacity:0"'),
    // Never hidden, so it is drawn without its animation.
    shape(fade + ".a{animation:fade 1s infinite alternate}"),
  ])
    assert.equal(await image(source), plain, source);
  assert.equal(
    await image(shape(".a{fill:none;stroke:red;stroke-dasharray:160;stroke-dashoffset:160;animation:draw 2s forwards}@keyframes draw{to{stroke-dashoffset:0}}")),
    await image(shape(".a{fill:none;stroke:red;stroke-dasharray:160}")),
  );
  for (const source of [
    shape(fade + ".a{opacity:0;animation:fade 1s infinite}"),
    shape(fade + ".a{opacity:0;animation:fade 1s 2 alternate both}"),
    shape(fade + ".a{opacity:0;animation:fade 1s}"),
    shape("", 'opacity="0"').replace("</svg>", '<animate href="#i" attributeName="opacity" to="1" dur="1s" fill="freeze"/></svg>'),
    shape("", 'opacity="0"', '<animate attributeName="opacity" from="0" to="1" dur="1s" fill="freeze"/>'),
    shape("", 'style="opacity:0"', '<set attributeName="opacity" to="1" begin="1s"/>'),
  ])
    assert.equal(await refusal(source), "an animation from opacity: 0", source);
  // Hidden on purpose, with nothing to show it.
  await image(shape(".a{opacity:0}"));
});

test("an animation is drawn on the shapes it ends on, and doubted only on a hidden one", async () => {
  const two = (css: string, one = "", other = "", inside = "") =>
    `<svg viewBox="0 0 90 40"><style>@keyframes fade{from{opacity:0}to{opacity:1}}@keyframes pulse{50%{opacity:.4}}${css}</style><g class="g"><rect class="a" width="20" height="30" ${one}>${inside}</rect><rect class="a b" x="40" width="20" height="30" ${other}/></g></svg>`;
  const first = await image(two(".b{opacity:0}"));
  const fade = ".a{opacity:0;animation:fade 1s forwards}";
  for (const source of [
    // As in a browser, the second shape has no animation left, so it stays hidden.
    two(fade + ".b{animation:none}"),
    two(".b.a{animation:none}" + fade),
    two(fade + ".b{animation-name:none}"),
    two(fade, "", 'style="animation:none"'),
    two(fade + ".g > .a + .a{animation:none}"),
    two(fade + '[x="40"]{animation:none}'),
    // A pulse changes nothing about another shape.
    two(".b{opacity:0}.a:first-child{animation:pulse 1s infinite}"),
    two(".b{opacity:0}", "", "", '<animate attributeName="opacity" values="1;.4;1" dur="1s" repeatCount="indefinite"/>'),
  ])
    assert.equal(await image(source), first, source);
  assert.equal(await image(two(fade + ".a:first-child{animation:none}")), await image(two("", 'opacity="0"')));
  // What a group hides, its shapes can show.
  assert.equal(await image(two(".g{visibility:hidden}.a{animation:v 1s both}@keyframes v{to{visibility:visible}}")), await image(two("")));
  assert.equal(await refusal(two(".g{visibility:hidden}.a{animation:v 1s infinite}@keyframes v{to{visibility:visible}}")), "an animation from visibility: hidden");
  assert.equal(await refusal(two(".b{opacity:0}.a{animation:pulse 1s infinite}")), "an animation from opacity: 0");
});

test("!important on an animated shape is named instead of drawn wrong", async () => {
  const shape = (css: string, attributes = "") =>
    `<svg viewBox="0 0 90 40"><style>@keyframes fade{from{opacity:0}to{opacity:1}}${css}</style><rect class="a" id="i" x="5" y="5" width="50" height="30" ${attributes}/></svg>`;
  for (const source of [
    // A browser keeps the important animation, so the shape fades in.
    shape(".a{opacity:0;animation:fade 1s forwards!important}#i{animation:none}"),
    shape(".a{opacity:0;animation-name:fade !important;animation-duration:1s;animation-fill-mode:forwards}"),
    // And it keeps an important opacity over the animation, so the shape stays hidden.
    shape(".a{animation:fade 1s forwards}", 'style="opacity:0!important"'),
    shape(".a{animation:fade 1s forwards}", 'style="visibility:hidden !important"'),
  ])
    assert.equal(await refusal(source), "!important on an animated shape", source);
  // Any value the keyframes change: a browser keeps the important red.
  const paint = "@keyframes paint{to{fill:blue}}.a{animation:paint 1s forwards}";
  assert.equal(await refusal(shape(paint, 'style="fill:red!important"')), "!important on an animated shape");
  assert.equal(await image(shape(paint, 'style="fill:red"')), await image(shape("", 'style="fill:blue"')));
  // Important rules for reduced motion never apply to the picture, so it is drawn as it ends.
  const calm = "@media (prefers-reduced-motion: reduce){.a{animation:none!important;opacity:1!important}}";
  assert.equal(await image(shape(calm + ".a{opacity:0;animation:fade 1s forwards}")), await image(shape("")));
  // Without an animation it is drawn as before.
  await image(shape("", 'style="opacity:.5!important"'));
});

test("a hidden shape whose animation isn't known is named, not left hidden", async () => {
  const shape = (css: string, group = "", attributes = "") =>
    `<svg viewBox="0 0 90 40"><style>${css}</style><g ${group}><rect class="a" x="5" y="5" width="50" height="30" ${attributes}/></g></svg>`;
  const fade = "@keyframes fade{from{opacity:0}to{opacity:1}}";
  for (const [source, value] of [
    [shape("@media screen{" + fade + "}.a{opacity:0;animation:fade 1s forwards}"), "opacity: 0"],
    [shape(".a{opacity:0;animation:var(--enter) 1s forwards}"), "opacity: 0"],
    [shape(".a{opacity:0;animation:pojawić 1s forwards}@keyframes pojawić{to{opacity:1}}"), "opacity: 0"],
    [shape(".a{visibility:collapse;animation:v 1s infinite}@keyframes v{to{visibility:visible}}"), "visibility: collapse"],
    [shape(".a{animation:v 1s infinite}@keyframes v{to{visibility:visible}}", 'style="visibility:hidden"', 'style="visibility:inherit"'), "visibility: hidden"],
  ])
    assert.equal(await refusal(source), "an animation from " + value, source);
  // Hidden on purpose, or never hidden: drawn as before.
  await image(shape(".a{opacity:0;animation:none}"));
  await image(shape(".a{animation:var(--enter) 1s forwards}"));
});

test("checking hostile CSS takes time in proportion to its size", async () => {
  const long = 200_000;
  for (const css of ["/*".repeat(long), "{".repeat(long), "(".repeat(long), "a,".repeat(long), "'".repeat(long + 1), "a{b:" + "1e".repeat(long), "a{fill:" + "rgb(".repeat(long)]) {
    const start = performance.now();
    await drawPicture("css", svg(`<svg viewBox="0 0 9 9"><style>${css}</style></svg>`));
    assert.ok(performance.now() - start < 2500, css.slice(0, 9));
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
  assert.match(broken.reason, /can’t draw it: .*line 2/);
  assert.doesNotMatch(broken.reason, /\n/);
  for (const source of ["", "nonsense", "flowchart LR\n" + "A-->B\n".repeat(20000)])
    assert.ok("reason" in (await mermaid(source)), source.slice(0, 20));
});

test("only a Gantt chart keeps 80% of its width, and a picture is always shown whole", async () => {
  const share = (drawn: Awaited<ReturnType<typeof drawPicture>>) => ("png" in drawn ? drawn.minWidth / drawn.width : drawn.reason);
  const near = (found: number | string, wanted: number) => assert.ok(Math.abs(+found - wanted) < 0.01, String(found));
  near(share(await mermaid("---\ntitle: Plan\n---\n%% first\ngantt\n  dateFormat YYYY-MM-DD\n  Build :a, 2027-01-04, 10d")), 0.8);
  near(share(await mermaid("flowchart LR\n  gantt --> B")), 0.6);
  near(share(await drawPicture("share", svg('<svg viewBox="0 0 900 40" aria-roledescription="gantt"/>'))), 0);
});

test("a wide diagram has enough pixels to be read at the size Preview keeps", async () => {
  const drawn = await mermaid("flowchart LR\n" + Array.from({ length: 14 }, (_, i) => `  A${i}[Step number ${i}] --> A${i + 1}`).join("\n"));
  assert.ok("png" in drawn && drawn.width > 2000, JSON.stringify(drawn).slice(0, 90));
  assert.ok(Buffer.from(drawn.png, "base64").readUInt32BE(16) >= drawn.width);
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
