import { test } from "node:test";
import assert from "node:assert/strict";
import { askTarget, keepsPart, partAt, slideParts, stepPart } from "../client/slide-parts";

const el = (element: string, box: number[], extra: object = {}) => {
  const [left, top, width, height] = box;
  return { element, tag: "div", depth: 2, left, top, width, height, x: 0, y: 0, text: null, reason: "", ...extra };
};
const generated = { tag: "i", role: "generic", text: "14 trains", path: [0] };
const page = {
  id: "intro", width: 1920, height: 1080,
  sourceIds: ["root", "headline", "card", "price", "landscape", "photo", "chart", "icon", "away"],
};
const elements = [
  el("root", [0, 0, 1920, 1080], { tag: "main", depth: 1 }),
  el("headline", [120, 96, 1680, 160], { tag: "h1", text: "Coast calls." }),
  el("card", [120, 400, 600, 400]),
  el("price", [160, 440, 200, 80], { depth: 3, tag: "p", text: "$28 one way" }),
  // Later and deeper than the headline, as background art often is.
  el("landscape", [0, 60, 1920, 900], { tag: "svg", depth: 5 }),
  el("photo", [900, 400, 300, 300], { tag: "img" }),
  el("chart", [1300, 400, 300, 300], { tag: "img" }),
  el("icon", [1300, 800, 90, 90]),
  el("generated-9", [1310, 810, 40, 40], { depth: 3, descriptor: generated }),
  el("away", [2400, 0, 100, 100], { text: "Off the slide" }),
];
const parts = slideParts(elements, page);

test("only visible named parts are offered, in document order, with plain distinct names", () => {
  assert.deepEqual(parts.map((p) => [p.element, p.label]), [
    ["headline", "Coast calls."],
    ["card", "Section · $28 one way"],
    ["price", "$28 one way"],
    ["landscape", "Graphic"],
    ["photo", "Image 1"],
    ["chart", "Image 2"],
    ["icon", "Section · 14 trains"],
  ]);
  for (const { element, label } of parts) assert.ok(!label.includes(element));
  assert.deepEqual(slideParts([el("plain", [1, 1, 9, 9])], { ...page, sourceIds: ["plain"] })[0].label, "Section");
  assert.deepEqual(slideParts(elements, { ...page, sourceIds: undefined }), []);
});

test("a click picks the smallest part under the pointer at any stage size, never the background", () => {
  for (const scale of [0.18, 0.5, 1]) {
    const stage = { left: 37, top: 210, width: 1920 * scale };
    const at = (x: number, y: number) => partAt(parts, stage, page.width, 37 + x * scale, 210 + y * scale)?.element;
    assert.equal(at(300, 150), "headline"); // Under the landscape.
    assert.equal(at(200, 480), "price");
    assert.equal(at(600, 700), "card");
    assert.equal(at(800, 600), "landscape");
    assert.equal(at(1320, 820), "icon");
    assert.equal(at(800, 1000), undefined); // Only the slide itself.
  }
});

test("changing slide or losing the part returns Ask to the whole slide", () => {
  const picked = { board: "intro", element: "headline" };
  assert.equal(keepsPart(picked, page), true);
  assert.equal(keepsPart(picked, { ...page, id: "finish" }), false);
  assert.equal(keepsPart(picked, { ...page, sourceIds: ["price"] }), false);
  assert.equal(keepsPart(picked, { ...page, sourceIds: undefined }), false);
  assert.deepEqual(askTarget("intro", "headline"), { kind: "element", board: "intro", element: "headline" });
  assert.deepEqual(askTarget("intro"), { kind: "slide", board: "intro" });
});

test("arrow keys step from the whole slide through each part and stop at the ends", () => {
  const two = parts.slice(0, 2);
  assert.equal(stepPart(two, undefined, "ArrowDown"), "headline");
  assert.equal(stepPart(two, "headline", "ArrowRight"), "card");
  assert.equal(stepPart(two, "card", "ArrowDown"), "card");
  assert.equal(stepPart(two, "headline", "ArrowUp"), undefined);
  assert.equal(stepPart(two, undefined, "ArrowLeft"), undefined);
  assert.equal(stepPart(two, undefined, "End"), "card");
  assert.equal(stepPart(two, "card", "Home"), undefined);
});
