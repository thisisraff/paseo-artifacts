import { test } from "node:test";
import assert from "node:assert/strict";
import { designStatus } from "../client/design-status";

test("the deck status names slides during generation, revision and compact viewing", () => {
  const deck = { kind: "deck" as const, status: "working", revising: false };
  assert.equal(designStatus(deck, 0), "Creating first slide…");
  assert.equal(designStatus(deck, 2), "2 saved · Creating slides…");
  assert.equal(designStatus({ ...deck, revising: true }, 2), "Updating slides…");
  const ready = { ...deck, status: "ready" };
  assert.equal(designStatus(ready, 1), "1 slide");
  assert.equal(designStatus(ready, 4), "4 slides");
  assert.equal(designStatus({ ...ready, kind: undefined }, 4), "4 artboards");
  assert.equal(designStatus({ ...deck, kind: undefined }, 0), "Creating first artboard…");
  assert.match(designStatus({ ...deck, status: "interrupted" }, 1), /interrupted/);
});
