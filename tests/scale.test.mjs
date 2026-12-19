import assert from "node:assert/strict";
import { test } from "node:test";
import { scaleArtifacts } from "../scripts/scale.mjs";
import { manifestSchema } from "../shared/design";
import { manifestSchema as spreadsheet } from "../shared/spreadsheet";

test("the scale workload spans 300 unique artifacts with isolated search terms and exact file caps", () => {
  const ids = new Set();
  const sizes = [];
  const counts = { designs: 0, sheets: 0, documents: 0 };
  const terms = { quartzcell: 0, umbernote: 0, indigochapter: 0 };
  let sheet = 0;
  let doc = 0;
  for (let workspace = 1; workspace <= 10; workspace++) {
    const items = [...scaleArtifacts(workspace)];
    assert.equal(items.length, 30);
    for (const { id, key, files } of items) {
      ids.add(id);
      if (files["design.json"]) {
        const design = manifestSchema.parse(JSON.parse(files["design.json"]));
        if (design.kind === "deck") sizes.push(design.boards.length);
        else counts.designs++;
        for (const board of design.boards) assert.ok(files[board.file]);
      } else if (files["spreadsheet.json"]) {
        counts.sheets++;
        const book = spreadsheet.parse(JSON.parse(files["spreadsheet.json"]));
        sheet = Math.max(sheet, Buffer.byteLength(files[book.sheets[0].file]));
      } else {
        counts.documents++;
        doc = Math.max(doc, Buffer.byteLength(files[key]));
      }
      for (const [file, value] of Object.entries(files)) {
        for (const term of Object.keys(terms)) {
          if (!value.includes(term)) continue;
          terms[term]++;
          if (term === "umbernote") {
            assert.equal(file, "design.json");
            assert.ok(JSON.parse(value).boards.some((b) => b.notes?.includes(term)));
          } else assert.ok(file.endsWith(term === "quartzcell" ? ".jsonl" : ".md"));
        }
      }
    }
  }
  assert.equal(ids.size, 300);
  assert.deepEqual(counts, { designs: 100, sheets: 60, documents: 100 });
  assert.deepEqual([sizes.length, Math.min(...sizes), Math.max(...sizes)], [40, 10, 30]);
  assert.deepEqual([sheet, doc], [2_000_000, 2_000_000]);
  assert.deepEqual(Object.values(terms), [1, 1, 1]);
});
