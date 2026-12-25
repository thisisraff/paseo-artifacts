import "./home";
import assert from "node:assert/strict";
import { test } from "node:test";
import { Worker } from "node:worker_threads";
import { crc32, deflateSync } from "node:zlib";
import { strFromU8, unzipSync } from "fflate";
import { marked, type Token, type Tokens } from "marked";
import { drawnPictures, drawPicture } from "../server/pictures";
import { documentExcerpt, documentText } from "../server/gallery-text";
import { wordFile } from "../server/word";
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

// Every numbered item as "number text", as a Markdown renderer counts them.
function previewNumbers(markdown: string) {
  const read = (tokens: Token[]): string[] =>
    tokens.flatMap((token) => {
      if (token.type === "blockquote") return read(token.tokens!);
      if (token.type !== "list") return [];
      const { items, ordered, start } = token as Tokens.List;
      return items.flatMap((item, i) => {
        const first = item.tokens.find((t) => t.type === "text" || t.type === "paragraph");
        return [...(ordered ? [`${Number(start) + i} ${first?.raw.trimEnd() ?? ""}`] : []), ...read(item.tokens)];
      });
    });
  return documentParts(markdown).flatMap((part) => (part.picture ? [] : read(marked.lexer(part.text))));
}
async function wordNumbers(markdown: string) {
  const { data } = await wordFile(markdown, () => Promise.reject(new Error("none")), new Map());
  const files = unzipSync(data);
  const numbering = strFromU8(files["word/numbering.xml"]);
  const next = new Map<string, number>();
  return [...strFromU8(files["word/document.xml"]).matchAll(/<w:p>[^]*?<\/w:p>/g)].flatMap(([p]) => {
    const [, level, id] = /<w:ilvl w:val="(\d+)"\/><w:numId w:val="(\d+)"/.exec(p) ?? [];
    if (!id) return [];
    const abstract = new RegExp(`<w:num w:numId="${id}"[^>]*><w:abstractNumId w:val="(\\d+)"`).exec(numbering)![1];
    const list = new RegExp(`<w:abstractNum w:abstractNumId="${abstract}"[^]*?</w:abstractNum>`).exec(numbering)![0];
    const [, start, format] = new RegExp(`<w:lvl w:ilvl="${level}"[^>]*><w:start w:val="(\\d+)"/><w:numFmt w:val="(\\w+)"`).exec(list)!;
    if (format === "bullet") return [];
    const number = next.get(id) ?? Number(start);
    next.set(id, number + 1);
    const text = [...p.matchAll(/<w:t[ >][^<]*/g)].map(([t]) => t.replace(/^[^>]*>/, "")).join("");
    return [`${number} ${text.replace("&lt;svg/&gt;", "")}`];
  });
}

test("a picture in a list leaves Preview the same numbers as Word", async () => {
  const pic = (indent: string) => `\n${indent}\`\`\`svg\n${indent}<svg/>\n${indent}\`\`\`\n`;
  const lists: [string, string[]][] = [
    [`1. A\n1. B\n${pic("   ")}1. C\n1. D\n`, ["1 A", "2 B", "3 C", "4 D"]],
    [`1. A\n2. B\n${pic("   ")}3. C\n`, ["1 A", "2 B", "3 C"]],
    [`5. A\n${pic("   ")}5. B\n9. C\n`, ["5 A", "6 B", "7 C"]],
    [`0. A\n${pic("   ")}0. B\n`, ["0 A", "1 B"]],
    [`1) A\n${pic("   ")}1) B\n1) C\n`, ["1 A", "2 B", "3 C"]],
    [`1. A\n\n${pic("   ")}\n1. B\n\n   More\n\n1. C\n`, ["1 A", "2 B", "3 C"]],
    // A wider number moves what is nested below it.
    [`8. A\n${pic("   ")}8. B\n8. C\n\n   1. D\n   1. E\n8. F\n`, ["8 A", "9 B", "10 C", "1 D", "2 E", "11 F"]],
    // So does a narrower one, and markers that drift to the right.
    [`1. A\n${pic("   ")}1000. B\n\n      1. C\n1. D\n`, ["1 A", "2 B", "1 C", "3 D"]],
    [`1. A\n${pic("   ")}  1. B\n   3. C\n`, ["1 A", "2 B", "3 C"]],
    [`1.\tA\n\n\t1. B\n${pic("\t")}1.\tC\n`, ["1 A", "1 B", "2 C"]],
    // The end of a nested list is not the start of the outer one.
    [`1. A\n   1. B\n${pic("      ")}   1. C\n1. D\n1. E\n`, ["1 A", "1 B", "2 C", "2 D", "3 E"]],
    [`1. A\n${pic("   ")}\n   1. B\n   1. C\n\n1. D\n`, ["1 A", "1 B", "2 C", "2 D"]],
    [`1. A\n   1. B\n      1. C\n${pic("         ")}      1. D\n   1. E\n1. F\n`, ["1 A", "1 B", "1 C", "2 D", "2 E", "2 F"]],
    [`- A\n  1. B\n${pic("     ")}  1. C\n- D\n  1. E\n`, ["1 B", "2 C", "1 E"]],
    // Nor is it the start of a new list below it.
    [`- Setup\n${pic("  ")}\n  1. a\n  2. b\n\n1. c\n2. d\n`, ["1 a", "2 b", "1 c", "2 d"]],
    [`1. Install\n   - Mac\n${pic("     ")}\n     1. a\n     2. b\n\n   1. c\n`, ["1 Install", "1 a", "2 b", "1 c"]],
    // A link definition between two lists keeps them apart.
    [`1. A\n${pic("   ")}1. B\n\n[r]: https://example.org\n\n1. C\n`, ["1 A", "2 B", "1 C"]],
    [`- A\n${pic("  ")}- B\n`, []],
    [`> 1. A\n>\n> 1. B\n${pic("> ").replace("\n", ">\n")}>\n> 1. C\n>\n> 1. D\n`, ["1 A", "2 B", "1 C", "2 D"]],
    [`1. [ ] A\n${pic("   ")}1. [x] B\n`, ["1 A", "2 B"]],
    [`1. A\n1. ${pic("   ").trimStart()}1. C\n`, ["1 A", "2 ", "3 C"]],
  ];
  const plain = (numbers: string[]) => numbers.map((n) => n.replace(/ (?:\[[ x]\]|[\u2610\u2612]) /, " "));
  for (const [markdown, numbers] of lists) {
    assert.deepEqual(plain(await wordNumbers(markdown)), numbers, "Word: " + markdown);
    assert.deepEqual(plain(previewNumbers(markdown)), numbers, "Preview: " + markdown);
  }
  // The source of each item stays, and only its number is written again.
  assert.deepEqual(
    documentParts(`9. A\n${pic("   ")}9. B\n\n   \`\`\`js\n     x\n   \`\`\`\n`).map((p) => p.text.trimEnd()),
    ["9. A", "```svg\n<svg/>\n```", "10. B\n\n    ```js\n      x\n    ```"],
  );
});

test("an item that starts with a picture stays an item, and the text above it stays text", () => {
  const pic = (indent: string) => `\`\`\`svg\n${indent}<svg/>\n${indent}\`\`\`\n`;
  // The tags and text around the pictures. A picture ends its list and quote, and the next piece goes on with them.
  const outline = (texts: string[]) =>
    texts.map((text) => marked.parse(text, { async: false })).join("")
      .replace(/<pre>[^]*?<\/pre>|&nbsp;|\s+(?=<|$)/g, "")
      .replaceAll("</blockquote><blockquote>", "")
      .replace(/<\/(ul|ol)><\1(?: start="\d+")?>/g, "");
  const check = (markdown: string, read = (html: string) => html) => {
    const parts = documentParts(markdown);
    assert.ok(parts.some((p) => p.picture), markdown);
    const shown = outline(parts.filter((p) => !p.picture).map((p) => p.text));
    assert.equal(read(shown), read(outline([markdown])), markdown);
  };
  for (const marker of ["-", "*", "+", "1.", "1)"]) {
    const pad = " ".repeat(marker.length + 1);
    const item = `${marker} ${pic(pad)}`;
    const nested = `${marker} Parent\n${pad}${marker} ${pic(pad + pad)}`;
    for (const markdown of [
      `Steps:\n${item}`,
      `Steps:\n${item}${marker} B\n`,
      `Steps:\n${item}${item}${marker} C\n`,
      `Steps:\n${marker} A\n${item}${marker} C\n`,
      `Steps:\n${marker} A\n${item}`,
      `Steps:\n\n${item}`,
      nested,
      `Steps:\n${nested}${marker} B\n`,
      `${marker} Parent\n${pad}${marker} A\n${pad}${marker} ${pic(pad + pad)}`,
    ]) {
      check(markdown);
      check(markdown.replace(/^(?=.)/gm, "> ").replace(/^$(?=\n)/gm, ">"));
    }
    // A piece with one item can't show that its list was loose.
    for (const markdown of [`Steps:\n${item}\n${marker} B\n\n${marker} C\n`, `Steps:\n${marker} A\n\n${item}\n${marker} C\n`, `Steps:\n${marker} A\n\n${item}`])
      check(markdown, (html) => html.replace(/<\/?p>/g, ""));
  }
  // What follows a list that is indented itself stays outside it.
  for (const pad of ["", " ", "  ", "   "])
    for (const [marker, end] of [["-", "-"], ["1.", "2."]])
      for (const after of ["Note", "Note\nmore", "* C\n* D", "3) C\n4) D", "> C\n> D", "```js\nx\n  y\n```", "    x", "| a | b |\n| - | - |\n| c | d |", "## C", "C\n---"]) {
        const inside = pad + " ".repeat(marker.length + 1);
        // An indented code block would be part of the item under a list that is indented less.
        if (after === "    x" && inside.length < 5) continue;
        const rest = after === "    x" ? after : after.replace(/^/gm, pad);
        check(`${pad}${marker} A\n\n${inside}${pic(inside)}\n${pad}${end} B\n\n${rest}\n`, (html) => html.replace(/<\/?p>/g, ""));
      }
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
  // In CDATA a reference is only the letters it is written with.
  assert.ok("png" in (await drawPicture("text", text("<![CDATA[a < b &#x6771;]]>"))));
  for (const words of ["\u6771\u4eac", "&#x6771;&#20140;", "<![CDATA[\u6771 > \u4eac]]>"])
    assert.deepEqual(await drawPicture("text", text(words)), { reason: "Picture not drawn. Artifacts has no font for: \u6771 \u4eac" });
  // Paseo draws this one itself in Preview, so the note is about Word.
  assert.deepEqual(await drawPicture("text", { kind: "mermaid", source: "graph TD; A[\u6771]" }), {
    reason: "Word will show this as code. Artifacts has no font for: \u6771",
  });
});

test("an emoji of several characters is drawn as one next to text, or named", async () => {
  const text = (words: string) => svg(`<svg viewBox="0 0 90 20"><text x="45" y="15" text-anchor="middle">${words}</text></svg>`);
  const draw = async (words: string) => {
    const drawn = await drawPicture("emoji", text(words));
    assert.ok("png" in drawn, words + JSON.stringify(drawn));
    return drawn.png;
  };
  const unseen = (words: string) => `<tspan fill="none">${words}</tspan>`;
  const England = "\u{1f3f4}\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f}";
  // Keycap, skin tone, flag, joined people, England, and a joined one with a variation selector.
  for (const emoji of ["1\ufe0f\u20e3", "\u{1f44d}\u{1f3fd}", "\u{1f1f5}\u{1f1f1}", "\u{1f469}\u200d\u{1f4bb}", "\u{1f468}\u200d\u{1f469}\u200d\u{1f467}", England, "\u2764\ufe0f\u200d\u{1f525}"]) {
    // The same as on its own, where the letters around it can't be seen.
    const alone = await draw(emoji);
    assert.equal(await draw(unseen("H") + emoji + unseen("H")), alone, emoji);
    const refs = [...emoji].map((c) => `&#${c.codePointAt(0)};`).join("");
    assert.equal(await draw(`A${emoji} b`), await draw(`A${refs}<![CDATA[ b]]>`), emoji);
    assert.notEqual(await draw(`A${emoji} b`), await draw("A b"));
    assert.ok("png" in (await drawPicture("emoji", { kind: "mermaid", source: `flowchart LR\n  A[${emoji} First]` })), emoji);
  }
  for (const emoji of ["\u{1f469}\u200d\u{1f355}", "\u{1f1fd}\u{1f1fd}", "\u{1f1f5}"])
    assert.deepEqual(await drawPicture("emoji", text(`A ${emoji} b`)), { reason: "Picture not drawn. Artifacts has no font for: " + emoji });
});

// A PNG with these rows, each after its filter byte. Colour type 6 has transparency, and 2 hasn't.
function png(width: number, rows: number[][], type = 6, interlaced = 0) {
  const chunk = (name: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(name), data]);
    const ends = Buffer.alloc(8);
    ends.writeUInt32BE(data.length);
    ends.writeUInt32BE(crc32(body), 4);
    return Buffer.concat([ends.subarray(0, 4), body, ends.subarray(4)]);
  };
  const head = Buffer.from([0, 0, 0, width, 0, 0, 0, interlaced ? width : rows.length, 8, type, 0, 0, interlaced]);
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", head), chunk("IDAT", deflateSync(Buffer.from(rows.flat()))), chunk("IEND", Buffer.alloc(0))]);
}
const red = png(1, [[0, 255, 0, 0]], 2);
// Both 8 by 8, and the second in CMYK.
const jpeg = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDABALDA4MChAODQ4SERATGCgaGBYWGDEjJR0oOjM9PDkzODdASFxOQERXRTc4UG1RV19iZ2hnPk1xeXBkeFxlZ2P/2wBDARESEhgVGC8aGi9jQjhCY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2P/wAARCAAIAAgDAREAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAABf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/xAAVAQEBAAAAAAAAAAAAAAAAAAAFBv/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/ABRa8f/Z", "base64");
const cmyk = Buffer.from("/9j/4AAQSkZJRgABAQAASABIAAD/7gAOQWRvYmUAZAAAAAAA/8AAFAgACAAIBAERAAIRAQMRAQQRAf/EAB8AAAEFAQEBAQEBAAAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/EAB8BAAMBAQEBAQEBAQEAAAAAAAABAgMEBQYHCAkKC//EALURAAIBAgQEAwQHBQQEAAECdwABAgMRBAUhMQYSQVEHYXETIjKBCBRCkaGxwQkjM1LwFWJy0QoWJDThJfEXGBkaJicoKSo1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoKDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uLj5OXm5+jp6vLz9PX29/j5+v/bAEMADw8PDw8PGg8PGiUaGholMiUlJSUyPzIyMjIyP0w/Pz8/Pz9MTExMTExMTFtbW1tbW2pqampqd3d3d3d3d3d3d//bAEMBEhMTHhweNBwcNHxURVR8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fP/dAAQAAf/aAA4EAQACEQMRBBEAPwD0OvmT40+3P//Z", "base64");
// The first frame has this place and size in a GIF of 2 by 2, in the first of two colours.
const gif = (x: number, y: number, side: number) =>
  Buffer.from([...Buffer.from("GIF89a"), 2, 0, 2, 0, 128, 0, 0, 255, 0, 0, 0, 0, 255, 33, 249, 4, 0, 0, 0, 0, 0, 44, x, 0, y, 0, side, 0, side, 0, 0, 2, 2, side === 2 ? 132 : 68, side === 2 ? 81 : 1, 0, 59]);

test("an embedded image counts by its bytes, and one that can't be drawn is named", async () => {
  const picture = (href: string) => svg(`<svg viewBox="0 0 90 40"><image width="40" height="40" preserveAspectRatio="none" href="${href}"/></svg>`);
  const data = (type: string, bytes: Buffer) => `data:image/${type};base64,${bytes.toString("base64")}`;
  const draw = async (href: string) => {
    const drawn = await drawPicture("images", picture(href));
    assert.ok("png" in drawn, href.slice(0, 40) + JSON.stringify(drawn));
    return drawn.png;
  };
  const whole = await draw(data("png", red));
  const none = await drawPicture("images", svg('<svg viewBox="0 0 90 40"/>'));
  assert.ok("png" in none && whole !== none.png);
  const photo = await draw(data("jpeg", jpeg));
  assert.notEqual(photo, none.png);
  for (const type of ["png", "gif", "jpg", "webp"]) assert.equal(await draw(data(type, jpeg)), photo, type);
  for (const type of ["jpeg", "gif"]) assert.equal(await draw(data(type, red)), whole, type);
  assert.equal(await draw("data:image/jpeg," + red.toString("hex").replace(/../g, "%$&")), whole);
  assert.equal(await draw(data("jpeg", red).replace(/.{30}/g, "$&\n  ")), whole);
  assert.equal(await draw(data("png", gif(0, 0, 2))), whole);
  // Transparent all over, whatever colour it has under that, also in the seven passes of an interlaced one.
  assert.equal(await draw(data("png", png(2, [[0, 9, 9, 9, 0, 255, 0, 0, 0], [1, 5, 5, 5, 0, 0, 0, 0, 0]]))), none.png);
  assert.equal(await draw(data("png", png(2, [[0, 9, 9, 9, 0], [0, 5, 5, 5, 0], [0, 7, 7, 7, 0, 7, 7, 7, 0]], 6, 1))), none.png);
  const clear = gif(0, 0, 2);
  clear[22] = 1;
  assert.equal(await draw(data("gif", clear)), none.png);
  const flipped = Buffer.from(red);
  flipped[45] ^= 255;
  const turned = (order: number) => Buffer.concat([jpeg.subarray(0, 2), Buffer.from("ffe10022457869660000" + "4d4d002a00000008" + "0001" + `011200030000000100${order.toString(16).padStart(2, "0")}0000` + "00000000", "hex"), jpeg.subarray(2)]);
  assert.equal(await draw(data("jpeg", turned(1))), photo);
  for (const [href, reason] of [
    [data("jpeg", cmyk), "a CMYK or damaged JPEG image"], [data("png", cmyk), "a CMYK or damaged JPEG image"], [data("jpeg", jpeg.subarray(0, 200)), "a CMYK or damaged JPEG image"],
    [data("png", red.subarray(0, -20)), "a damaged image"], [data("png", flipped), "a damaged image"], [data("png", red.subarray(0, 20)), "a damaged image"], [data("png", Buffer.from("text")), "a damaged image"],
    [data("png", png(2, [[0, 9, 9, 9, 0, 9, 9, 9, 0], [0, 9]])), "a damaged image"], [data("gif", gif(0, 0, 2).subarray(0, -6)), "a damaged image"],
    [data("gif", gif(1, 1, 1)), "a GIF with a smaller first frame"], [data("jpeg", turned(6)), "an image turned by its EXIF data"],
    [data("webp", Buffer.from("RIFF")), "image/webp images"],
  ]) assert.deepEqual(await drawPicture("images", picture(href)), { reason: "Picture not drawn. Artifacts can\u2019t draw what it uses: " + reason }, href.slice(0, 60));
});

test("a percentage in a symbol counts from the size a browser gives it, or is named", async () => {
  const picture = (inside: string) => svg(`<svg viewBox="0 0 200 100">${inside}</svg>`);
  const bars = '<path d="M3 5h14M3 10h14M3 15h14" stroke="red"/>';
  const icon = `<svg viewBox="0 0 20 20">${bars}</svg>`;
  const symbol = (inner: string, attributes = "", use = "", defs = "") => `<defs>${defs}</defs><symbol id="s" ${attributes}>${inner}</symbol><use href="#s" ${use}/>`;
  const circle = '<circle id="o" cx="50%" cy="50%" r="4"/>';
  const box = 'viewBox="0 0 48 48"';
  const shared = "% in what a <symbol> or <svg> takes from elsewhere";
  const clip = '<clipPath id="c"><rect width="50%" height="50%"/></clipPath>';
  const clipped = '<rect width="40" height="40" clip-path="url(#c)"/>';
  for (const [inside, reason] of [
    ...['width="48" height="48"', 'width="48"', 'x="9" y="9" width="48" height="48"'].flatMap((use) => [icon, icon.replace(bars, '<circle cx="10" cy="10" r="5"/>'), `<svg>${icon}</svg>`]
      .map((inner) => [symbol(inner, "", use), "% in a <symbol> without a viewBox"])),
    // The size on <use> replaces the one here.
    [symbol(circle, 'width="20" height="20"', 'width="40" height="40"'), "% in a <symbol> without a viewBox"],
    [symbol('<svg width="9"><path d="M0 0h30v9z"/></svg>'), "% in a <symbol> without a viewBox"],
    [symbol('<use href="#t"/>', box, "", `<symbol id="t">${icon}</symbol>`), "% in a <symbol> without a viewBox"],
    [symbol('<use href="#o"/>', box, "", circle), shared],
    [symbol('<use href="#g"/>', box, "", `<g id="g"><use href="#o"/></g>${circle}`), shared],
    [symbol('<use href="#o"/>', box, "", '<rect id="o" width="100%" height="100%" rx="10%"/>'), shared],
    [symbol('<use href="#o"/>', box, "", '<path id="o" d="M0 9h30" stroke="red" style="stroke-width:5%"/>'), shared],
    [symbol('<use href="#o"/>', box, "", icon.replace("<svg", '<svg id="o"')), shared],
    [symbol(circle, box) + '<use href="#o"/>', shared],
    [symbol(clip + clipped, box), shared],
    [`${clip}<svg ${box}>${clipped}</svg>`, shared],
    [symbol('<filter id="f" filterUnits="userSpaceOnUse" x="0" y="0" width="50%" height="50%"><feOffset/></filter><rect width="40" height="40" filter="url(#f)"/>', box), shared],
    [`<linearGradient id="g" gradientUnits="userSpaceOnUse"/><svg ${box}><rect width="40" height="40" fill="url(#g)"/></svg>`, shared],
  ]) assert.deepEqual(await drawPicture("symbols", picture(inside)), { reason: "Picture not drawn. Artifacts can\u2019t draw what it uses: " + reason }, inside);
  const draw = async (inside: string) => {
    const drawn = await drawPicture("symbols", picture(inside));
    assert.ok("png" in drawn, inside + JSON.stringify(drawn));
    return drawn.png;
  };
  const placed = (scale: number, inner = bars) => `<g transform="scale(${scale})">${inner}</g>`;
  const sized = icon.replace("<svg", '<svg width="48" height="48"');
  for (const [inside, plain] of [
    // Without a size anywhere, it is as large as the picture.
    [symbol(icon), `<g transform="translate(50) scale(5)">${bars}</g>`],
    [symbol(`<svg>${icon}</svg>`), `<g transform="translate(50) scale(5)">${bars}</g>`],
    [symbol(sized, "", 'width="48" height="48"'), placed(2.4)],
    [symbol(icon, box, 'width="48" height="48"'), placed(2.4)],
    [symbol(icon, 'width="48" height="48"'), placed(2.4)],
    [symbol(`<svg>${bars}</svg>`, "", 'width="48" height="48"'), bars],
    [symbol(circle, 'width="20" height="20"', 'width="20"'), '<circle cx="10" cy="10" r="4"/>'],
    [symbol('<use href="#o"/>', box, 'width="48" height="48"', '<circle id="o" cx="10" cy="10" r="4"/>'), '<circle cx="10" cy="10" r="4"/>'],
    [symbol('<use href="#o"/>', box, 'width="48" height="48"', '<svg id="o" width="20" height="20"><circle cx="50%" cy="50%" r="4"/></svg>'), '<circle cx="10" cy="10" r="4"/>'],
    [`<defs>${circle}</defs><svg width="20" height="20"><use href="#o"/></svg>`, '<circle cx="10" cy="10" r="4"/>'],
    // A browser takes a clip's percentages of where it is written, and those of a filter's box of the shape.
    [clip + symbol(clipped, box, 'width="48" height="48"'), '<rect width="40" height="40"/>'],
    [symbol('<filter id="f" x="-20%" y="-20%" width="140%" height="140%"><feOffset/></filter><rect width="40" height="40" filter="url(#f)"/>', box, 'width="48" height="48"'), '<rect width="40" height="40"/>'],
    // One side alone cuts an <svg> off too.
    ['<svg width="9"><path d="M0 0h30v9h-30z"/></svg>', '<path d="M0 0h9v9h-9z"/>'],
  ]) assert.equal(await draw(inside), await draw(plain), inside);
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
    [shape('style="width:0"'), "CSS width"],
    [shape("", "rect{height:auto}"), "CSS height"],
    [shape('rx="9" style="rx:0"'), "CSS rx"],
    [shape("", "", '<path d="M0 0h9v9z" style="d:none"/>'), "CSS d"],
    [shape('style="transform:translate(10%, 0)"'), "% in transform"],
    [shape('style="transform:translate(5)"'), "transform: translate(5)"],
    // It reads this for shapes, but not for text, which may take it from around it.
    [shape("", "", '<text paint-order="stroke">A</text>'), "paint-order: stroke"],
    [shape("", ".a{paint-order:stroke fill markers}", '<text><tspan class="a">A</tspan></text>'), "paint-order: stroke fill markers"],
    [shape("", "", '<g style="paint-order:stroke"><g><text>A</text></g></g>'), "paint-order: stroke"],
    [shape("", "", '<symbol id="s"><text>A</text></symbol><g paint-order="stroke"><use href="#s"/></g>'), "paint-order: stroke"],
    [shape("", "svg{paint-order:stroke}", "<text>A</text>"), "paint-order: stroke"],
    // Any paint but the ones it reads turns black.
    [shape('fill="context-stroke"'), "fill: context-stroke"],
    [shape('style="stroke:context-fill"'), "stroke: context-fill"],
    [shape('fill="CanvasText"'), "fill: CanvasText"],
    [shape('fill="blue" style="fill:foo"'), "fill: foo"],
    [shape('fill="#12345"'), "fill: #12345"],
    [shape('fill="red blue"'), "fill: red blue"],
    [shape('fill="url(x.svg#g) red"'), "fill: url(x.svg#g) red"],
    [shape(`style="fill:url('#a b')"`), "url('#a b')"],
    [shape('filter="url(#none)"'), "filter: url(#none)"],
    [shape('style="mix-blend-mode:plus-lighter"'), "mix-blend-mode: plus-lighter"],
    [shape('stroke-dasharray="5 foo"'), "stroke-dasharray: 5 foo"],
    // A state inside :not() or :is() doesn't make a rule one for interaction.
    [shape("", "rect:not(:hover){fill:blue}"), "the selector rect:not(:hover)"],
    [shape("", ":is(rect, rect:hover){fill:blue}"), "the selector :is(rect, rect:hover)"],
    // The checks don't reach into another SVG.
    [shape("", "", `<image width="9" height="9" href="data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><rect width="9" height="9" fill="var(--a)"/></svg>').toString("base64")}"/>`), "image/svg+xml images"],
    [shape("", "", '<image width="9" href="data:image/png;base64,' + red.toString("base64") + '"/>'), "<image> without a height"],
    // An inner <svg> would get these twice, and a symbol not at all.
    [shape("", "", '<svg transform="rotate(9)"/>'), "transform on <svg>"],
    [shape("", "", '<svg style="transform:rotate(9deg)"/>'), "transform on <svg>"],
    [shape("", ".a{transform:rotate(9deg)}", '<svg class="a"/>'), "transform on <svg>"],
    [shape("", "", '<svg opacity=".5"/>'), "opacity on <svg>"],
    [shape("", "", '<svg width="0"/>'), 'width="0"'],
    [shape("", "", '<symbol id="s" transform="scale(2)"/>'), "transform on <symbol>"],
    // On the whole picture, only what turns around its middle.
    [shape("", "svg{transform:scale(.5)}"), "transform on <svg>"],
    ['<svg viewBox="0 0 90 40" transform="translate(5 5)"/>', "transform on <svg>"],
    ['<svg viewBox="0 0 90 40" transform="rotate(9)"><rect width="200" height="9"/></svg>', "transform on <svg>"],
    ['<svg viewBox="0 0 90 40" transform="scale(-1 1)" style="background:red"/>', "transform on <svg>"],
    [shape('style="mask:url(#m) no-repeat"', "", '<mask id="m"/>'), "mask: url(#m) no-repeat"],
    [shape("", "", '<text><textPath path="M0 9h9">A</textPath></text>'), "path on <textPath>"],
    [shape("", "", '<marker id="m" orient="auto-start-reverse"/><path d="M0 0h9" style="marker:url(#m)"/>'), "auto-start-reverse at the start of a line"],
    // In text, and on some other elements, it leaves these out.
    ...["tspan", 'a href="#x"'].flatMap((tag): [string, string][] => {
      const name = tag.split(" ")[0];
      const text = (attributes: string, css = "") => shape("", css, `<text y="20">Price <${tag} ${attributes}>(EUR)</${name}></text>`);
      return [
        [text('opacity=".5"'), `opacity on <${name}>`], [text('style="opacity:0"'), `opacity on <${name}>`], [text('class="muted"', ".muted{opacity:.4}"), `opacity on <${name}>`],
        [text("", `text > ${name}{opacity:.4}`), `opacity on <${name}>`], [text('filter="url(#f)"').replace("<text", '<filter id="f"/><text'), `filter on <${name}>`],
        [text('writing-mode="tb"'), `writing-mode on <${name}>`],
        [text("").replace("<text", '<text textLength="60" lengthAdjust="spacingAndGlyphs"'), `textLength with <${name}>`],
      ];
    }),
    [shape("", "", '<text textLength="60" text-anchor="middle">A</text>'), "textLength with text-anchor"],
    [shape("", "", '<text baseline-shift="super">A</text>'), "baseline-shift on <text>"],
    [shape("", "", '<marker id="m" opacity=".5"/>'), "opacity on <marker>"],
    [shape("", "", '<clipPath id="c" display="none"/>'), "display on <clipPath>"],
    [shape("", "", '<linearGradient id="g" style="transform:rotate(9deg)"/>'), "CSS transform on <linearGradient>"],
    [shape("", "", '<symbol id="s" viewBox="0 0 9 9"/><use href="#s" x="9" clip-path="url(#c)"/>'), "clip-path on <use>"],
    [shape("", "", '<symbol id="s"><rect width="50%" height="9"/></symbol>'), "% in a <symbol> without a viewBox"],
    [shape("", "", '<filter id="f"><feOffset dx="9" width="9"/></filter>'), "width on <feOffset>"],
    [shape("", "", '<filter id="f"><feDiffuseLighting style="lighting-color:orange"/></filter>'), "lighting-color: orange"],
    [shape('style="outline:3px solid red"'), "CSS outline"],
    [shape('style="-webkit-mask-image:linear-gradient(red, blue)"'), "CSS mask-image"],
    [shape("", "", '<text style="white-space:pre">a  b</text>'), "white-space: pre"],
    // The spacing would come on top of the length asked for, wherever it is set.
    ...[['<text letter-spacing="4" ', ""], ['<text style="letter-spacing:4px" ', ""], ['<text class="t" ', ".t{letter-spacing:4px}"], ['<g letter-spacing="4"><text ', "", "</g>"], ['<g class="t"><text ', ".t{letter-spacing:4px}", "</g>"]].map(
      ([open, css, close = ""]): [string, string] => [shape("", css, `${open}textLength="60" lengthAdjust="spacingAndGlyphs">REVENUE</text>${close}`), "textLength with letter-spacing"]),
    [shape("", ".bars{stroke-width:5%}", '<symbol id="s" viewBox="0 0 20 20"><path class="bars" d="M2 5h16" stroke="red"/></symbol>'), "CSS stroke-width in % in a <symbol>"],
    [shape('style="transform-box:fill-box;transform:rotate(20deg)"'), "CSS transform-box"],
    [shape('transform="rotate(20)"', "rect{transform-box:fill-box}"), "CSS transform-box"],
    [shape('style="filter:blur(1em)"'), "filter: blur(1em)"],
    [shape('color="red" style="filter:drop-shadow(0 2px 1px)"'), "drop-shadow() without a colour"],
    [shape("", "", '<text word-spacing="4" textLength="60" lengthAdjust="spacingAndGlyphs">A B</text>'), "textLength with word-spacing"],
    [shape("", "", '<g stroke-width="5%"><symbol id="s" viewBox="0 0 20 20"><path d="M2 5h16" stroke="red"/></symbol><use href="#s"/></g>'), "stroke-width in % around a <symbol>"],
    [shape("", "", '<filter id="f" color-interpolation-filters="sRGB"><feDropShadow flood-color="orange"/></filter>'), "flood-color: orange"],
    ['<svg viewBox="0 0 9 9" style="background:#fff;filter:drop-shadow(0 1px 1px red)"/>', "filter with a background"],
    // The renderer moves a shadow along the page, and cuts a shape to its filter before blurring it.
    [shape('transform="scale(-1 1)" filter="url(#f)"', "", '<filter id="f"><feOffset dx="4"/></filter>'), "url(#f) on a turned or mirrored shape"],
    [shape("", "", '<filter id="f"><feGaussianBlur stdDeviation="2"/></filter><path d="M9 20L80 22" stroke="red" stroke-width="20" filter="url(#f)"/>'), "url(#f) on a shape larger than the filter"],
    [shape("", ".a{filter:drop-shadow(9px 0 0 red)}", '<symbol id="s"><rect class="a" width="9" height="9"/></symbol><use href="#s"/><use href="#s" transform="rotate(90)"/>'), "drop-shadow() on a <use> that is turned"],
    // How long other shapes are isn't known.
    ...[["", '<path d="M0 0h9v9" pathLength="1" stroke-dasharray="1"/>'], [".a{stroke-dasharray:1}", '<circle class="a" r="9" pathLength="1"/>'], ["", '<g style="stroke-dasharray:1"><path d="M0 0h9v9" pathLength="1"/></g>'],
      ["", '<circle r="9%" pathLength="1" stroke-dasharray="1"/>'], ["", '<circle r="9" pathLength="0" stroke-dasharray="1"/>']].map(([css, more]): [string, string] => [shape("", css, more), "pathLength with stroke-dasharray"]),
    [shape("", "", '<path id="p" d="M0 9h80" pathLength="10"/><text><textPath href="#p" startOffset="5">A</textPath></text>'), "pathLength with startOffset"],
    [shape("", "", '<symbol id="s" viewBox="0 0 9 9"><svg width="5em" height="9"><rect width="50%" height="9"/></svg></symbol>'), "% in a <symbol> without a viewBox"],
    [shape("", "", '<symbol id="s" viewBox="0 0 90 90"><g stroke-width="5%"><svg viewBox="0 0 9 9"><path d="M0 0h9"/></svg></g></symbol>'), "stroke-width in % around an <svg>"],
    // The background isn't part of what these change.
    ...["opacity:0.5", "filter:blur(2px)", "mask:url(#m)", "clip-path:url(#c)", "visibility:hidden"].flatMap((style): [string, string][] => {
      const [name, given] = style.split(":");
      const reason = `${name} with a background`;
      const more = '<mask id="m"/><clipPath id="c"/><rect width="9" height="9"/></svg>';
      return [[`<svg viewBox="0 0 9 9" style="background:blue;${style}">${more}`, reason], [`<svg viewBox="0 0 9 9" ${name}="${given}" style="background:blue">${more}`, reason],
        [`<svg viewBox="0 0 9 9"><style>svg{${style};background:blue}</style>${more}`, reason]];
    }),
    // Nothing shows.
    ['<svg viewBox="0 0 0 9"/>', 'viewBox="0 0 0 9"'],
    [shape("", "", '<svg viewBox="0 0 0 0"><rect width="9" height="9"/></svg>'), 'viewBox="0 0 0 0"'],
    ['<svg viewBox="0 0 9 9" style="width:0%"/>', "CSS width: 0%"],
    ["<svg viewBox='0 0 9 9'><style>svg{height:0%}</style></svg>", "CSS height: 0%"],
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
  const more = '><linearGradient id="g"><stop stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient><clipPath id="c"><circle cx="20" cy="20" r="9"/></clipPath><filter id="f"><feOffset dx="9"/></filter><g/';
  const line = (attributes: string, orient = "auto") =>
    `<svg viewBox="0 0 90 40"><marker id="m" orient="${orient}" refX="2" refY="2"><path d="M0 0L4 2L0 4z"/></marker><path d="M10 9L40 30L70 9" fill="none" stroke="red" ${attributes}/></svg>`;
  const text = (attributes: string, words = "Plan") => `<svg viewBox="0 0 90 40"><text ${/\bx=/.test(attributes) ? "" : 'x="5"'} y="30" ${attributes}>${words}</text></svg>`;
  // Red and blue pixels, two by one.
  const image = (attributes: string) => `<svg viewBox="0 0 90 40"><image width="80" height="40" ${attributes} href="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAADUlEQVR4nGP4zwAE/wEHAAH/4iOeWQAAAABJRU5ErkJggg=="/></svg>`;
  const cells = '<svg viewBox="0 0 90 40"><rect width="40" height="40" fill="red"/><rect x="40" width="40" height="40" fill="blue"/></svg>';
  const pairs: [string, string][] = [
    [rect('fill="rgb(255 0 0 / .4)"'), rect('fill="#ff000066"')],
    [rect('fill="hsl(120deg 100% 50% / 40%)"'), rect('fill="#00ff0066"')],
    [rect('fill="currentcolor" color="red"'), rect('fill="red"')],
    [rect('style="transform:translate(4px, 2px)"'), rect('transform="translate(4 2)"')],
    [rect('fill="red"', "/* } */ rect:hover, rect { FILL: rgb(0 0 255) }"), rect('fill="blue"')],
    [rect('fill="red"', "@media (prefers-color-scheme: dark) { rect { fill: blue } }"), rect('fill="red"')],
    [text('style="font:italic 600 20px/1.5 system-ui"'), text('font-size="20" font-weight="700" font-style="italic"')],
    [text(""), text('font-size="16"')],
    ...["fill", "stroke"].flatMap((name): [string, string][] => [
      [rect(`${name}="url('#g')"`, "", more), rect(`${name}="url(#g)"`, "", more)],
      [rect(`class="a"`, `.a{${name}:URL( "#g" ) RED}`, more), rect(`${name}="url(#g) red"`, "", more)],
      [rect(`${name}="None"`), rect(`${name}="none"`)],
      [rect(`${name}="RED"`), rect(`${name}="#f00"`)],
    ]),
    [rect(`style="clip-path:url('#c')"`, "", more), rect('clip-path="url(#c)"', "", more)],
    [rect(`filter="url('#f')"`, "", more), rect('filter="url(#f)"', "", more)],
    [line(`style="marker:url('#m')"`), line('marker-start="url(#m)" marker-mid="url(#m)" marker-end="url(#m)"')],
    [line('marker-end="url(#m)" style="marker:none"'), line("")],
    [line('marker-end="url(#m)"', "auto-start-reverse"), line('marker-end="url(#m)"')],
    [text('text-anchor="MIDDLE"'), text('text-anchor="middle"')],
    [text('text-anchor=" middle "'), text('text-anchor="middle"')],
    // A browser skips a word it doesn't know, so the one around it counts.
    [`<svg viewBox="0 0 90 40"><g stroke-linecap="round"><path d="M20 20h40" stroke="red" stroke-width="20" stroke-linecap="foo"/></g></svg>`,
      `<svg viewBox="0 0 90 40"><path d="M20 20h40" stroke="red" stroke-width="20" stroke-linecap="round"/></svg>`],
    [`<svg viewBox="0 0 90 40"><g fill="red"><rect width="9" height="9" fill=""/></g></svg>`, `<svg viewBox="0 0 90 40"><rect width="9" height="9" fill="red"/></svg>`],
    // A space that opens an element after text counts, unless the text ends there or has one already.
    ...[
      ['Total:<tspan font-weight="bold"> 42</tspan>', 'Total:<tspan font-weight="bold">&#160;42</tspan>'],
      ['Total:<tspan fill="red">\n  42</tspan> kg', 'Total:<tspan fill="red">&#160;42</tspan> kg'],
      ["A<tspan> </tspan>42", "A&#160;42"],
      ["A<tspan> </tspan> 42", "A&#160;42"],
      ["A<tspan>B<tspan> C</tspan></tspan>", "AB&#160;C"],
      ['See<a href="#x"> this</a>', "See&#160;this"],
      ["A<tspan><!-- --><![CDATA[ <B]]></tspan>", "A&#160;&lt;B"],
      ["A <tspan> B</tspan>", "A <tspan>B</tspan>"],
      ["<tspan> A</tspan>", "A"],
      ["A<tspan> </tspan>", "A"],
    ].flatMap(([given, plain]) => ["", 'text-anchor="end" x="80"'].map((at): [string, string] => [text(at, given), text(at, plain)])),
    // Defaults that drawing programs write, and numbers as they write them.
    [rect('vector-effect="none" style="enable-background:new 0 0 9 9;mask-type:luminance;solid-color:#000;text-orientation:mixed;text-decoration-color:#000"'), rect("")],
    [text('style="white-space:pre"', "A b<tspan> c</tspan>"), text("", "A b&#160;c")],
    [text('style="white-space:pre" xml:space="preserve"', "A  b"), text('xml:space="preserve"', "A  b")],
    [rect('stroke="red" stroke-width="1E1" stroke-dashoffset="1e-5"'), rect('stroke="red" stroke-width="10"')],
    [rect('mask="url(#m)"', "", '><mask id="m" style="mask-type:alpha"><rect width="30" height="30"/></mask><g/'), rect('mask="url(#m)"', "", '><mask id="m" mask-type="alpha"><rect width="30" height="30"/></mask><g/')],
    // Opacity works on the whole <text>, and 1 changes nothing.
    [text('style="opacity:.4"', 'A<tspan opacity="1">b</tspan>'), text('opacity=".4"', "A<tspan>b</tspan>")],
    [text("", 'A<a href="#x" dx="9" rotate="20">b</a>'), text("", "Ab")],
    [`<svg viewBox="0 0 90 40"><g font-size="30" alignment-baseline="hanging"><text y="30" font-size="x-large">A</text></g></svg>`, text('font-size="24"', "A").replace('x="5" ', "")],
    [text('alignment-baseline="middle"', "<tspan>A</tspan>"), text("", "A")],
    // The renderer has another word for sharp edges, and only for those.
    ...["pixelated", "crisp-edges"].flatMap((word): [string, string][] => [
      [image(`image-rendering="${word}"`), cells], [image(`style="image-rendering:${word}"`), cells], [image("").replace("<image", `<style>image{image-rendering:${word}}</style><image`), cells],
    ]),
    [image('image-rendering="optimizeSpeed"'), image("")],
    [`<svg viewBox="0 0 90 40"><symbol id="s" viewBox="0 0 20 10"><rect width="50%" height="100%"/></symbol><use href="#s" width="20" height="10"/></svg>`, '<svg viewBox="0 0 90 40"><rect width="10" height="10"/></svg>'],
    // The first of two gradients with one ID counts.
    [rect('fill="url(#g)"', "", more.replace("<clipPath", '<linearGradient id="g"/><clipPath')), rect('fill="url(#g)"', "", more)],
    // Only text keeps its spaces.
    [text("", "A  B").replace("<svg", '<svg xml:space="preserve"'), text("", "A B")],
    ...["rotate(180)", "matrix(-1, 0, 0, 1, 0, 0)", "scale(.5) rotate(20)"].flatMap((turn): [string, string][] => {
      const plain = `<svg viewBox="10 0 90 40"><g transform="translate(55 20) ${turn} translate(-55 -20)"><path d="M20 5h30v9z"/></g></svg>`;
      const root = (attributes: string) => `<svg viewBox="10 0 90 40" ${attributes}><path d="M20 5h30v9z"/></svg>`;
      return [[root(`transform="${turn}"`), plain], [root(`style="transform:${turn.replace(/(\d)\)$/, turn.startsWith("m") ? "$1)" : "$1deg)")}"`), plain]];
    }),
    // A reference to something else than a paint, clip or mask is skipped.
    [rect('fill="url(#c) red"', "", more), rect('fill="red"', "", more)],
    [rect('stroke="red" fill="url(#c)"', "", more), rect('stroke="red" fill="none"', "", more)],
    [rect('clip-path="url(#g)" mask="url(#g)" filter="url(#g)"', "", more), rect("", "", more)],
    // Lines and paths have markers, other shapes don't.
    [`<svg viewBox="0 0 90 40"><marker id="m"><path d="M0 0h9v9z"/></marker><g marker-start="url(#m)"><rect x="9" y="9" width="9" height="9" style="fill:red"/><circle cx="40" cy="20" r="9"/><ellipse cx="60" cy="20" rx="9" ry="5"/></g></svg>`,
      `<svg viewBox="0 0 90 40"><rect x="9" y="9" width="9" height="9" fill="red"/><circle cx="40" cy="20" r="9"/><ellipse cx="60" cy="20" rx="9" ry="5"/></svg>`],
    [text('style="font-variant-numeric:tabular-nums"', "1171"), text("", "1171")],
    [text('style="font-variant:tabular-nums"', "1171"), text("", "1171")],
    [rect("", "@media (prefers-reduced-motion: no-preference) { rect { fill: blue; animation: a 1s } }"), rect('fill="blue"')],
    // A symbol's own size counts where <use> gives none.
    ['<svg viewBox="0 0 90 40"><symbol id="s" viewBox="0 0 9 9" width="30" height="20"><path d="M0 0h9v9z"/></symbol><use href="#s"/></svg>',
      '<svg viewBox="0 0 90 40"><symbol id="s" viewBox="0 0 9 9"><path d="M0 0h9v9z"/></symbol><use href="#s" width="30" height="20"/></svg>'],
    // What diagrams.net and Illustrator write around their fallbacks.
    ['<svg viewBox="0 0 90 40"><switch><g requiredFeatures="http://www.w3.org/TR/SVG11/feature#Extensibility"/><text y="20">No</text></switch></svg>', '<svg viewBox="0 0 90 40"/>'],
    ['<svg viewBox="0 0 90 40"><switch><foreignObject requiredExtensions="http://ns.adobe.com/AdobeIllustrator/10.0/"/><path d="M0 0h9v9z"/></switch></svg>', '<svg viewBox="0 0 90 40"><path d="M0 0h9v9z"/></svg>'],
  ];
  const stretched = 'textLength="60" lengthAdjust="spacingAndGlyphs"';
  const symbol = (attributes: string) =>
    `<svg viewBox="0 0 320 100"><symbol id="s" viewBox="0 0 20 20"><path d="M2 5h16M2 10h16M2 15h16" stroke="black" ${attributes}/></symbol><use href="#s" width="40" height="40"/></svg>`;
  pairs.push(
    ...['paint-order="stroke"', 'style="paint-order:stroke fill markers"', 'class="a"'].map((order): [string, string] => {
      const [plain, words] = [rect(`fill="blue" stroke="red" stroke-width="9" ${order}`, ".a{paint-order:stroke}"), '<text y="38">A</text>'];
      return [plain.replace("</svg>", words + "</svg>"), `<svg viewBox="0 0 90 40"><rect x="5" y="5" width="50" height="30" stroke="red" stroke-width="9"/><rect x="5" y="5" width="50" height="30" fill="blue"/>${words}</svg>`];
    }),
    // Animations are left out, and here fill says what stays at their end.
    ...["animate", "set", "animateTransform", "animateMotion"].flatMap((name) => ["freeze", "remove"].map((fill): [string, string] =>
      [rect("", "", `><${name} fill="${fill}" dur="1s"/><g/`), rect("")])),
    [text(stretched, "A").replace("</text>", '</text><text letter-spacing="4"/>'), text(stretched, "A")],
    [text(`letter-spacing="0" ${stretched}`), text(stretched)],
    [symbol('style="stroke-width:5%"'), symbol('stroke-width="1"')],
    [symbol('stroke-width="5%"'), symbol('stroke-width="1"')],
    [rect('style="transform:translateX(4px) translateY(2px)"'), rect('transform="translate(4 2)"')],
    [rect("", "rect{transform:scaleX(.5) scaleY(2)}"), rect('transform="scale(.5 2)"')],
    // Turning around its own box changes nothing if nothing turns.
    [rect('style="transform-box:fill-box;transform:translate(4px, 2px)"'), rect('transform="translate(4 2)"')],
  );
  // A percentage is of the <svg> or symbol right around it.
  const nested = (frame: string, inner: string) =>
    `<svg viewBox="0 0 200 100"><symbol id="s" viewBox="0 0 100 100">${frame}${inner}</svg><rect x="50%" width="10%" height="10%"/></symbol><use href="#s" width="100" height="100"/></svg>`;
  const dot = '<circle cx="50%" cy="50%" r="4"/><path d="M0 0h9" stroke="red" stroke-width="10%"/>';
  const after = '<path d="M50 0h10v10h-10z"/>';
  const placed = (at: string, inner: string) => `<svg viewBox="0 0 200 100"><g transform="${at}">${inner}</g>${after}</svg>`;
  pairs.push(
    [nested('<svg viewBox="0 0 20 20">', dot), placed("scale(5)", '<circle cx="10" cy="10" r="4"/><path d="M0 0h9" stroke="red" stroke-width="2"/>')],
    [nested('<svg x="10%" y="10%" width="40%" height="30">', '<rect width="50%" height="50%"/>'), placed("translate(10 10)", '<path d="M0 0h20v15h-20z"/>')],
    [nested("<svg>", '<rect width="50%" height="25%"/>'), placed("scale(1)", '<path d="M0 0h50v25h-50z"/>')],
    [nested('<svg viewBox="0 0 20 20">', '<svg viewBox="0 0 10 10" width="50%" height="50%"><rect width="50%" height="50%"/></svg><rect x="50%" width="10%" height="10%"/>'), placed("scale(5)", '<path d="M0 0h5v5h-5zM10 0h2v2h-2z"/>')],
  );
  // An ID the drawing needs doesn't make a rule for elements with an ID fit.
  for (const filter of ["blur(2px)", "drop-shadow(0 2px 1px red)"])
    for (const rule of ["path[id]", "[id]", "g > path[id]"]) {
      const picture = (css: string) => `<svg viewBox="0 0 90 40"><style>${css}</style><circle cx="70" cy="20" r="9" style="filter:${filter}"/><g><path d="M0 0h20v20h-20z" fill="blue"/><path id="own" d="M20 20h20v20h-20z" fill="blue"/></g></svg>`;
      pairs.push([picture(rule + "{fill:red;stroke:red;stroke-width:6}"), picture("#own{fill:red;stroke:red;stroke-width:6}")]);
    }
  // pathLength changes only dashes, and of a circle or line by a known length.
  const round = 2 * Math.PI * 15;
  const ring = (attributes: string, css = "") => `<svg viewBox="0 0 90 40"><style>${css}</style><circle cx="45" cy="20" r="15" fill="none" stroke="red" stroke-width="5" ${attributes}/></svg>`;
  const dashed = `stroke-dasharray="${0.7 * round} ${0.3 * round}" stroke-dashoffset="${0.25 * round}"`;
  pairs.push(
    [ring('pathLength="100"'), ring("")],
    [ring('pathLength="100" stroke-dasharray="none"'), ring("")],
    [ring('pathLength="100"', ".other{stroke-dasharray:4}"), ring("")],
    [ring('pathLength="100" stroke-dasharray="70 30" stroke-dashoffset="25"'), ring(dashed)],
    [ring('style="stroke-dasharray:70px, 30px;stroke-dashoffset:25" pathLength="100"'), ring(dashed)],
    [line('pathLength="1"'), line("")],
    ['<svg viewBox="0 0 90 40"><line x1="10" y1="5" x2="40" y2="35" stroke="red" pathLength="3" stroke-dasharray="1"/></svg>', `<svg viewBox="0 0 90 40"><line x1="10" y1="5" x2="40" y2="35" stroke="red" stroke-dasharray="${Math.hypot(30, 30) / 3}"/></svg>`],
  );
  // A shadow turns with the whole picture too.
  for (const [turn, x, y] of [["rotate(90)", -4, 9], ["rotate(180)", -9, -4], ["scale(-1 1)", -9, 4]] as const)
    pairs.push([
      `<svg viewBox="0 0 90 90" transform="${turn}"><rect x="35" y="35" width="20" height="20" style="filter:drop-shadow(9px 4px 0 red)"/></svg>`,
      `<svg viewBox="0 0 90 90"><rect x="35" y="35" width="20" height="20" style="filter:drop-shadow(${x}px ${y}px 0 red)"/></svg>`,
    ]);
  for (const [given, plain] of pairs) assert.equal(await draw(given), await draw(plain), given);
  assert.notEqual(await draw(rect("", "", ' style="background:#0f172a"')), await draw(rect("")));
  // White can't show that the background isn't part of the opacity.
  await draw(rect("", "", ' style="background:#fff;opacity:.5"'));
  // On the whole picture a size changes nothing, and neither does no margin on a shape.
  assert.equal(await draw(rect('style="margin:0;padding:0"', "svg{width:auto;height:auto}")), await draw(rect("")));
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

test("joined emoji are drawn beside other text, which stays in its own font", async () => {
  const label = (words: string, width = 90) => `<svg viewBox="0 0 ${width} 40"><text x="5" y="30">${words}</text></svg>`;
  for (const emoji of ["\u{1f469}\u200d\u{1f4bb}", "\u{1f1f5}\u{1f1f1}", "\u{1f44d}\u{1f3fd}", "\u2764\u200d\u{1f525}", "1\ufe0f\u20e3"]) {
    assert.notEqual(await image(label(emoji)), await image(label("")));
    assert.notEqual(await image(label("Go " + emoji)), await image(label("Go")));
    // Past the right edge, so only the words before it show.
    for (const end of [emoji, emoji + " \u2713"]) assert.equal(await image(label("Go 24 " + end, 45)), await image(label("Go 24", 45)), end);
  }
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
    assert.equal(await refusal(source), "CSS transform-box");
  // Where the box is makes no difference to these.
  await image(shape(""));
  await image(shape("transform:translate(4px, 2px)"));
});

test("equal-width digits need nothing, because the font has them", async () => {
  const text = (style: string) => `<svg viewBox="0 0 90 40"><text x="5" y="30" style="${style}">1011</text></svg>`;
  for (const style of ["font-variant-numeric:tabular-nums", "font-variant-numeric: lining-nums tabular-nums", "font-variant:tabular-nums",
    "font-variant:lining-nums tabular-nums", "font-variant-numeric:slashed-zero"])
    assert.equal(await image(text(style)), await image(text("")), style);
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

test("the end of an animation counts wherever a style on the shape itself would", async () => {
  const picture = (css: string, inside: string) => `<svg viewBox="0 0 200 80"><style>${css}</style>${inside}</svg>`;
  const end = (last: string) => `@keyframes k{to{${last}}}.a{animation:k 1s forwards}`;
  const marker = '<marker id="m" markerUnits="userSpaceOnUse" markerWidth="9" markerHeight="9" refX="4" refY="4"><path d="M0 0h9v9h-9z" fill="green"/></marker>';
  const used = '<defs><path id="p" class="a" d="M0 0h40v40h-40z"/></defs><use href="#p" x="9"/><use href="#p" x="90"/>';
  const group = '<g class="a"><path d="M0 0h40v40h-40z"/></g>';
  const line = marker + '<path class="a" d="M20 20L80 60L150 20" marker-mid="url(#m)"/>';
  const symbol = '<symbol id="s" viewBox="0 0 10 10"><path class="a" d="M1 5h8" stroke="blue"/></symbol><use href="#s" width="40" height="40"/>';
  for (const [last, inside, before] of [
    ["opacity:1", used, "opacity:0"],
    ["fill:orange", group, "fill:red"],
    // Without a paint of its own it keeps its markers.
    ["fill:none", line, "fill:red"],
    // A share of the symbol, not of the picture.
    ["stroke-width:20%", symbol, "stroke-width:1"],
  ]) {
    const [name, given] = last.split(":");
    const plain = picture("", inside.replace('class="a"', `${name}="${given}"`));
    assert.equal(await image(picture(`.a{${before}}` + end(last), inside)), await image(plain), last);
  }
  // The style sheet can follow the shapes.
  assert.equal(await image(`<svg viewBox="0 0 200 80">${group}<style>${end("fill:blue")}</style></svg>`), await image(picture("", group.replace('class="a"', 'fill="blue"'))));
  // An animated currentColor is the group's, also where a shape in it has another colour.
  assert.equal(await refusal(picture(end("fill:currentColor"), group.replace("<path", '<path color="green"'))), "an animation to currentColor around other shapes");
});

test("an animation under a selector only a browser can tell is named if it matters", async () => {
  const two = (css: string) => `<svg viewBox="0 0 90 40"><style>@keyframes fade{from{opacity:0}to{opacity:1}}${css}</style><rect class="a" width="20" height="30"/><rect class="a" x="40" width="20" height="30"/></svg>`;
  const fade = ".a{opacity:0;animation:fade 1s both}";
  assert.equal(await refusal(two(".a{opacity:0}.a:nth-child(3){animation:fade 1s both}")), "the selector .a:nth-child(3)");
  assert.equal(await refusal(two(fade + ".a:nth-child(3){animation:none}")), "the selector .a:nth-child(3)");
  const plain = await image(two(""));
  // Only the delay differs, or nothing is hidden, or it is for other shapes.
  for (const css of [fade + ".a:nth-child(3){animation-delay:.2s}", ".a:nth-child(3){animation:fade 1s infinite}", fade + ".b:not(.c){animation:none}"])
    assert.equal(await image(two(css)), plain, css);
});

test("an animation that runs backwards or in turns is drawn at the frame it stops on", async () => {
  const shape = (css: string, attributes = "") =>
    `<svg viewBox="0 0 90 40"><style>${css}</style><rect class="a" x="5" y="5" width="20" height="30" ${attributes}/></svg>`;
  const move = "@keyframes f{from{transform:translate(9px)}to{transform:translate(40px)}}";
  const [plain, start, end] = await Promise.all(["", 'transform="translate(9)"', 'transform="translate(40)"'].map((at) => image(shape("", at))));
  for (const [how, last] of [
    ["", end], ["2", end], ["2.0", end], ["0", start], ["reverse", start], ["3 reverse", start], ["0 reverse", end],
    ["alternate", end], ["2 alternate", start], ["3 alternate", end],
    ["alternate-reverse", start], ["2 alternate-reverse", end], ["3 alternate-reverse", start],
  ])
    for (const [fill, drawn] of [["forwards", last], ["both", last], ["backwards", plain], ["", plain]])
      assert.equal(await image(shape(move + `.a{animation:f 1s ${how} ${fill}}`)), drawn, how + " " + fill);
  assert.equal(await image(shape(move + ".a{animation:f 1s 2 forwards;animation-direction:alternate}")), start);
  // Out and back with the same frames.
  assert.equal(await image(shape(move + ".a{animation:f 1s forwards, f 1s 2s reverse forwards}")), start);
  // Without a first or last frame it is the shape's own value, or what the animation before it left.
  const to = "@keyframes f{to{transform:translate(40px)}}";
  assert.equal(await image(shape(to + ".a{animation:f 1s reverse forwards}")), plain);
  assert.equal(await image(shape(to + ".a{animation:f 1s forwards, f 1s 2s reverse forwards}")), end);
  assert.equal(await image(shape("@keyframes f{from{opacity:0}}.a{animation:f 1s reverse both}")), await image(shape("", 'opacity="0"')));
  assert.equal(await image(shape("@keyframes f{from{opacity:0}to{opacity:1}}.a{opacity:0;animation:f 1s 2 alternate both}")), await image(shape("", 'opacity="0"')));
  // One that stops between two frames, or that only a browser can tell.
  assert.equal(await refusal(shape(move + ".a{animation:f 1s 1.5 forwards}")), "animation-iteration-count: 1.5");
  assert.equal(await refusal(shape(move + ".a{animation:f 1s forwards;animation-direction:var(--d)}")), "animation-direction: var");
  assert.equal(await image(shape(move + ".a{animation:f 1s 1.5}")), plain);
});

test("the first and last frames of an animation count however their percentage is written", async () => {
  const shape = (frames: string, how = "") =>
    `<svg viewBox="0 0 90 40"><style>@keyframes f{${frames}}.a{opacity:0;animation:f 1s ${how} forwards}</style><rect class="a" x="5" y="5" width="50" height="30"/></svg>`;
  const plain = await image(shape("to{opacity:1}"));
  const hidden = await image(shape("to{opacity:0}"));
  assert.notEqual(plain, hidden);
  for (const at of ["100.0%", "100.00%", "1e2%", "+100%", "0.0%, 100.0%", "TO", "50%,100%"])
    assert.equal(await image(shape(`0.0%{opacity:0}${at}{opacity:1}`)), plain, at);
  for (const at of ["0.0%", "0%", ".0%", "-0%", "0e1%", "From", "0.0%, 50%"])
    assert.equal(await image(shape(`${at}{opacity:1}100.0%{opacity:0}`, "reverse")), plain, at);
  // The later of two for the same moment wins, and a browser skips one past the end.
  assert.equal(await image(shape("100.0%{opacity:0}to{opacity:1}")), plain);
  assert.equal(await image(shape("to{opacity:1}100.0%{opacity:0}")), hidden);
  assert.equal(await image(shape("to{opacity:1}100%, 120%{opacity:0}")), plain);
});

test("what is in brackets or quotes doesn't split a selector", async () => {
  const two = (css: string) => `<svg viewBox="0 0 90 40"><style>@keyframes fade{from{opacity:0}to{opacity:1}}${css}</style><g class="g"><rect class="a" width="20" height="30"/><rect class="a b" data-t="a + b" x="40" width="20" height="30"/></g></svg>`;
  const hidden = ".a{opacity:0}";
  for (const one of [".a:nth-child(2n+1)", ".a:nth-child(2n + 1)", ".a:nth-child(-n+3)", ".g > .a:nth-child( n + 1 )", ".a:not(g > .c)", ".a:is(.g > .a)", ".a:is(:not(.c), .d)",
    ".a:not(:is(:not(.b)))", ".a:nth-child(2n+1) + .b", ".a~.b", ".a ~ .b"])
    assert.equal(await refusal(two(hidden + one + "{animation:fade 1s forwards}")), "the selector " + one, one);
  const plain = await image(two(""));
  const second = await image(two(".a:first-child{opacity:0}"));
  for (const one of ['[data-t="a + b"]', ".a + .b", ".a+.b", ".g>.a+.b", ".g > .a + .b"])
    assert.equal(await image(two(hidden + one + "{animation:fade 1s forwards}")), second, one);
  // For other shapes.
  for (const one of [".c:nth-child(2n+1)", ".a:is(.g > .c)", ".a:is(circle, .c > .d)", ".a ~ .c"])
    assert.equal(await image(two(one + "{animation:fade 1s reverse forwards}")), plain, one);
});

test("a curve is as large as what it draws, not as the points that make it", async () => {
  const draw = async (inside: string) => {
    const drawn = await drawPicture("curves", svg(`<svg viewBox="0 0 220 130">${inside}</svg>`));
    assert.ok("png" in drawn, inside + JSON.stringify(drawn));
    return drawn.png;
  };
  // The same curves, and as pieces whose points stay inside.
  const curves = [
    ["M20 110Q110 -70 200 110z", "M20 110C50 50 80 20 110 20C140 20 170 50 200 110z"],
    ["m20 110q90-180 180 0z", "M20 110C50 50 80 20 110 20C140 20 170 50 200 110z"],
    ["M20 120C60-40 140-40 180 120", "M20 120C40 40 70 0 100 0C130 0 160 40 180 120"],
    ["M100 120S140-40 180 120", "M100 120S140-40 180 120"],
  ];
  const stops = '<stop stop-color="red"/><stop offset="1" stop-color="blue"/>';
  const uses = [
    ['<linearGradient id="a" x2="0" y2="1">' + stops + "</linearGradient>", 'fill="url(#a)"'],
    ['<radialGradient id="a">' + stops + "</radialGradient>", 'fill="none" stroke="url(#a)" stroke-width="6" stroke-dasharray="9 4"'],
    ['<pattern id="a" width=".25" height=".25"><rect width="9" height="9"/></pattern>', 'fill="url(#a)"'],
    ['<clipPath id="a" clipPathUnits="objectBoundingBox"><rect width="1" height=".5"/></clipPath>', 'clip-path="url(#a)"'],
    ['<mask id="a" maskContentUnits="objectBoundingBox"><rect width="1" height=".5" fill="#fff"/></mask>', 'mask="url(#a)"'],
    ['<filter id="a"><feGaussianBlur stdDeviation="2"/></filter>', 'opacity=".5" filter="url(#a)"'],
  ];
  for (const [curve, pieces] of curves)
    for (const [define, use] of uses)
      for (const shape of [`<path d="$" ${use}/>`, `<g ${use}><path d="$" transform="rotate(15 100 60)" opacity=".9"/><circle cx="150" cy="60" r="20" opacity=".5"/></g>`, `<defs><path id="p" d="$"/></defs><use href="#p" ${use}/>`])
        assert.equal(await draw(define + shape.replace("$", curve)), await draw(define + shape.replace("$", pieces)), curve + use + shape);
  // A turned shape far outside, straight or not, doesn't cut off what else is in its layer.
  const clip = '<clipPath id="c"><rect width="220" height="130"/></clipPath>';
  const inner = '<rect x="120" y="80" width="80" height="40" opacity=".5"/>';
  for (const far of ["M-565 60L-600 -300L-500 -200", "M-100 20C-780 20-780 100-100 100", "M300 -100Q400-900 480-100", "M-300 -300H-20V-20z"])
    assert.equal(await draw(`${clip}<g clip-path="url(#c)"><path d="${far}" transform="rotate(25 100 60)" stroke="red"/>${inner}</g>`), await draw(clip + inner), far);
});

test("a rule that reads an attribute sees it as it was written", async () => {
  const draw = async (css: string, inside: string, root: string) => {
    const drawn = await drawPicture("selectors", svg(`<svg viewBox="0 0 90 40"${root}><style>${css}{fill:blue;stroke:lime}</style>${inside}</svg>`));
    assert.ok("png" in drawn, css + inside + JSON.stringify(drawn));
    return drawn.png;
  };
  const defs = '<clipPath id="c"><rect width="50" height="50"/></clipPath><marker id="m"/><linearGradient id="g"/>';
  const same = async (selector: string, inside: string, fits: boolean, root = "") =>
    assert.equal(await draw(selector, defs + inside, root), await draw(fits ? ".own" : ".none", defs + inside, root), selector + inside);
  for (const [name, given, element = "path", more = ""] of [
    ["fill", "#FF0000"], ["fill", "rgb(255,0,0)"], ["fill", "Red"], ["fill", "url('#g')"], ["stroke", "#F00"], ["style", "stroke-width:2PX"], ["opacity", " .5 "], ["stroke-width", "4PX"], ["transform", "none"],
    ["clip-path", "url('#c')"], ["marker-end", "url('#m')"], ["requiredFeatures", "x"], ["d", "M9 30Q40 -30 70 30z", "path", 'clip-path="url(#c)"'], ["x", "1E1", "rect"], ["width", "3E1", "rect"], ["rx", "auto", "rect"], ["r", "9PX", "circle"],
    ["dx", "1E1", "text"], ["font-size", "x-large", "text"], ["data-x", "A b"], ["class", "own"],
  ]) {
    const defaults = { path: "M9 9h20v20z", rect: "", circle: "", text: "" }[element]!;
    const inside = `<${element} class="own" ${name === "class" ? "" : `${name}="${given}"`} ${name === "d" || !defaults ? "" : `d="${defaults}"`} ${name === "width" ? "" : 'width="30"'} height="20" y="20" ${name === "r" ? "" : 'r="9"'} ${more}>${element === "text" ? "AB" : ""}</${element}>`;
    for (const how of [`[${name}]`, `[${name}="${given}"]`, `${element}[${name}][${name}="${given}"]`, `svg > [${name}|="${given}"]`, `[${name}~="${given.trim().split(" ")[0]}"]`]) await same(how, inside, true);
    await same(`[${name}="${given + "x"}"]`, inside, false);
  }
  // What is added here isn't in the source, and neither is the size the picture gets.
  const plain = '<path class="own" d="M9 9h20v20z"/>';
  await same("rect[style]", '<g marker-end="url(#m)"><rect class="own" width="9" height="9"/></g>', false);
  await same("path[id]", plain + '<circle r="9" style="filter:blur(1px)"/>', false);
  await same("svg[width] > path", plain, false);
  await same('svg[width="100%"] > path', plain, true, ' width="100%"');
  await same("path:first-child", '<g><style type="text/x">a{}</style><path class="own" d="M9 9h20v20z"/></g>', false);
  await same('[data-a~=""]', '<path class="own" data-a="" d="M9 9h20v20z"/>', false);
  for (const selector of ['[fill^="R"]', '[fill$="d"]', '[fill*="e"]', '[fill="red" i]', "path:not([fill])", ":is([fill])", "[data-a=1]", '[data-a="\\31"]'])
    assert.deepEqual(await drawPicture("selectors", svg(`<svg viewBox="0 0 90 40"><style>${selector}{fill:blue}</style>${plain}</svg>`)), { reason: "Picture not drawn. Artifacts can\u2019t draw what it uses: the selector " + selector });
});

test("a rule for the picture as a whole counts, however it is selected", async () => {
  const draw = async (selector: string, css: string, root = 'viewBox="0 0 90 40"') =>
    drawPicture("whole", svg(`<svg ${root} class="a" id="i" data-theme="dark" data-a="b c"><style>${selector}{${css}}</style><path fill="red" d="M9 9h20v9z"/></svg>`));
  const named = (what: string) => ({ reason: "Picture not drawn. Artifacts can\u2019t draw what it uses: " + what });
  const own = ["background:#111", "background:#111;opacity:.5", "background:#111;visibility:hidden", "transform:rotate(180deg)", "width:45px", "height:20px", "opacity:.5", "filter:blur(2px)", "mask:url(#m)", "border:1px solid", "padding:4px", "display:none", "visibility:hidden", "color:red", "overflow:visible"];
  const max = "max-width:50px";
  for (const css of [...own, max]) {
    const root = css === max ? 'width="90" height="40"' : undefined;
    const plain = await draw("svg", css, root);
    for (const selector of ["svg[data-theme=dark]", "svg[class][id]", "svg:first-child", ".a[data-a]:first-child",
      ...(/^(?:width|height)/.test(css) ? [":root", "svg:root"] : ['[data-theme="dark"]', '[data-a~="c"]']), ...(/^(?:background|border|padding|max)[^;]*$/.test(css) ? ["*", ":root", "svg:root", "*.a"] : [])])
      assert.deepEqual(await draw(selector, css, root), plain, selector + css);
    // Whether these are for the picture isn't known here.
    for (const selector of ["svg:is([data-a])", ":is(svg, g)", "svg:not(.b)", ":nth-child(1)", '[data-theme^="d"]', "svg:only-child", ':is(:not(rect, g))'])
      assert.match(JSON.stringify(await draw(selector, css, root)), /what it uses: .*(?:the selector|CSS (?:width|height))/, selector + css);
  }
  // None of these is for the whole picture.
  const without = await draw(".none", "fill:red");
  for (const selector of ["path[fill]", "rect:first-child", "svg[data-b]", '[data-b^="d"]', '[data-theme="light"]', "svg svg", "g > *", "svg + svg", ".b:first-child", ".b:not(.c)", "path:nth-child(2)", ":is(rect, g)", ":not(svg)", "svg[xmlns]", "html", ".a\\:b"])
    for (const css of ["background:#111", "border:1px solid", "padding:4px"]) assert.deepEqual(await draw(selector, css), without, selector + css);
  assert.deepEqual(await drawPicture("whole", svg('<svg viewBox="0 0 9 9" style="background:red"><style>g svg,svg[data-b]{fill-opacity:.5;visibility:hidden}</style></svg>')), await drawPicture("whole", svg('<svg viewBox="0 0 9 9" style="background:red"></svg>')));
  assert.ok("png" in (await draw("svg:not(.b)", "max-width:100%;border-radius:9px;padding:0", 'width="90" height="40"')));
  // Shapes that the same rule is for still have a size of their own.
  assert.deepEqual(await draw("*", "width:auto"), named("CSS width"));
  assert.deepEqual(await draw("*", "outline:1px solid"), named("CSS outline"));
});

test("a background or transform of the whole picture can be cancelled", async () => {
  const draw = (root: string, css: string) => drawPicture("cancelled", svg(`<svg viewBox="0 0 90 40" dir="ltr" class="a" ${root}><style>${css}</style><path fill="red" d="M9 9h20v9z"/></svg>`));
  const plain = await draw("", "");
  assert.ok("png" in plain);
  for (const [root, css] of [
    ...["svg", ".a", ":root", 'svg[dir="ltr"]', "svg:first-child"].map((selector) => ['transform="scale(-1 1)"', selector + "{transform:none}"]),
    ['transform="scale(-1 1)" style="transform:none"', ""], ['style="transform:none" transform="translate(5 5)"', ""], ['transform="scale(-1 1)" style="transform: NONE !important"', ""],
    ...["none", "transparent", "NONE", "0"].flatMap((none) => [["", `.a{background:${none}}svg{background:#111}`], ["", `svg{background-color:#111}svg{background:${none}}`], [`style="background:${none}"`, "svg{background:#111}"], ['style="background:#111"', `svg{background:${none}!important}`]]),
    ["", "svg{background:#111;background:none}"], ["", "svg{background:#111;background-color:transparent}"],
  ]) assert.deepEqual(await draw(root!, css!), plain, root + css!);
  // The stronger one still counts.
  const turned = await draw('transform="scale(-1 1)"', "");
  assert.ok("png" in turned && turned.png !== plain.png);
  assert.deepEqual(await draw('style="transform:scale(-1,1)"', "svg{transform:none}"), turned);
  const dark = await draw('style="background:#111"', "");
  for (const css of ["svg{background:none}", ".a{background:#111}svg{background:red}", "svg{background:none}svg{background:#111}", "svg{background:#111;background-color:none}"]) assert.deepEqual(await draw(css.includes("#111") ? "" : 'style="background:#111"', css), dark, css);
  assert.deepEqual(await draw('style="background:#111;opacity:1"', "svg{opacity:.5}"), dark);
  // One rule for everything would stop the turn that is added here, and whether this selector fits isn't known.
  const refused = (what: string) => ({ reason: "Picture not drawn. Artifacts can\u2019t draw what it uses: " + what });
  assert.deepEqual(await draw('style="transform:scale(-1,1)"', "*{transform:none}"), refused("transform on <svg>"));
  assert.deepEqual(await draw('style="background:#111"', "svg:not(.b){background:none!important}"), refused("the selector svg:not(.b)"));
});

test("what is inherited counts where it is used, as in a browser", async () => {
  const draw = async (source: string) => {
    const drawn = await drawPicture("inherited", svg(source));
    assert.ok("png" in drawn, source + JSON.stringify(drawn));
    return drawn.png;
  };
  const picture = (inside: string, root = "") => `<svg viewBox="0 0 200 60" ${root}>${inside}</svg>`;
  const [tick, cross] = ["M9 20l9 9l20-20", "M60 9l20 20M80 9l-20 20"];
  const plain = picture(`<path fill="none" stroke="green" d="${tick}"/><path fill="none" stroke="red" d="${cross}"/>`);
  const paint = 'fill="none" stroke="currentColor" color="#111"';
  const paths = (green: string, red: string) => `<g ${green}><path d="${tick}"/></g><path d="${cross}" ${red}/>`;
  const symbols = `<symbol id="t"><path d="${tick}"/></symbol><defs><g id="c"><path d="${cross}"/></g></defs>`;
  for (const source of [
    picture(paths('color="green"', 'color="red"'), paint),
    picture(paths('style="color:green"', 'style="color:blue;color:red"'), paint),
    picture("<style>.ok{color:green}g + .bad{color:red}path{color:blue}g > path{color:inherit}</style>" + paths('class="ok"', 'class="bad"'), paint),
    picture("<style>svg{fill:none;stroke:currentColor}</style>" + paths('color="green"', 'color="red"')),
    picture(symbols + '<use href="#t" color="green"/><use href="#c" style="color:red"/>', paint),
    picture(symbols + `<g ${paint}><use href="#t" color="green"/><g color="red"><use href="#c"/></g></g>`),
    picture(`<g stroke="inherit">${paths('stroke="inherit" color="green"', 'color="red"')}</g>`, paint),
  ]) assert.equal(await draw(source), await draw(plain), source);
  // In a text, and one shape that takes another paint from each <use>.
  const words = (more: string, root = "") => picture(`<text x="9" y="30">Total <tspan ${more}>42</tspan></text>`, root);
  assert.equal(await draw(words('color="red"', 'fill="currentColor"')), await draw(words('fill="red"')));
  const twice = (color: string) => picture(`<defs><path id="p" d="${tick}" ${color}/></defs><use href="#p" fill="currentColor"/><use href="#p" x="60" fill="blue"/>`);
  assert.deepEqual(await drawPicture("inherited", svg(twice('color="red"'))), { reason: "Picture not drawn. Artifacts can\u2019t draw what it uses: currentColor in what several <use> elements draw" });
  await draw(twice(""));

  // A baseline is that of the whole line, however deep its parts are.
  const line = (own: string, parts = own) => `<text x="9" y="30" ${own}>Total <tspan ${parts}>42<tspan ${parts}>kg</tspan></tspan><a href="#x" ${parts}>!</a></text>`;
  for (const baseline of ["middle", "hanging", "central"]) {
    const own = `dominant-baseline="${baseline}"`;
    const straight = await draw(picture(line(own)));
    for (const source of [
      picture(`<g ${own}>${line("")}</g>`), picture(line(""), own), picture(line(own, "")), picture(line(own, 'dominant-baseline="auto"')), picture(line(own, 'dominant-baseline="inherit"')),
      picture(`<style>g{dominant-baseline:${baseline}}</style><g><g>${line("")}</g></g>`), picture(`<g style="dominant-baseline:${baseline}">${line("")}</g>`),
      picture(`<defs>${line("").replace("<text", '<text id="t"')}</defs><use href="#t" ${own}/>`), picture(`<switch ${own}>${line("")}</switch>`),
    ]) assert.equal(await draw(source), straight, source);
    assert.equal(await draw(picture(`<g ${own}><g dominant-baseline="auto">${line("")}</g></g>`)), await draw(picture(line(""))));
    assert.notEqual(await draw(picture(line("", own))), straight);
  }

  // The same size again, not once more as large.
  const size = (font: string, more: string) => picture(`<g font-size="${font}"><text x="9" y="30" ${more}>A</text></g>`);
  for (const font of ["1.5em", "150%", "larger"]) assert.equal(await draw(size(font, 'font-size="inherit"')), await draw(size(font, "")), font);
  for (const [source, what] of [
    [picture('<g paint-order="stroke"><path d="M9 9h9" stroke="red" paint-order="inherit"/></g>'), "paint-order: inherit"],
    [picture('<text writing-mode="vertical-rl">A<tspan writing-mode="horizontal-tb">42</tspan></text>'), "writing-mode on <tspan>"],
  ] as const) assert.deepEqual(await drawPicture("inherited", svg(source)), { reason: "Picture not drawn. Artifacts can\u2019t draw what it uses: " + what }, source);
});

test("a shape without a fill or stroke still has its markers, filter and size", async () => {
  const draw = async (source: string) => {
    const drawn = await drawPicture("unpainted", svg(source));
    assert.ok("png" in drawn, source + JSON.stringify(drawn));
    return drawn.png;
  };
  const picture = (inside: string, css = "", units = "") => `<svg viewBox="0 0 200 100"><style>${css}</style><defs><marker id="dot" refX="4" refY="4" markerWidth="8" markerHeight="8" ${units}><circle cx="4" cy="4" r="4" fill="#25e"/></marker></defs>${inside}</svg>`;
  const [all, off, user] = ['marker-start="url(#dot)" marker-mid="url(#dot)" marker-end="url(#dot)"', 'fill="none" stroke="none"', 'markerUnits="userSpaceOnUse"'];
  const shapes = { polyline: 'polyline points="20,70 80,30 150,55"', polygon: 'polygon points="20,70 80,30 150,55"', path: 'path d="M20 70L80 30L150 55"', line: 'line x1="20" y1="70" x2="150" y2="30"', flat: 'path d="M20 50H150"' };
  const blank = await draw(picture(""));
  for (const shape of Object.values(shapes)) {
    const dots = await draw(picture(`<${shape} fill="none" stroke="transparent" ${all}/>`));
    assert.notEqual(dots, blank);
    for (const source of [
      picture(`<${shape} ${off} ${all}/>`), picture(`<${shape} fill="none" ${all}/>`), picture(`<${shape} fill="url(#none)" ${all}/>`), picture(`<${shape} style="fill:NONE;stroke:none;marker:url(#dot)"/>`),
      picture(`<${shape} class="pts"/>`, ".pts{fill:none;stroke:none;marker:url(#dot)}"), picture(`<g ${off} ${all}><${shape}/></g>`), picture(`<${shape} fill="none" stroke="red" stroke-width="0" ${all}/>`, "", user),
      picture(`<defs><${shape} id="p" ${all}/></defs><use href="#p" ${off}/>`),
    ]) assert.equal(await draw(source), dots, source);
    // Such a marker is as large as the stroke, so here nothing shows. Neither does it on a hidden shape.
    for (const more of ['stroke="red" stroke-width="0"', 'visibility="hidden"', 'opacity="0"']) assert.equal(await draw(picture(`<${shape} fill="none" ${more} ${all}/>`)), blank, more);
  }
  // Each <use> has its own paint.
  const two = (one: string, other: string) => picture(`<defs><${shapes.path} id="p" ${all}/></defs><use href="#p" ${one}/><use href="#p" y="20" ${other}/>`);
  assert.equal(await draw(two(off, 'fill="red"')), await draw(two('fill="transparent"', 'fill="red"')));
  // A paint that counts from the size of a shape without one, or that has nothing to paint.
  const stops = '<stop stop-color="red"/><stop offset="1" stop-color="lime"/>';
  const paints = `<linearGradient id="g">${stops}</linearGradient><linearGradient id="copy" href="#g"/><radialGradient id="round">${stops}</radialGradient><pattern id="p" width=".5" height=".5"><rect width="9" height="9" fill="red"/></pattern>` +
    '<linearGradient id="bare"/><pattern id="empty" width="1" height="1"/><pattern id="unsized"><rect width="9" height="9"/></pattern>';
  const level = { flat: shapes.flat, line: 'line x1="20" y1="50" x2="150" y2="50"', upright: 'path d="M50 20V50V80"', base: 'path d="M20 80L80 80L150 80L150 80L20 80Z"' };
  for (const [shape, ids] of [...Object.values(level).map((shape) => [shape, ["g", "copy", "round", "p", "bare", "empty", "unsized"]] as const), [shapes.path, ["bare", "empty", "unsized"]] as const]) {
    const dots = await draw(picture(`<${shape} fill="none" ${all}/>`));
    assert.notEqual(dots, blank);
    for (const id of ids) for (const source of [
      picture(paints + `<${shape} fill="url(#${id})" ${all}/>`), picture(paints + `<${shape} fill="url(#${id})" stroke="url(#${id})" ${all}/>`), picture(paints + `<${shape} fill="url(#${id}) none" stroke="none" ${all}/>`),
      picture(paints + `<${shape} style="FILL:url('#${id}');marker:url(#dot)"/>`), picture(paints + `<${shape} class="pts"/>`, `.pts{fill:url("#${id}");marker:url(#dot)}`),
      picture(paints + `<g fill="url(#${id})" ${all}><${shape}/></g>`), picture(paints + `<defs><${shape} id="s" ${all}/></defs><use href="#s" fill="url(#${id})"/>`),
    ]) assert.equal(await draw(source), dots, source);
  }
  // Where such a paint works, or has another colour to fall back on, that still shows.
  const area = (fill: string) => picture(paints + `<${shapes.path} fill="${fill}" ${all}/>`);
  assert.equal(await draw(area("url(#bare) red")), await draw(area("red")));
  assert.equal(await draw(area("url(#g)")), await draw(area("url(#g) red")));
  assert.notEqual(await draw(area("url(#g)")), await draw(area("none")));
  // Nothing keeps such a shape in its own pattern.
  const own = (fill: string, attributes = all) => svg(picture(`<pattern id="q" patternUnits="userSpaceOnUse" width="200" height="100"><${shapes.path} fill="${fill}" ${attributes}/></pattern><rect width="200" height="100" fill="url(#q)"/>`));
  assert.deepEqual(await drawPicture("unpainted", own("url(#q)")), { reason: "Picture not drawn. Artifacts can\u2019t draw what it uses: a marker on a shape filled with the pattern it is in" });
  for (const source of [own("url(#q)", ""), own("red")]) assert.ok("png" in (await drawPicture("unpainted", source)));
  // A filter that paints by itself, and what is sized by a group with such a shape in it.
  const more = '<filter id="f"><feFlood flood-color="red"/></filter><clipPath id="c" clipPathUnits="objectBoundingBox"><rect width=".5" height="1"/></clipPath>';
  const flood = (attributes: string) => picture(more + `<rect x="20" y="20" width="60" height="40" filter="url(#f)" ${attributes}/>`);
  assert.equal(await draw(flood('fill="none"')), await draw(flood("")));
  const clipped = (attributes: string) => picture(more + `<g clip-path="url(#c)"><rect width="200" height="100" ${attributes}/><rect x="60" y="20" width="80" height="60" fill="red"/></g>`);
  assert.equal(await draw(clipped('fill="none"')), await draw(picture('<rect x="60" y="20" width="40" height="60" fill="red"/>')));
});

test("a line under or through text goes on in its parts, or is named", async () => {
  const picture = (text: string, css = "") => svg(`<svg viewBox="0 0 200 60"><style>${css}</style><text x="9" y="30">${text}</text></svg>`);
  const draw = async (text: string, css?: string) => {
    const drawn = await drawPicture("lines", picture(text, css));
    assert.ok("png" in drawn, text + JSON.stringify(drawn));
    return drawn.png;
  };
  const under = 'text-decoration="underline"';
  const link = await draw(`See <tspan ${under}>the <tspan ${under} font-weight="bold">bold</tspan> link</tspan>`);
  assert.notEqual(link, await draw('See <tspan>the <tspan font-weight="bold">bold</tspan> link</tspan>'));
  for (const [text, css] of [
    [`See <tspan ${under}>the <tspan font-weight="bold">bold</tspan> link</tspan>`], ['See <tspan class="u">the <tspan font-weight="bold">bold</tspan> link</tspan>', ".u{TEXT-DECORATION:UNDERLINE}"],
    ['See <a href="#x">the <tspan font-weight="bold">bold</tspan> link</a>', "a{text-decoration:underline}"], [`See <tspan ${under}>the <tspan text-decoration="none" style="font-weight:bold">bold</tspan> link</tspan>`],
    [`See <tspan ${under}><tspan>the <tspan font-weight="bold">bold</tspan></tspan> link</tspan>`],
  ] as const) assert.equal(await draw(text, css), link, text);
  // The line has the colour of what sets it, and the renderer has one line for a part, of its own colour.
  const [struck, colour, both] = ['text-decoration="line-through"', "a line around text of another colour", "two lines on a part of a text"];
  for (const [text, what, css] of [
    [`<tspan ${struck}>$10 <tspan fill="red">$9</tspan></tspan>`, colour], [`<tspan ${struck}><tspan><tspan fill="red">$9</tspan></tspan></tspan>`, colour], ['<tspan class="old">$10 <tspan class="new">$9</tspan></tspan>', colour, ".old{text-decoration:line-through}.new{fill:red}"],
    [`<tspan ${struck} fill="currentColor">$10 <tspan color="red">$9</tspan></tspan>`, colour], [`<tspan ${struck}>$10 <tspan fill="red"><![CDATA[$9]]></tspan></tspan>`, colour],
    [`<tspan ${under}>a <tspan ${struck}>b</tspan></tspan>`, both], ['<tspan text-decoration="underline line-through">b</tspan>', both],
  ] as const) assert.deepEqual(await drawPicture("lines", picture(text, css)), { reason: "Picture not drawn. Artifacts can\u2019t draw what it uses: " + what }, text);
  for (const text of [`<tspan ${struck}>$10<tspan fill="red"/></tspan>`, `<tspan ${struck}>$10 <tspan fill="red" ${struck}>$9</tspan></tspan>`, `<a href="#x" ${under}><title>Tip</title>link</a>`, `<tspan ${struck}>$10</tspan> <tspan fill="red">$9</tspan>`]) await draw(text);
  // On the whole text it takes both.
  const whole = (attributes: string, inside: string) => `<svg viewBox="0 0 200 60"><text x="9" y="30" ${attributes}>${inside}</text></svg>`;
  for (const source of [whole('text-decoration="underline line-through"', '$10 <tspan fill="red">$9</tspan>'), whole(under, `a <tspan ${struck}>b<tspan>c</tspan></tspan>`)]) assert.ok("png" in (await drawPicture("lines", svg(source))), source);
});

const shows = async (source: string) => {
  const drawn = await drawPicture("unrelated", svg(source));
  assert.ok("png" in drawn, source + JSON.stringify(drawn));
  return drawn.png;
};
const named = async (source: string, what: string) => assert.deepEqual(await drawPicture("unrelated", svg(source)), { reason: "Picture not drawn. Artifacts can\u2019t draw what it uses: " + what }, source);
const canvas = (inside: string, root = "") => `<svg viewBox="0 0 200 100" ${root}>${inside}</svg>`;

test("what one element sets says nothing about another", async () => {
  const [draw, refused, picture] = [shows, named, canvas];
  const space = (name: string) => `color-interpolation-filters="${name}"`;
  const lit = '<feDistantLight azimuth="0" elevation="60"/>';
  for (const [name, key, inside, converted] of [["feDropShadow", "flood-color", "", "sRGB"], ["feDiffuseLighting", "lighting-color", lit, "linearRGB"]] as const) {
    const shape = (color: string, filter = "", before = "", root = "") => picture(`${before}<filter id="f" ${filter}><${name} dx="9" dy="9" stdDeviation="0" ${color}>${inside}</${name}></filter><rect x="20" y="20" width="80" height="40" fill="#fff" filter="url(#f)"/>`, root);
    for (const color of ["#1e293b", "rgb(30, 41, 59)"]) {
      const own = `${key}="${color}"`;
      const [plain, wide] = [await draw(shape(own)), await draw(shape(own, space("sRGB")))];
      for (const other of ["sRGB", "linearRGB"]) assert.equal(await draw(shape(own, "", `<filter id="o" ${space(other)}><feGaussianBlur stdDeviation="3"/></filter>`)), plain, name);
      for (const source of [
        shape(own, "", "", space("sRGB")), shape(own, "", "<style>filter{COLOR-INTERPOLATION-FILTERS:SRGB}</style>"), shape(own, space("srgb")), shape(own + " " + space("sRGB"), space("linearRGB")),
      ]) assert.equal(await draw(source), wide, source);
      assert.equal(await draw(shape(own + " " + space("linearRGB"), space("sRGB"))), plain);
      // Wherever the colour is set.
      const same = converted === "sRGB" ? wide : plain;
      for (const source of [shape(`${key}="blue" style="${key}:${color}"`, space(converted)), shape(`${key}="blue"`, space(converted), `<style>${name}{${key}:${color}}</style>`)]) assert.equal(await draw(source), same, source);
    }
    await refused(shape(`${key}="orange"`, space(converted)), key + ": orange");
  }
  // The colour of a shadow without one, and where a text starts.
  const shadow = (color: string, other: string) => picture(`<rect width="40" height="40" fill="blue" style="filter:drop-shadow(9px 9px 0)" ${color}/><rect y="60" width="9" height="9" ${other}/>`);
  assert.equal(await draw(shadow("", 'color="red"')), await draw(shadow("", "")));
  await refused(shadow('color="red"', ""), "drop-shadow() without a colour");
  await refused(shadow('color="red"', 'style="filter:drop-shadow(9px 9px 0 black)"'), "drop-shadow() without a colour");
  const label = (anchor: string, around = "") => picture(`<g ${around}><text y="20" textLength="60">Label</text></g><text x="100" y="60" ${anchor}>A</text>`);
  assert.equal(await draw(label('text-anchor="start"')), await draw(label("")));
  await draw(label('text-anchor="middle"'));
  await refused(label("", 'text-anchor="middle"'), "textLength with text-anchor");
  // CSS doesn't care about capitals.
  const word = (css: string) => picture(`<style>${css}</style><rect class="a" x="150" width="40" height="40"/><g class="b"><text y="60">A<tspan>B</tspan></text></g>`, 'fill="currentColor"');
  assert.equal(await draw(word(".a{COLOR:green}")), await draw(word(".a{color:green}")));
  assert.equal(await draw(word(".b{ALIGNMENT-BASELINE:hanging}")), await draw(word("")));
  await refused(word(".b{PAINT-ORDER:stroke}"), "paint-order: stroke");
});

test("a length for part of a text goes with an unrelated heading in the middle", async () => {
  const [draw, refused, picture] = [shows, named, canvas];
  const part = (anchor: string, inside = "", more = "") => picture(`<text x="100" y="20" ${anchor}>${inside}A <tspan textLength="60">Label</tspan></text>${more}`);
  const one = await draw(part(""));
  // Neither changes a text that has nothing in it.
  for (const more of ['<text text-anchor="middle"/>', '<text class="h"/><style>.h{text-anchor:end}</style>', '<text lengthAdjust="spacingAndGlyphs"/>']) assert.equal(await draw(part("", "", more)), one, more);
  assert.equal(await draw(part('lengthAdjust="spacing"')), one);
  for (const source of [part('text-anchor="middle"'), part('style="TEXT-ANCHOR:END"'), part("", '<tspan text-anchor="middle">B</tspan>'), picture(`<g text-anchor="end">${part("")}</g>`), part("", "", "<style>text{text-anchor:middle}</style>")])
    await refused(source, "textLength with <tspan>");
  for (const source of [part("").replace("textLength", 'lengthAdjust="spacingAndGlyphs" textLength'), part('lengthAdjust="spacingAndGlyphs"')]) await refused(source, "textLength with <tspan>");
});

test("a shape that only moves is drawn whatever box another one turns in", async () => {
  const [draw, refused, picture] = [shows, named, canvas];
  const box = (one: string, other: string, css = "") => picture(`<style>${css}</style><rect class="a" width="20" height="20" ${one}/><rect class="b" x="60" y="40" width="20" height="20" ${other}/>`);
  const turned = await draw(box('transform="translate(4 4)"', 'transform="rotate(20)"'));
  for (const source of [
    box('style="transform-box:fill-box;transform:translate(4px, 4px)"', 'transform="rotate(20)"'), box('transform="translate(4 4)"', 'style="transform:rotate(20deg)"', ".a{transform-box:fill-box}"),
    box('style="transform:translate(4px, 4px)"', 'transform="rotate(20)"', ".a{transform-box:fill-box!important}"), box('style="transform-box:fill-box;transform:translate(4px, 4px)"', "", ".b{transform:rotate(20deg)}"), box('transform="translate(4 4)"', 'transform="rotate(20)"', "rect{transform-box:fill-box}.b{transform-box:view-box}"),
  ]) assert.equal(await draw(source), turned, source);
  for (const source of [box("", 'transform="rotate(20)"', "rect{transform-box:fill-box}"), box("", "", "[width]{TRANSFORM-BOX:Fill-Box}.b{transform:scale(2)}"), box("", 'style="transform-box:content-box" transform="skewX(9)"')]) await refused(source, "CSS transform-box");
});

test("a black shadow is drawn next to one without a colour", async () => {
  const [draw, picture] = [shows, canvas];
  const black = (colour: string) => picture(`<rect color="red" width="40" height="40" fill="blue" style="filter:drop-shadow(9px 9px 0 ${colour})"/><rect x="90" width="40" height="40" style="filter:drop-shadow(9px 9px 0)"/>`);
  assert.equal(await draw(black("black")), await draw(black("#000")));
});

test("white-space counts only for a text it reaches that has spaces to keep", async () => {
  const [draw, refused, picture] = [shows, named, canvas];
  const lines = '<text x="9" y="60">\n    <tspan>Net</tspan>\n    <tspan>of  tax</tspan>\n  </text>';
  const [style, reason] = ['style="white-space:pre"', "white-space: pre"];
  const beside = (attributes: string, css = "", other = lines, inside = "Total 5") => picture(`<style>${css}</style><g><text class="a" x="9" y="30" ${attributes}>${inside}</text></g>${other}`);
  const plain = await draw(beside(""));
  for (const source of [beside(style), beside('white-space="pre"'), beside("", ".a{white-space:pre}"), beside("", "g{white-space:pre-wrap}"), beside('style="white-space:pre-line"')]) assert.equal(await draw(source), plain, source);
  const text = (inside: string, attributes = "") => picture(`<text x="9" y="30" ${attributes}>${inside}</text>`);
  for (const [given, same] of [
    [text(`\n  <tspan ${style}>Net</tspan>\n  <tspan>of  tax</tspan>\n`), text("Net of tax")],
    [text('A<tspan style="white-space:normal">\n  B</tspan>', style), text("A&#160;B")],
    [picture(`<defs><text id="t" x="9" y="30">A  B</text></defs><use href="#t"/><text y="60" ${style}>C</text>`), picture('<text x="9" y="30">A B</text><text y="60">C</text>')],
  ]) assert.equal(await draw(given), await draw(same), given);
  for (const source of [
    beside("", "text{white-space:pre}"), beside(style, "", "", "Total  5"), beside(style, "", "", "Total 5 "), beside(style, "", "", " Total 5"), picture(`<g ${style}>${lines}</g>`), picture(lines, style),
    text(`A <tspan ${style}>B  C</tspan>`), text(`A <tspan ${style}> B</tspan>`), text(`<tspan ${style}>A </tspan> B`), text(`A<tspan ${style}> </tspan>\n B`), text("A\nB", style + ' xml:space="preserve"'),
    picture(`<defs><text id="t" x="9" y="30">A  B</text></defs><use href="#t" ${style}/>`), picture(`<defs><text id="t" x="9" y="30">A  B</text></defs><use href="#t"/><use href="#t" y="30" ${style}/>`),
  ]) await refused(source, reason);
});

test("CSS for a text itself counts for more than its xml:space, and CSS from around it for less", async () => {
  const keep = 'xml:space="preserve"';
  const text = (attributes: string, css = "", inside = "Total:    10") => canvas(`<style>${css}</style><text x="9" y="30" ${attributes}>${inside}</text>`);
  const [kept, single] = [await shows(text(keep)), await shows(text(""))];
  assert.notEqual(kept, single);
  for (const word of ["normal", "nowrap", "inherit"])
    for (const source of [text(`${keep} style="white-space:${word}"`), text(keep, `text{white-space:${word}}`)]) assert.equal(await shows(source), single, source);
  for (const source of [text(`${keep} white-space="normal"`), text(`${keep} style="white-space:pre"`), text(keep, "svg{white-space:normal}"), text(`${keep} style="white-space:foo"`)]) assert.equal(await shows(source), kept, source);
  assert.equal(await shows(text(`${keep} style="white-space:pre-line"`, "", "Total: 10")), await shows(text("", "", "Total: 10")));
  for (const inside of ["Total:    10", " Total: 10"]) await named(text(`${keep} style="white-space:pre-line"`, "", inside), "white-space: pre-line");
  // Parts of a text can differ, and a space after one that is kept shows too.
  const normal = ".n{white-space:normal}";
  for (const [given, same] of [
    [text(keep, normal, 'A  <tspan class="n">B   C</tspan>  D'), text(keep, "", "A  <tspan>B C</tspan>  D")],
    [text(keep, normal, 'A  <a class="n">  B</a>'), text(keep, "", "A  <a>&#160;B</a>")],
    [text(keep, "text{white-space:normal}", `A   B<tspan ${keep}>  C </tspan>  D`), text(keep, "", "A B<tspan>  C </tspan>&#160;D")],
    [text(keep, "tspan{white-space:inherit}", 'A  <tspan xml:space="default">B   C</tspan>'), text(keep, "", "A  <tspan>B   C</tspan>")],
    [text(`${keep} style="white-space:normal"`, "", '\n  <tspan>A</tspan>\n  <tspan font-weight="bold">B</tspan>\n'), text("", "", 'A <tspan font-weight="bold">B</tspan>')],
    // A browser doesn't read it on a link.
    [text("", "", `A<a ${keep}>  B   C</a>`), text("", "", "A<a> B C</a>")],
    [text(keep, "", 'A<a xml:space="default">  B   C</a>'), text(keep, "", "A<a>  B   C</a>")],
  ]) assert.equal(await shows(given), await shows(same), given);
  // Nor this as an attribute, so what is around the part still counts.
  await named(text('style="white-space:pre"', "", 'A<tspan white-space="normal">  B</tspan>'), "white-space: pre");
});

test("an outline in percent counts from the symbol that draws it, wherever it is set, or is named", async () => {
  const bars = (attributes = "") => `<path d="M3 5h14M3 10h14M3 15h14" stroke="red" ${attributes}/>`;
  const symbol = (inside: string, attributes = "", id = "s") => `<symbol id="${id}" class="i" viewBox="0 0 20 20" ${attributes}>${inside}</symbol>`;
  const used = (attributes = "") => `<use href="#s" width="80" height="80" ${attributes}/>`;
  const styled = (css: string, inside: string) => canvas(`<style>${css}</style>${inside}`);
  for (const [key, dash] of [["stroke-width", ""], ["stroke-dasharray", ""], ["stroke-dashoffset", 'stroke-dasharray="4"']]) {
    const [rule, reason, icon] = [`{${key}:10%}`, `CSS ${key} in % in a <symbol>`, symbol(bars(dash)) + used()];
    for (const source of [
      ...["#s", "symbol", ".i"].map((one) => styled(one + rule, icon)),
      styled(`#s${rule}path{${key}:inherit}`, icon),
      styled("#s" + rule, symbol(bars(dash), `${key}="1%"`) + used()),
      styled("#s" + rule, `<defs><g id="o">${bars(dash)}</g></defs>${symbol('<use href="#o"/>')}${used()}`),
      styled("#o" + rule, symbol(bars(dash), "", "o") + symbol('<use href="#o"/>') + used()),
      styled(".x" + rule, `${symbol(bars(`class="x" style="${key}:1" ${dash}`) + bars(dash))}<g class="x">${used()}</g>`),
    ]) await named(source, reason);
    // What it says for the inner symbol counts from that one's size.
    for (const outer of [symbol('<use href="#o"/>', `${key}="10%"`), symbol(`<g ${key}="10%"><use href="#o"/></g>`), symbol(`<g style="${key}:10%"><use href="#o"/></g>`)])
      await named(canvas(symbol(bars(dash), "", "o") + outer + used()), `${key} in % around a <symbol>`);
    for (const source of [symbol('<use href="#o"/>', `${key}="10%"`), symbol(`<use href="#o" ${key}="10%"/>`), symbol(`<g style="${key}:10%"><g><use href="#o"/></g></g>`)])
      await named(canvas(`<defs><svg id="o" width="20" height="20" viewBox="0 0 40 40">${bars(dash)}</svg></defs>${source}${used()}`), "stroke-width in % around an <svg>");
    // An <svg> without a size is as large as the symbol, and only <use> knows that one.
    await named(styled("#s" + rule, `<symbol id="s"><svg>${bars(dash)}</svg></symbol>${used()}`), reason);
    // Nothing takes it here, or a value that wins does.
    const plain = symbol(bars(`${dash} ${key}="2"`)) + used();
    for (const source of [
      plain, symbol(bars(dash), `style="${key}:2"`) + used(), symbol(`<g style="${key}:2">${bars(dash)}</g>`) + used(),
    ]) assert.equal(await shows(styled("#s" + rule, source)), await shows(canvas(plain)), source);
    assert.equal(await shows(styled(`#s{${key}:2}`, symbol(bars(dash), `${key}="10%"`) + used())), await shows(canvas(plain)));
    assert.equal(await shows(styled("#s" + rule, symbol(bars(dash)) + bars(dash))), await shows(canvas(bars(dash))));
    // The renderer knows the size of an <svg>, and of a symbol as large as the picture.
    for (const size of ['viewBox="0 0 20 20"', ""]) assert.equal(await shows(styled("#s" + rule, symbol(`<svg ${size}>${bars(dash)}</svg>`) + used())), await shows(canvas(symbol(bars(dash), `${key}="10%"`) + used())));
    assert.equal(await shows(styled("#s" + rule, `<symbol id="s">${bars(dash)}</symbol><use href="#s"/>`)), await shows(canvas(bars(`${dash} ${key}="10%"`))));
  }
});

test("a style for one shape, line or label says nothing about the others", async () => {
  const [draw, refused, picture] = [shows, named, canvas];
  // A gradient that a rule puts on something else than the curve with a marker.
  const marker = '<marker id="m" markerWidth="4" markerHeight="4"><path d="M0 0h4v4z"/></marker>';
  const curve = (css: string, around = "<g>") => picture(`<style>${css}</style><linearGradient id="g"><stop stop-color="red"/><stop offset="1"/></linearGradient>${marker}<rect class="bar" width="20" height="20"/>${around}<path class="wave" d="M10 90C30 0 90 0 110 90S180 160 190 60" fill="none" stroke="red" marker-mid="url(#m)"/></g>`);
  assert.notEqual(await draw(curve(".bar{fill:url(#g)}")), await draw(curve("")));
  for (const source of [curve(".wave{stroke:url(#g)}"), curve(".b{stroke:url(#g)}", '<g class="b">')]) await refused(source, "marker-mid on a curve whose size counts for a paint, clip, mask or filter");
  // An outline in percent next to a symbol, not around it or in it.
  const symbol = '<symbol id="s" viewBox="0 0 20 20"><path d="M2 5h16" stroke="red"/></symbol><use href="#s" x="100" width="60" height="60"/>';
  const outline = (width: string, attributes = "", css = "") => picture(`<style>${css}</style>${symbol}<g class="b" ${attributes}><path d="M10 80h80" stroke="#000" ${width}/></g>`);
  const wide = await draw(outline(`stroke-width="${Math.hypot(200, 100) / Math.SQRT2 / 20}"`));
  for (const source of [outline("", 'stroke-width="5%"'), outline("", "", ".b{stroke-width:5%}"), outline("", "", ".b path{stroke-width:5%}")]) assert.equal(await draw(source), wide, source);
  await refused(picture(`<g stroke-width="5%">${symbol}</g>`), "stroke-width in % around a <symbol>");
  await refused(picture(`<g><g><g>${symbol.replace("<use", '<use stroke-width="5%"')}</g></g></g>`), "stroke-width in % around a <symbol>");
  await refused(picture(`<style>symbol path{stroke-width:5%}</style>${symbol}`), "CSS stroke-width in % in a <symbol>");
  // The colour of a line that only another text has.
  const label = (one: string, other: string, css = "") => picture(`<style>${css}</style><text class="n" y="30" ${one}>One</text><text y="70" ${other}>Two</text>`);
  const [under, red] = ['text-decoration="underline"', ".n{text-decoration-color:red}"];
  assert.equal(await draw(label("", under, red)), await draw(label("", under)));
  await refused(label(under, "", red), "CSS text-decoration-color");
});

test("a selector that ends in an attribute is for what has it, not for what is around that", async () => {
  const draw = (css: string, inside: string) => drawPicture("targets", svg(`<svg viewBox="0 0 90 40"><style>${css}</style>${inside}</svg>`));
  const inner = '<g><svg data-icon="a.b" width="20" height="20"><rect width="20" height="20" fill="red"/></svg></g>';
  const words = '<text y="20">42<tspan data-unit="">kg</tspan></text>';
  for (const [css, inside, what] of [
    ["g [data-icon]{transform:translateX(9px)}", inner, "transform on <svg>"], ["g > [data-icon]{transform:translateX(9px)}", inner, "transform on <svg>"], ['g [data-icon="a.b"]{opacity:.5}', inner, "opacity on <svg>"],
    ["[data-icon]:first-child{opacity:.5}", inner, "opacity on <svg>"], ["text [data-unit]{opacity:0}", words, "opacity on <tspan>"],
  ] as const) assert.deepEqual(await draw(css, inside), { reason: "Picture not drawn. Artifacts can\u2019t draw what it uses: " + what }, css);
  // Other elements don't count.
  for (const css of ["g [data-a]{opacity:.5}", "[data-a]{opacity:.5}"]) assert.ok("png" in (await draw(css, '<g><path data-a="" d="M0 0h9v9z"/></g>' + words)), css);
});

test("a marker or image that would be drawn in the wrong place is named", async () => {
  const line = (d: string, css = "", attributes = 'marker-mid="url(#m)"', open = "<g>") =>
    `<svg viewBox="0 0 200 120"><style>${css}</style><linearGradient id="g"/><marker id="m" markerWidth="4" markerHeight="4"><path d="M0 0h4v4z"/></marker>${open}<path class="a" d="${d}" fill="none" stroke="red" ${attributes}/></g></svg>`;
  const image = (attributes: string) => `<svg viewBox="0 0 90 40"><image ${attributes} href="data:image/png;base64,${red.toString("base64")}"/></svg>`;
  const [half, wave] = ["M40 80A60 60 0 0 1 160 80L170 30", "M20 60C60 -60 90 60 100 60S180 100 180 20"];
  const arc = "marker-mid on an arc over a quarter turn or a path with a closed part";
  for (const [source, reason] of [
    [line(half), arc], [line("m40 80a60 60 0 01120 0"), arc], [line(half, "", 'style="marker:url(#m)"'), arc], [line(half, "", 'style="marker:none;marker-mid:url(#m)"'), arc], [line(half, ".a{marker-mid:url(#m)}", ""), arc], [line(half, "", "", '<g marker-mid="url(#m)">'), arc],
    [line("M9 9h9v9zM40 40h9v9"), arc], [line("M9 9M20 20h9v9"), "a marker on a path with an empty part"],
    [line(wave, "", 'marker-mid="url(#m)" stroke="url(#g)"').replace('stroke="red" ', ""), "marker-mid on a curve whose size counts for a paint, clip, mask or filter"],
    [image('width="80" height="auto"'), "<image> without a height"], [image('width="AUTO" height="40"'), "<image> without a width"], [image('width="80" height=""'), "<image> without a height"], [image('width="80" height="-4"'), "<image> without a height"],
    ['<svg viewBox="0 0 9 9"><ellipse rx="foo" ry="3"/></svg>', "rx on <ellipse>"],
  ]) assert.deepEqual(await drawPicture("places", svg(source)), { reason: "Picture not drawn. Artifacts can\u2019t draw what it uses: " + reason }, source);
  // A shape of one point has a marker at its end, and a polygon also at its start.
  const dot = (shape: string, at: string, css = "", open = "<g>") => line("M0 0", css, "", open).replace(/<path class="a" d="M0 0"/, `<${shape} class="a"`).replace("/></g>", ` ${at}/></g>`);
  const [one, end] = [{ path: 'path d="M100 50"', polyline: 'polyline points="100,50"', polygon: 'polygon points="100,50"' }, 'marker-end="url(#m)"'];
  for (const [name, shape] of Object.entries(one)) {
    const reason = { reason: `Picture not drawn. Artifacts can\u2019t draw what it uses: a marker on a <${name}> with one point` };
    for (const source of [dot(shape, end), dot(shape, 'style="marker:url(#m)"'), dot(shape, "", ".a{marker:url(#m)}"), dot(shape, "", "", `<g ${end}>`), dot(shape.replace("50", "50 60"), end),
      ...(name === "polygon" ? [dot(shape, 'marker-start="url(#m)"')] : []),
      dot(shape, 'style="marker:none;marker-end:url(#m)"'), dot(shape, "", ".a{marker-end:url(#m)}path,polyline,polygon{marker:none}")]) assert.deepEqual(await drawPicture("places", svg(source)), reason, source);
    for (const source of [dot(shape, 'marker-mid="url(#m)"'), dot(shape, ""), dot(shape, 'style="marker-end:none"', "", `<g ${end}>`), dot(shape, 'style="marker-end:url(#m);marker:none"'),
      // A marker on something else says nothing about this one.
      dot(shape, "", "", `<g ${end}><path d="M0 0h9"/></g><g>`), dot(shape, "", ".b .a, .b{marker:url(#m)}"),
      dot(name === "path" ? 'path d="M100,50Z"' : `${name} points="100,50 100,50"`, end),
      dot(shape.replace(/"[^"]*"/, '""'), end), dot(name, end), ...(name === "polygon" ? [] : [dot(shape, 'marker-start="url(#m)"')])]) assert.ok("png" in (await drawPicture("places", svg(source))), source);
  }
  // None of these gets a marker in the wrong place.
  for (const source of [line("M40 100A60 60 0 0 1 100 40L160 50"), line("M9 9h9v9z"), line(wave), line(half, "", 'marker-end="url(#m)"'), line(half, ".b{marker-mid:url(#m)}", ""), line(half, "", 'marker-mid="none"'), image(""), image('width="80" height="40"'), image('width="50%" height="1E1px"')])
    assert.ok("png" in (await drawPicture("places", svg(source))), source);
});

test("checking the curves of a long path takes time in proportion to its size", async () => {
  for (const curve of ["q9 9-9 0 ", "a5 5 0 01 3 4", "M0 0Z"]) {
    const start = performance.now();
    await drawPicture("long", svg(`<svg viewBox="0 0 9 9"><linearGradient id="g"/><marker id="m"/><path fill="url(#g)" marker-end="url(#m)" d="M0 0${curve.repeat(300_000 / curve.length)}"/></svg>`));
    assert.ok(performance.now() - start < 2500, curve);
  }
});

test("a crash of the renderer isn't called slow", async (t) => {
  t.mock.method(Worker.prototype, "postMessage", function (this: Worker) {
    setImmediate(() => this.emit("message", { error: "unreachable", broken: true }));
  });
  assert.deepEqual(await drawPicture("crash", svg(good("Crash"))), { reason: "Picture not drawn. The renderer stopped on it. Simplify it." });
  t.mock.restoreAll();
  assert.ok("png" in (await drawPicture("crash", svg(good("After")))));
});

test("a CSS filter function reaches past the shape, and a straight line keeps its ink", async () => {
  const draw = async (source: string) => {
    const drawn = await drawPicture("filters", svg(source));
    assert.ok("png" in drawn, source + JSON.stringify(drawn));
    return drawn.png;
  };
  const primitives: [string, string][] = [
    ["blur(3px)", '<feGaussianBlur stdDeviation="3"/>'],
    ["drop-shadow(0 4px 2px #ffa500)", '<feGaussianBlur stdDeviation="2"/><feOffset dx="0" dy="4" result="a"/><feFlood flood-color="#ffa500"/><feComposite in2="a" operator="in" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge>'],
    ["drop-shadow(0 4px 2px rgb(255 0 0 / 40%))", '<feDropShadow dx="0" dy="4" stdDeviation="2" flood-color="red" flood-opacity=".4"/>'],
    ["drop-shadow(red 12px 0)", '<feDropShadow dx="12" dy="0" stdDeviation="0" flood-color="red"/>'],
    ["opacity(50%)", '<feComponentTransfer><feFuncA type="linear" slope=".5"/></feComponentTransfer>'],
    ["blur(1px) drop-shadow(0 9px 0 blue)", '<feGaussianBlur stdDeviation="1"/><feDropShadow dx="0" dy="9" stdDeviation="0" flood-color="blue"/>'],
  ];
  const shapes = ['<path d="M20 60H180" stroke="#0af" stroke-width="3" $/>', '<path d="M100 20V100" stroke="#0af" stroke-width="16" $/>', '<rect x="20" y="50" width="160" height="4" fill="#07c" $/>', '<g $><path d="M20 60H180" stroke="#0af"/></g>'];
  const picture = (shape: string, attributes: string, more = "") => `<svg viewBox="0 0 200 120">${more}${shape.replace("$", attributes)}</svg>`;
  for (const shape of shapes)
    for (const [css, markup] of primitives) {
      const plain = await draw(picture(shape, 'filter="url(#f)"', `<filter id="f" filterUnits="userSpaceOnUse" x="-50" y="-50" width="300" height="220" color-interpolation-filters="sRGB">${markup}</filter>`));
      assert.notEqual(plain, await draw('<svg viewBox="0 0 200 120"/>'));
      assert.equal(await draw(picture(shape, `style="filter:${css}"`)), plain, shape + css);
      assert.equal(await draw(picture(shape, `filter="${css}"`)), plain, shape + css);
      assert.equal(await draw(picture(shape, 'class="a"', `<style>.a{filter:${css}}</style>`)), plain, shape + css);
    }
  // A shadow turns with its shape, also where <use> repeats it.
  const square = (more: string, at = "") => `<svg viewBox="0 0 200 120"${at}><rect x="50" y="40" width="40" height="40" fill="blue" ${more}/></svg>`;
  const shadow = (x: number, y: number) => `style="filter:drop-shadow(${x}px ${y}px 0 red)"`;
  assert.equal(await draw(square(`transform="matrix(-1 0 0 1 140 0)" ${shadow(9, 4)}`)), await draw(square(shadow(-9, 4))));
  assert.equal(await draw(square(`transform="rotate(90 70 60)" ${shadow(9, 4)}`)), await draw(square(shadow(-4, 9))));
  assert.equal(
    await draw(`<svg viewBox="0 0 200 120"><symbol id="s"><rect x="50" y="40" width="40" height="40" fill="blue" ${shadow(9, 4)}/></symbol><use href="#s"/></svg>`),
    await draw(square(shadow(9, 4))),
  );
  // The copy shows more of the shape than the first one does.
  const bar = `<rect x="-900" y="40" width="960" height="20" fill="blue" ${shadow(0, 9)}/>`;
  assert.equal(
    await draw(`<svg viewBox="0 0 200 120"><g id="g">${bar}</g><use href="#g" x="50" y="40"/></svg>`),
    await draw(`<svg viewBox="0 0 200 120">${bar}<g transform="translate(50 40)">${bar}</g></svg>`),
  );
  // A filter measured by the shapes in it, with another filter inside, and all of it reaching far outside.
  const blurred = (inner: string) => `<svg viewBox="0 0 200 120"><filter id="f" x="-.1" y="-1" width="1.2" height="3"><feGaussianBlur stdDeviation="2"/></filter><g filter="url(#f)"><g style="filter:${inner}"><rect x="-1500" y="40" width="1600" height="20"/></g></g></svg>`;
  assert.equal(await draw(blurred("saturate(1)")), await draw(blurred("none")));
});

test("a layer inside another is drawn whole, however far outside the picture the outer one starts", async () => {
  const inner = '<rect x="280" y="90" width="50" height="40" fill="red" opacity=".6"/>';
  const picture = (open: string, close: string, far: string) =>
    svg(`<svg viewBox="0 0 400 200"><clipPath id="c"><rect width="400" height="200"/></clipPath>${open}${far}${inner}${close}</svg>`);
  for (const [open, close] of [['<g clip-path="url(#c)">', "</g>"], ['<g opacity=".9">', "</g>"], ['<svg width="400" height="200">', "</svg>"]]) {
    const near = await drawPicture("layers", picture(open, close, ""));
    assert.ok("png" in near);
    // Cut in part, cut off, a crash, and more than the renderer keeps of any layer.
    for (const at of ["y=\"-300\"", "y=\"-400\"", "x=\"-500\"", "x=\"-700\"", "x=\"-5000\"", "x=\"-900\" y=\"-900\""])
      assert.deepEqual(await drawPicture("layers", picture(open, close, `<rect ${at} width="9" height="9"/>`)), near, open + at);
  }
  // One that nothing shows of doesn't stop the others.
  for (const at of ["-900", "2000"]) {
    const alone = await drawPicture("layers", picture("", "", `<rect x="${at}" width="9" height="9" opacity=".5"/>`));
    assert.deepEqual(alone, await drawPicture("layers", picture("", "", "")), at);
  }
  // Too far for the memory a picture gets. That isn't a matter of time.
  assert.deepEqual(await drawPicture("layers", picture('<g clip-path="url(#c)">', "</g>", '<rect x="-90000" y="-90000" width="9" height="9"/>')), {
    reason: "Picture not drawn. Artifacts can\u2019t draw what it uses: shapes too far outside the picture",
  });
});

test("a filter inside another layer reads as far past every edge of the picture", async () => {
  const filters = '<clipPath id="c"><rect width="200" height="200"/></clipPath><filter id="blur" x="-2" y="-2" width="5" height="5"><feGaussianBlur stdDeviation="30"/></filter>' +
    ["100 0", "-100 0", "0 100", "0 -100"].map((by, i) => `<filter id="move${i}" x="-4" y="-4" width="9" height="9"><feOffset dx="${by.split(" ")[0]}" dy="${by.split(" ")[1]}"/></filter>`).join("");
  const draw = async (shapes: string) => {
    const drawn = await drawPicture("edges", svg(`<svg viewBox="0 0 200 200">${filters}${shapes}</svg>`));
    assert.ok("png" in drawn, shapes + JSON.stringify(drawn));
    return drawn.png;
  };
  // Left, right, top and bottom.
  for (const [i, [x, y, by]] of ([[-50, 80, "100px 0"], [210, 80, "-100px 0"], [80, -50, "0 100px"], [80, 210, "0 -100px"]] as const).entries())
    for (const filter of ["url(#blur)", "blur(30px)", `url(#move${i})`, `drop-shadow(${by} 0 red)`, `drop-shadow(${by} 9px red) blur(2px)`]) {
      const shape = `<g style="filter:${filter}"><rect x="${x}" y="${y}" width="40" height="40" fill="#07c"/></g>`;
      const plain = await draw(shape);
      assert.notEqual(plain, await draw(""), filter);
      for (const far of ["", '<rect x="-390" y="-300" width="9" height="9"/>', '<rect x="600" y="500" width="9" height="9"/>'])
        assert.equal(await draw(`<g clip-path="url(#c)">${far}${shape}</g>`), plain, filter + i + far);
    }
});

test("a picture whose size can't be read is never cropped without a word", async () => {
  const at = (x: number, root: string) => svg(`<svg ${root}><circle cx="${x}" cy="50" r="30" fill="red"/></svg>`);
  const reason = (what: string) => ({ reason: `Picture not drawn. Artifacts can\u2019t draw what it uses: ${what} without a viewBox` });
  for (const unit of ["em", "rem", "ex", "ch", "vw", "vh", "vmin", "vmax", "dvh", "lh"]) {
    assert.deepEqual(await drawPicture("sized", at(350, `width="25${unit}" height="400"`)), reason(`width="25${unit}"`));
    assert.ok("png" in (await drawPicture("sized", at(350, `width="25${unit}" height="25${unit}" viewBox="0 0 400 400"`))), unit);
  }
  for (const [root, what] of [['width="100%"', 'width="100%"'], ['style="width:100%"', "CSS width"]]) {
    assert.deepEqual(await drawPicture("sized", at(350, root)), reason(what));
    assert.ok("png" in (await drawPicture("sized", at(50, root))), root);
  }
  // A thin frame is cut in half by a browser too, and nothing of the others shows past the edge.
  for (const shape of [
    '<rect width="100%" height="100%" stroke="red" stroke-width="4"/>', '<path d="M0 75H299" stroke="red" stroke-width="20"/>',
    '<clipPath id="c"><rect width="9" height="9"/></clipPath><rect width="900" height="900" clip-path="url(#c)"/>',
  ]) assert.ok("png" in (await drawPicture("sized", svg(`<svg width="100%">${shape}</svg>`))), shape);
});

test("a picture has the size its CSS gives it, and one that can't be read is named", async () => {
  const shapes = '<circle cx="50%" cy="35%" r="20" fill="red"/><circle cx="50%" cy="65%" r="20" fill="blue"/>';
  const draw = (root: string, css = "") => drawPicture("css size", svg(`<svg ${root}><style>${css}</style>${shapes}</svg>`));
  const square = await draw('width="400" height="400"');
  assert.ok("png" in square && square.width === 400 && square.height === 400);
  for (const [root, css] of [
    ['style="width:400px;height:400px"'], ['style="width:300pt;height:25pc"'], ['style="width:400;height:4E2PX"'], ['width="4e2" height="400PX"'],
    ["", "svg{width:400px;height:400px}"], ['id="a" class="b"', "#a{width:400px}.b{width:9px;height:400px}svg{height:9px}"],
    ['style="width:9px;height:400px"', "svg{width:400px!important}"], ['width="400" height="400" style="max-width:100%;height:auto"'],
    ['width="400" height="400" style="max-width:600px"'],
  ]) assert.deepEqual(await draw(root, css), square, root + css);
  // One side says nothing about the other without a viewBox, and sets it with one.
  for (const [root, width, height] of [
    ['width="400"', 400, 150], ['style="height:400px"', 300, 400], ['style="width:400px" viewBox="0 0 80 20"', 400, 100],
    ['style="width:20em" viewBox="0 0 80 20"', 80, 20],
  ] as const) {
    const drawn = await draw(root);
    assert.deepEqual("png" in drawn && [drawn.width, drawn.height], [width, height], root);
  }
  for (const [root, what] of [
    ['style="width:20em"', "CSS width: 20em without a viewBox"], ['style="height:calc(1px + 9px)"', "CSS height: calc(1px + 9px) without a viewBox"],
    ['width="400" style="max-width:100px"', "CSS max-width without a viewBox"], ['style="width:0" viewBox="0 0 9 9"', "CSS width: 0"], ['height="0"', 'height="0"'],
  ]) assert.deepEqual(await draw(root), { reason: "Picture not drawn. Artifacts can\u2019t draw what it uses: " + what });
});

test("checking hostile CSS takes time in proportion to its size", async () => {
  const long = 200_000;
  for (const css of ["/*".repeat(long), "{".repeat(long), "(".repeat(long), "a,".repeat(long), "'".repeat(long + 1), "a{b:" + "1e".repeat(long), "a{fill:" + "rgb(".repeat(long), "a{fill:url(" + " ".repeat(long)]) {
    const start = performance.now();
    await drawPicture("css", svg(`<svg viewBox="0 0 9 9"><style>${css}</style></svg>`));
    assert.ok(performance.now() - start < 2500, css.slice(0, 9));
  }
  // A long selector that doesn't fit, with many ways to try it.
  const start = performance.now();
  const nested = `<svg viewBox="0 0 9 9" fill="currentColor"><style>${".z " + "g ".repeat(4)}path{color:red}</style>${"<g>".repeat(12)}<path d="M0 0h9v9"/>${"</g>".repeat(12)}</svg>`;
  assert.ok("png" in (await drawPicture("css", svg(nested))));
  assert.ok(performance.now() - start < 2500);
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
    ['<svg width="4in" height="72pt"/>', 384, 96],
    ['<svg width="25.4mm" height="2.54CM"/>', 96, 96],
    ['<svg width="6pc" viewBox="0 0 40 10"/>', 96, 24],
    ['<svg viewBox="0 0 4in 4in"/>', 300, 150],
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
