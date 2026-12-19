import { test } from "node:test";
import assert from "node:assert/strict";
import { stillFit } from "../client/still-fit";

const slide = { width: 1920, height: 1080 };

test("a fractional 16:9 stage fills its painted pixels from the top left", () => {
  const box = { width: 535.5, height: 301.21875 };
  assert.deepEqual(stillFit(slide, box, 1, { inlineSize: 535, blockSize: 301 }), {
    x: 0,
    y: 0,
    width: 535,
    height: 301,
  });
  assert.deepEqual(stillFit(slide, box, 2, { inlineSize: 1071, blockSize: 603 }), {
    x: 0,
    y: 0,
    width: 535.5,
    height: 301.5,
  });
  const emulated = stillFit(slide, box, 2, { inlineSize: 535, blockSize: 301 });
  assert.equal(emulated.width, 535);
  assert.equal(emulated.height, 301);
});

test("Launch plan fills the compact stage even without device-pixel box measurements", () => {
  const cover = { width: 1280, height: 720 };
  // Chrome at 390 and 392 px. The latter has an odd, integral height:
  // centering at 50% used to expose the first row even with an exact fit.
  for (const width of [366, 368]) {
    const height = (width * 9) / 16;
    const box = { width, height };
    const painted = { x: 0, y: 0, width, height: Math.round(height) };
    assert.deepEqual(stillFit(cover, box, 1), painted);
    assert.deepEqual(
      stillFit(cover, box, 1, { inlineSize: width, blockSize: painted.height }),
      painted,
    );
  }
});

test("different aspect ratios still center without stretching to fill the poster", () => {
  assert.deepEqual(stillFit(slide, { width: 320, height: 240 }, 1), {
    x: 0,
    y: 30,
    width: 320,
    height: 180,
  });
  assert.deepEqual(stillFit({ width: 100, height: 200 }, { width: 300, height: 200 }, 1), {
    x: 100,
    y: 0,
    width: 100,
    height: 200,
  });
});
