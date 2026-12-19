import assert from "node:assert/strict";
import test from "node:test";
import { diffLines } from "../shared/document-diff";

test("Compare explains line-ending-only conflicts even above the row limit", () => {
  const draft = "Trip\nLunch\n";
  for (const ending of ["\r\n", "\r"]) {
    const result = diffLines(draft, draft.replaceAll("\n", ending));
    assert.equal(result.note, "Only line endings differ.");
    assert.ok("rows" in result && result.rows.every(row => row.kind === "same"));
  }
  assert.deepEqual(diffLines("x\n".repeat(1600), "x\r\n".repeat(1600)), {
    tooLarge: true, note: "Only line endings differ.",
  });
});

test("Compare explains whitespace at EOF without ignoring changes inside the document", () => {
  for (const suffix of [" ", "\t", "\n", "  \r\n\n"]) {
    assert.equal(diffLines("Trip", "Trip" + suffix).note, "Only whitespace at the end of the file differs.");
  }
  assert.equal(diffLines("Trip\nLunch", "Trip\r\nLunch  ").note, "Only line endings and trailing whitespace differ.");
  assert.equal(diffLines("Trip  \nLunch", "Trip\nLunch").note, undefined);
  assert.equal(diffLines("Trip\r\nLunch", "Trip\nDinner").note, undefined);
  assert.equal(diffLines("Trip\n", "Trip\n").note, undefined);
});

function compare(draft: string, disk: string) {
  const result = diffLines(draft, disk);
  assert.ok("rows" in result);
  for (const side of ["draft", "disk"] as const) {
    const lines: string[] = result.rows.map(row => row[side]).filter(line => line !== null);
    assert.equal(lines.join("\n"), (side === "draft" ? draft : disk).replace(/\r\n/g, "\n"));
  }
  return result.rows;
}

test("Compare identifies trailing spaces on each side without changing the Markdown", () => {
  const rows = compare("First line.  \nNext\nLast", "First line.\r\nNext \r\nLast");
  assert.deepEqual(rows[0].hint, {
    draft: "2 trailing spaces · Possible Markdown line break",
    disk: "No trailing spaces",
  });
  assert.deepEqual(rows[1].hint, { draft: "No trailing spaces", disk: "1 trailing space" });
  assert.equal(rows[2].hint, undefined);
  assert.equal(compare("First  line.\nNext", "First line.\nNext")[0].hint, undefined);
  assert.equal(compare("First line.  \nNext", "Other line.\nNext")[0].hint, undefined);
});

test("the disk version adds, removes and replaces whole draft lines", () => {
  assert.deepEqual(compare("# Plan\nLunch\nWalk\nTaxi\nHome", "# Trip\nLunch\nTrain\nWalk\nHome"), [
    { kind: "changed", draft: "# Plan", disk: "# Trip" },
    { kind: "same", draft: "Lunch", disk: "Lunch" },
    { kind: "added", draft: null, disk: "Train" },
    { kind: "same", draft: "Walk", disk: "Walk" },
    { kind: "removed", draft: "Taxi", disk: null },
    { kind: "same", draft: "Home", disk: "Home" },
  ]);
});

test("repeated lines, blanks, empty files and unequal replacements preserve both sources", () => {
  const rows = compare("x\na\nx\nb\nx", "x\nc\nd\nx\nb\nx");
  assert.deepEqual(rows.map(r => r.kind), ["same", "changed", "added", "same", "same", "same"]);
  assert.deepEqual(compare("a\r\n\r\nb\r\n", "a\n\nb").map(r => r.kind), ["same", "same", "same", "removed"]);
  assert.deepEqual(compare("", "new"), [{ kind: "added", draft: null, disk: "new" }]);
  assert.deepEqual(compare("old", ""), [{ kind: "removed", draft: "old", disk: null }]);
  assert.deepEqual(compare("", ""), []);
});

test("trim matching ends before bounding the LCS matrix and rendered rows", () => {
  const prefix = "first\n".repeat(600);
  const suffix = "\nlast".repeat(600);
  assert.equal(compare(prefix + "a" + suffix, prefix + "b" + suffix)[600].kind, "changed");
  assert.deepEqual(diffLines("a\n".repeat(1100), "b\n".repeat(1100)), { tooLarge: true });
  assert.deepEqual(diffLines("\n".repeat(2_000_000), "short"), { tooLarge: true });
  assert.deepEqual(diffLines("a\n".repeat(800) + "b", "b\n" + "c\n".repeat(800)), { tooLarge: true });
});
