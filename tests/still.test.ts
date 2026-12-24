import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
// @ts-expect-error Plain JS shared with the QA scripts.
import { launchChrome } from "../scripts/chrome.mjs";

// Runs in the page: draws each still over a dark theme's background, then reads one pixel in its
// content and one near its bottom right.
const script = `import { still } from "./client/still.web";
export const pixels = (pages) => Promise.all(pages.map(async (html) => {
  const image = new Image();
  image.src = still({ html, width: 240, height: 160 });
  if (!(await image.decode().then(() => true, () => false))) return "blank";
  const context = document.createElement("canvas").getContext("2d");
  context.fillStyle = "#18181a";
  context.fillRect(0, 0, 300, 150);
  context.drawImage(image, 0, -10);
  const at = (x, y) => context.getImageData(x, y, 1, 1).data.slice(0, 3).join();
  return at(50, 5) + " " + at(236, 136);
}));`;

test("a still has the page's colour to every edge in both themes, as the live view does", async (t) => {
  const { outputFiles } = await build({
    stdin: { contents: script, resolveDir: process.cwd() },
    bundle: true, write: false, format: "iife", globalName: "stills",
  });
  const browser = await launchChrome().catch((error: Error) => {
    if (/is not found/.test(error.message)) return null;
    throw error;
  });
  if (!browser) return t.skip("needs Google Chrome");
  t.after(() => browser.close());
  const bar = '<div style="height:20px;background:red"></div>';
  const styled = (css: string) => `<style>${css}</style></head><body>${bar}`;
  // A red shape behind content that is 60px high: the first pixel tells whether it shows.
  const shape = '<div style="position:absolute;z-index:-1;inset:0 100px 60px 0;background:red"></div><div style="height:60px"></div>';
  const behind = (css: string, body = shape) => `<style>${css}</style></head><body>${body}`;
  const pages = {
    "no colour": ["</head><body>" + bar, "255,0,0 255,255,255"],
    "body colour": [styled("body{background:#e8f4ff}"), "255,0,0 232,244,255"],
    "html colour over body": [styled("html{background:#ffe0e0}body{background:#00aa55}"), "255,0,0 255,224,224"],
    "root colour": [styled(":root{background:#222}"), "255,0,0 34,34,34"],
    "variable": [styled(":root{--sea:#334455}body{background:var(--sea)}"), "255,0,0 51,68,85"],
    "framed body": [`<style>.page{background:#c0ffee;width:90px;border:4px solid blue}</style></head><body class="page">${bar}`, "255,0,0 192,255,238"],
    "inline colour": [`</head><body style="background:#abcdef">${bar}`, "255,0,0 171,205,239"],
    // The page's own layer must not be drawn twice.
    "overlay": [styled('body{background:#fff0c0}body::before{content:"";position:fixed;inset:0 0 50%;background:#0005}'), "170,0,0 255,240,192"],
    "full height": [styled("html,body{height:100%}body{margin:0;background:#ddeeff}"), "255,0,0 221,238,255"],
    "dark scheme": [styled("html{color-scheme:dark}"), "255,0,0 18,18,18"],
    "dark scheme text": [styled("html{color-scheme:dark}div{background:currentColor!important}"), "255,255,255 18,18,18"],
    "own text colour": [styled("@layer page{*{color:#00aa55}}div{background:currentColor!important}"), "0,170,85 255,255,255"],
    "shape behind, body colour": [behind("body{background:#e8f4ff}"), "255,0,0 232,244,255"],
    "shape behind, important body colour": [behind("body{background:#e8f4ff!important}"), "255,0,0 232,244,255"],
    "shape behind, html colour": [behind("html{background:#ffe0e0}"), "255,0,0 255,224,224"],
    "shape behind, html reset": [behind("html,body{background:none}body{background:#e8f4ff}"), "255,0,0 232,244,255"],
    "shape behind, html colour for print": [behind("@media print{html{background:#fff}}body{background:#e8f4ff}"), "255,0,0 232,244,255"],
    // Here the live view paints the body's or the wrapper's own colour over the shape too.
    "shape hidden, both colours": [behind("html{background:#ffe0e0}body{background:#00aa55}"), "0,170,85 255,224,224"],
    "shape hidden, wrapper colour": [behind("body{background:#e8f4ff}main{display:block;background:#ccffcc}", `<main>${shape}</main>`), "204,255,204 232,244,255"],
    "shape behind, isolated wrapper": [behind("body{background:#e8f4ff}main{display:block;background:#ccffcc;isolation:isolate}", `<main>${shape}</main>`), "255,0,0 232,244,255"],
    "class on html": [`<html class="sea"><head>${styled(".sea{background:#334455}")}</body></html>`, "255,0,0 51,68,85"],
    // HTML lets these pass, XML doesn't, and one of them used to blank the whole still.
    "stray comma on html": [`<html lang="en", dir="ltr"><head>${styled("html[dir=ltr]{background:#334455}")}</body></html>`, "255,0,0 51,68,85"],
    "wrong xmlns on html": [`<html xmlns="http://www.w3.org/TR/REC-html40"><head>${styled("body{background:#334455}")}</body></html>`, "255,0,0 51,68,85"],
    "stray comma on body": [`<style>.sea{background:#334455}</style></head><body id="b", class="sea">${bar}`, "255,0,0 51,68,85"],
    "odd names inside": [styled(".c{height:60px;background:#00aa55;margin-top:-20px}") + '<div id="a", class="c" @x="1" :y="2" og:z="3" 1a="4" q"></div>', "0,170,85 255,255,255"],
    "odd tag, comment and character": [`</head><body><!-- -- Header -- --><o:p style="display:block;height:60px;background:#00aa55">&#1;</o:p>`, "0,170,85 255,255,255"],
    // Text that only looks like a declaration stays as written: a longer line would reach the second pixel.
    "css text": [styled("body{margin:0}div{display:none}body::after{content:';background:b';position:absolute;right:0;bottom:0;font:20px/40px monospace;background:#00aa55;color:#00aa55;height:160px;width:min-content;white-space:nowrap}"), "255,255,255 0,170,85"],
    "svg": [`</head><body style="margin:0"><svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:ink="urn:ink" ink:label="Logo" viewBox="0 0 12 8" width="240" height="160"><defs><rect id="r" width="12" height="4" fill="#00aa55"/></defs><use xlink:href="#r"/></svg>`, "0,170,85 255,255,255"],
  };
  for (const colorScheme of ["light", "dark"] as const) {
    const page = await browser.newPage({ colorScheme });
    await page.addScriptTag({ content: outputFiles[0]!.text });
    const sources = Object.values(pages).map(([html]) => html.startsWith("<html") ? html : `<html><head>${html}</body></html>`);
    const pixels = await page.evaluate<string[]>(`stills.pixels(${JSON.stringify(sources)})`);
    assert.deepEqual(
      Object.fromEntries(Object.keys(pages).map((name, i) => [name, pixels[i]])),
      Object.fromEntries(Object.entries(pages).map(([name, [, expected]]) => [name, expected])),
      colorScheme,
    );
  }
});
