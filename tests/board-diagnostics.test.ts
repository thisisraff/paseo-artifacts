import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { boardWarnings } from "../server/board-diagnostics";

function inspect(body: string, css = "") {
  return boardWarnings(`<html><head><style>${css}</style></head><body>${body}</body></html>`, {
    width: 390,
    height: 844,
  }).join(" ");
}

test("diagnostics check stacked blocks, positioned edges and multiline clipping", () => {
  assert.match(
    inspect("<section>A</section><section>B</section>", "section{height:460px}"),
    /920px.*844px/,
  );
  assert.match(
    inspect('<p style="position:absolute;left:300px;width:120px">Next</p>'),
    /420px.*390px/,
  );
  assert.match(
    inspect('<div id="end">End</div>', "#end{position:fixed;top:810px;height:90px}"),
    /900px.*844px/,
  );
  assert.match(
    inspect("<p>A<br>B</p>", "p{height:28px;overflow-y:clip;font-size:16px;line-height:1.5}"),
    /clip.*text/i,
  );
});

test("diagnostics skip hidden and decorative content and avoid stacking adjacent columns", () => {
  const body =
    '<div style="display:none"><p>Hidden</p></div><svg><text>Logo</text></svg>' +
    '<script>throw new Error("ignored")</script><main><section>A</section><section>B</section></main>';
  for (const layout of [
    "flex",
    "grid;grid-auto-flow:column",
    "grid;grid-template-columns:1fr 1fr",
  ]) {
    assert.equal(
      inspect(body, `p,text{height:2000px}main{display:${layout}}section{height:740px}`),
      "",
    );
  }
});

test("a split sign-in counts the taller column's implicit grid rows and gaps", async () => {
  const html = await readFile("fixtures/overflow-split.html", "utf8");
  const size = { width: 1200, height: 800 };
  const flex = html.replace("display: grid; grid-template-columns: 1fr 1fr", "display: flex");
  for (const split of [html, flex]) {
    assert.match(boardWarnings(split, size).join(" "), /vertical overflow.*870px.*800px/);
    assert.deepEqual(boardWarnings(split.replace("328px", "256px"), size), []);
  }
});

test("a grid with implicit rows skips unmodeled track and item placement", () => {
  const fields = "<main><section>A</section><section>B</section></main>";
  const css = "main{display:grid}section{height:440px}";
  assert.match(inspect(fields, css), /880px/);
  for (const rule of [
    "main{grid: auto / 1fr 1fr}",
    "main{grid-template: auto / 1fr 1fr}",
    'main{grid-template-areas:"left right"}',
    "section{grid-row:1}",
    "section{grid-column-start:2}",
    "section{grid-area:content}",
  ]) {
    assert.equal(inspect(fields, css + rule), "", rule);
  }
});

test("a fixed border-box header can use its bottom padding without pushing down the split", () => {
  const html = "<header><div></div></header><main></main>";
  const css = "header{box-sizing:border-box;height:200px;padding:40px 0}main{height:644px}";
  assert.equal(inspect(html, css + "div{height:150px}"), "");
  assert.match(inspect(html, css.replace("height:200px", "height:220px")), /864px/);
});

test("a split column counts its heading and copy at the panel's declared line heights", () => {
  const html =
    '<main><aside></aside><section class="intro"><h1>Welcome</h1><p>Sign in</p><div></div></section></main>';
  const css =
    "main{display:grid;grid-template-columns:1fr 1fr}div{height:780px}" +
    ".intro h1{font:40px/48px system-ui;margin:0}.intro p{font:16px/24px system-ui;margin:0}";
  assert.match(inspect(html, css), /852px/);
  assert.equal(inspect(html, css.replace("780px", "772px")), "");
});

test("diagnostics count explicit grid rows and distinguish a minimum from a clipping height", () => {
  const fields = "<main><div>A</div><div>B</div><div>C</div><div>D</div></main>";
  const grid = "main{display:grid;grid-template-columns:1fr 1fr;gap:20px}div{height:420px}";
  assert.match(inspect(fields, grid), /860px/);
  assert.equal(inspect("<p>A<br>B</p>", "p{min-height:28px;overflow:hidden;line-height:24px}"), "");
  assert.match(
    inspect("<main><p>A</p></main>", "main{height:30px;overflow:hidden}p{height:48px}"),
    /clip/i,
  );
});

test("diagnostics include table row padding before a responsive override", () => {
  const table = (name: string) =>
    '<table class="' +
    name +
    '">' +
    "<tr><td>Order</td><td>Total</td></tr>".repeat(20) +
    "</table>";
  const css =
    ".orders td{font-size:14px;padding:16px 8px}" +
    "@media(max-width:320px){.orders td{padding:4px}td{height:120px}}";
  assert.match(inspect(table("orders"), css), /920px.*844px/);
  assert.equal(inspect(table("other"), css), "");
});

test("an illustration occupies its grid cell even without a measurable height", () => {
  const layout =
    "main{display:grid;grid-template-columns:1fr 1fr;gap:28px 16px}section{height:420px}";
  const page = (middle: string) =>
    inspect(`<main><section>A</section>${middle}<section>B</section></main>`, layout);
  assert.match(page("<div><svg></svg></div>"), /868px.*844px/);
  assert.equal(page('<div style="display:none"></div>'), "");
  assert.equal(page('<div style="position:absolute"></div>'), "");
  assert.equal(page("<style></style>"), "");
});

test("form rows include column gaps and leave room for the footer", () => {
  const fields = "<div><label>Field</label><input></div>".repeat(10);
  const body = `<main>${fields}</main><footer><span>Support</span></footer>`;
  const css =
    "body{font:16px/1.5 system-ui}main{display:grid;grid-template-columns:1fr 1fr;gap:18px 16px}" +
    "div{display:flex;flex-direction:column;gap:8px}label{font-size:14px}input{height:112px}" +
    "footer{display:flex;margin-top:56px;font-size:12px}";
  assert.match(inspect(body, css), /851px.*844px.*footer.*read.*patch/i);
  assert.equal(inspect(body, css.replace("112px", "110px")), "");
});

test("full-width checkout fields push the footer off the board until the gaps shrink", async () => {
  const html = await readFile("fixtures/overflow-checkout.html", "utf8");
  const size = { width: 390, height: 844 };
  // Chrome measures the last line at 863px with 12px gaps and 826px with 4px gaps.
  assert.match(boardWarnings(html, size).join(" "), /vertical overflow.*844px.*footer/i);
  assert.deepEqual(boardWarnings(html.replace("gap:12px", "gap:4px"), size), []);
});

test("a grid span requires both classes on the same element in either order", () => {
  const css =
    "main{display:grid;grid-template-columns:1fr 1fr;gap:10px}" +
    "div{height:420px}.field.full{grid-column:1/-1}";
  const page = (classes: string) =>
    inspect(`<main class="field"><div></div><div class="${classes}"></div></main>`, css);
  assert.match(page("full field"), /850px.*844px/);
  assert.equal(page("full"), "");
  assert.equal(page("field"), "");
});

test("inherited line spacing counts when checking a clipped row", () => {
  const css = "body{line-height:1.5}p{font-size:16px;height:42px;overflow:hidden}";
  assert.match(inspect("<p>A<br>B</p>", css), /clip text/);
  assert.equal(inspect("<p>A<br>B</p>", css + "p{line-height:1}"), "");
});

test("an unstyled footer needs a line, but inline labels can share it", () => {
  const page = "<main></main><footer><span>Help</span><span>Privacy</span></footer>";
  assert.match(inspect(page, "main{height:840px}"), /856px.*footer/);
  assert.equal(inspect(page, "main{height:828px}"), "");
});

test("a three-column gallery warns when adding twelve tiles pushes it past the board", () => {
  const warnings = (count: number) => {
    const tiles = "<article>Tile</article>".repeat(count);
    const html =
      "<style>main{display:grid;grid-template-columns:repeat(3,1fr)}article{height:272px}</style>" +
      `<main>${tiles}</main>`;
    return boardWarnings(html, { width: 1200, height: 800 }).join(" ");
  };
  assert.equal(warnings(6), "");
  assert.match(warnings(18), /vertical overflow.*1632px.*800px/);
});

test("a vertical warning gives a measured repair target and a way to verify the patch", () => {
  const warning = inspect("<main></main>", "main{height:960.5px}");
  assert.match(warning, /117px over/i);
  assert.match(warning, /read.*find.*patch.*CSS/i);
  assert.match(warning, /no match.*read.*verify/i);
});

test("dashboard rows wrap at the declared grid span without expanding repeat counts", () => {
  const board = "<main><div></div><div></div><div></div><section></section></main>";
  const css =
    "main{display:grid;grid-template-columns:repeat(12, 1fr);gap:20px}" +
    "div{height:250px;grid-column:span 5}section{height:320px;grid-column:span 12}";
  assert.match(inspect(board, css), /860px.*844px/);
  assert.equal(inspect(board, css.replace("span 5", "span 4")), "");
  assert.equal(inspect(board, css.replace("12, 1fr", "auto-fit, 1fr")), "");
  assert.equal(inspect(board, css.replace("12, 1fr", "999999999, 1fr")), "");
});

test("split forms count control heights from descendant and direct child rules", async () => {
  const html = await readFile("fixtures/overflow-split-form.html", "utf8");
  const warnings = (source: string) => boardWarnings(source, { width: 1200, height: 800 });
  for (const selector of [".field input", ".field > input", ".right input"]) {
    const form = html.replace(".field input", selector);
    assert.match(warnings(form).join(" "), /vertical overflow.*800px/);
    assert.deepEqual(warnings(form.replace("34px", "26px")), []);
  }
  assert.deepEqual(warnings(html.replace(".field input", ".right > input")), []);
});

test("control font size, line height and padding stay scoped to the matching ancestor", () => {
  const css =
    "header{height:788px}.field > input{font-size:20px;line-height:1.5;padding:14px 8px}";
  const body = '<header></header><div class="field"><input></div>';
  assert.match(inspect(body, css), /846px.*844px/);
  assert.equal(inspect(body, css.replace("14px", "13px")), "");
  assert.equal(inspect(body, css.replace(".field", ".other")), "");
  assert.equal(inspect(body, css.replace("> input", "> button")), "");
});

test("equally specific form selectors follow stylesheet order across wrappers", () => {
  const body = '<div class="panel"><div class="field"><button>Next</button></div></div>';
  const tall = ".panel button{height:850px}";
  const short = ".field>button{height:40px}";
  assert.equal(inspect(body, tall + short), "");
  assert.match(inspect(body, short + tall), /850px.*844px/);
});
