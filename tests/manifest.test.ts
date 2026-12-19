import assert from "node:assert/strict";
import { test } from "node:test";
import { manifestSchema } from "../shared/design";

test("grouped screens have unique files, positions, and links scoped to artboard IDs", () => {
  const timeline = {
    id: "day",
    title: "Timeline",
    file: "day.html",
    width: 1200,
    height: 800,
    group: "Itinerary",
    links: [{ element: "switch", to: "map" }],
  };
  const map = {
    ...timeline,
    id: "map",
    file: "map.html",
    title: "Map",
    links: [],
    x: 1200,
    y: -50,
  };
  const input = { title: "Trips", boards: [timeline, map] };
  assert.deepEqual(manifestSchema.parse(input), input);
  for (const change of [
    { file: "../page.html" },
    { file: "day.html" },
    { id: "day" },
    { width: 0 },
    { links: [{ element: "bad", to: "../trip" }] },
  ])
    assert.equal(
      manifestSchema.safeParse({ ...input, boards: [timeline, { ...map, ...change }] }).success,
      false,
    );
});
