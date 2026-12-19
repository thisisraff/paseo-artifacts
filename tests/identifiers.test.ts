import { home } from "./home";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { operations } from "../server/formats";
import { personalDirectory } from "../server/revisions";
import { lookup, source } from "../shared/feedback";
import { formatSchema } from "../shared/library";

test("v0.1.0 plugin, workspace and history locations require a migration to change", async () => {
  assert.equal(JSON.parse(await readFile("paseo-plugin.json", "utf8")).id, "paseo-artifacts");
  const root = await realpath(await mkdtemp(join(home, "paths-")));
  assert.equal(await personalDirectory(), join(await realpath(home), "plugin-data/paseo-artifacts"));
  for (const format of [formatSchema.enum.design, "document", "spreadsheet"] as const) {
    const operation = operations[format];
    const dir = join(root, "artifacts", format + "s");
    assert.equal(await operation.root(root, true), dir);
    const key = await operation.initialize(root, "Test", root, "agent");
    if (format === "document") assert.match(key, /\.md$/);
    else {
      const names = await readdir(join(dir, key));
      for (const name of format === formatSchema.enum.design ? ["design.json", "first.html"] : ["spreadsheet.json", "sheet1.jsonl"])
        assert.ok(names.includes(name), name);
    }
  }
});

test("v0.1.0 tools and attachment identifiers stay registered and documented", async () => {
  const tools = [
    "paseo_artifacts_render", "paseo_artifacts_read", "paseo_artifacts_resolve", "paseo_artifacts_patch",
    "paseo_artifacts_write_document", "paseo_artifacts_read_document",
    "paseo_artifacts_read_spreadsheet", "paseo_artifacts_edit_spreadsheet",
    "paseo_artifacts_export_spreadsheet", "paseo_artifacts_import_spreadsheet",
  ];
  const registered = Object.values(operations).flatMap((operation) => operation.tools);
  for (const tool of tools) assert.ok(registered.includes(tool), tool);
  assert.equal(source.id, "artifact-feedback");
  assert.equal(lookup.name, "artifacts.context");
  const contract = (await readFile("docs/architecture.md", "utf8"))
    .split("## Stable identifiers (from 0.1.0)")[1]?.split("\n## ")[0];
  for (const name of [...tools, source.id, lookup.name]) assert.ok(contract?.includes(name), name);
});
