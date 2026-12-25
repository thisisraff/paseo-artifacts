import assert from "node:assert/strict";
import { test } from "node:test";
import { holdLoad } from "../client/hold-load";

// Paseo 0.21.6 and 0.22.3: a second load, or no ready message 50 ms after the first, is navigation.
function paseo() {
  let loads = 0;
  let ready = false;
  const frame = {
    navigated: false,
    ready: () => {
      if (!frame.navigated) ready = true;
    },
    load: () => {
      if (++loads > 1) frame.navigated = true;
      else if (!ready) setTimeout(() => (frame.navigated ||= !ready), 50);
    },
  };
  return frame;
}

function held() {
  const frame = paseo();
  const hold = holdLoad();
  const load = () => {
    if (!hold.load(load)) frame.load();
  };
  const ready = () => {
    frame.ready();
    if (!frame.navigated) hold.ready();
  };
  return { frame, load, ready, hold };
}

test("a page that is slow to report ready isn't reported as navigation", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const plain = paseo();
  plain.load();
  t.mock.timers.tick(80);
  plain.ready();
  assert.equal(plain.navigated, true, "Paseo alone raises the false alarm");

  const { frame, load, ready } = held();
  load();
  t.mock.timers.tick(1900);
  ready();
  t.mock.timers.tick(5000);
  assert.equal(frame.navigated, false);
  load();
  assert.equal(frame.navigated, true, "leaving later is still caught");
});

test("a page that leaves before it is ready is still reported", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const parsing = held();
  parsing.load();
  t.mock.timers.tick(2000);
  t.mock.timers.tick(50);
  assert.equal(parsing.frame.navigated, true, "left while parsing: one load, never ready");

  const loading = held();
  loading.load();
  loading.load();
  assert.equal(loading.frame.navigated, true, "left on load: reported at once");
});

test("a page that was ready first keeps Paseo's own detection", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { frame, load, ready } = held();
  ready();
  load();
  t.mock.timers.tick(5000);
  assert.equal(frame.navigated, false);
  load();
  assert.equal(frame.navigated, true);
});

test("a closed frame is never sent its held load", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { hold } = held();
  let sent = 0;
  hold.load(() => sent++);
  hold.stop();
  t.mock.timers.tick(5000);
  assert.equal(sent, 0);
});
