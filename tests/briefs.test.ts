import { test } from "node:test";
import assert from "node:assert/strict";
import { libraryDrafts } from "../client/briefs";

test("library drafts restore by host and workspace, including pending input during a remount", () => {
  const drafts = libraryDrafts();
  drafts.set("host", "travel", "line one\nline two ");
  drafts.set("host", "other", "Second");
  drafts.set("other", "travel", "Third");
  assert.equal(drafts.get("host", "travel"), "line one\nline two ");
  assert.equal(drafts.get("host", "other"), "Second");
  assert.equal(drafts.get("other", "travel"), "Third");
  assert.equal(drafts.get("other", "other"), "");
  drafts.complete("host", "travel", "line one\nline two ");
  assert.equal(drafts.get("host", "travel"), "");
  assert.equal(drafts.get("host", "other"), "Second");
  assert.equal(drafts.get("other", "travel"), "Third");
});

test("a late creation only clears the submitted text, never a newer draft", () => {
  const drafts = libraryDrafts();
  drafts.set("host", "travel", "Submitted");
  drafts.set("host", "travel", "New text after remount");
  drafts.complete("host", "travel", "Submitted");
  assert.equal(drafts.get("host", "travel"), "New text after remount");
});

test("rapid edits survive a remount and a completed brief is removed from the device", () => {
  const drafts = libraryDrafts();
  const writes: { drafts: Record<string, string> }[] = [];
  const ready = (revision: string, values = { drafts: {} }) => ({
    status: "ready" as const,
    values,
    revision,
    saving: false,
    saveError: null,
    reload: async () => {},
    reset: async () => true,
    save: async (next: (typeof writes)[number]) => {
      writes.push(next);
      return true;
    },
  });
  drafts.sync(ready("1"));
  drafts.set("host", "travel", "A");
  drafts.set("host", "travel", "AB");
  drafts.set("host", "other", "C");
  drafts.sync(ready("1"));
  assert.equal(writes.length, 1);
  assert.equal(drafts.get("host", "travel"), "AB");
  drafts.sync(ready("2", writes[0]));
  drafts.sync(ready("3", writes[1]));
  assert.equal(writes.length, 2);
  const restored = libraryDrafts();
  restored.sync(ready("3", writes[1]));
  assert.equal(restored.get("host", "travel"), "AB");
  restored.complete("host", "travel", "AB");
  assert.deepEqual(Object.values(writes[2].drafts), ["C"]);
});

test("a failed save can retry on the same device revision without losing newer keystrokes", async () => {
  const drafts = libraryDrafts();
  const settings = {
    status: "ready" as const,
    values: { drafts: {} },
    revision: "1",
    saving: false,
    reload: async () => {},
    reset: async () => true,
    saveError: null,
    save: async () => false,
  };
  drafts.sync(settings);
  drafts.set("host", "travel", "A");
  await Promise.resolve();
  drafts.sync({ ...settings, saveError: "failed" });
  drafts.set("host", "travel", "ABC");
  let writes = 0;
  drafts.sync({
    ...settings,
    save: async ({ drafts }) => {
      assert.deepEqual(Object.values(drafts), ["ABC"]);
      writes++;
      return true;
    },
  });
  assert.equal(writes, 1);
});
