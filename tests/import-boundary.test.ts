import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { test } from "node:test";

// oxlint 1.98 has no no-restricted-syntax, and no-restricted-properties doesn't match
// import.meta, so this one rule is a scan. Any import.meta, including import.meta["url"]. The other import boundaries live in .oxlintrc.json.
const root = join(import.meta.dirname, "..");
async function sources(dir: string): Promise<string[]> {
  const files = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await sources(path)));
    else if (/\.(ts|tsx|mts|cts|js|mjs|cjs)$/.test(entry.name)) files.push(path);
  }
  return files;
}

test("the plugin server never uses import.meta", async () => {
  // shared/ is bundled into the server too.
  const files = [
    ...(await sources(join(root, "server"))),
    ...(await sources(join(root, "shared"))),
    join(root, "index.server.ts"),
  ];
  const found = [];
  for (const file of files)
    for (const [i, line] of (await readFile(file, "utf8")).split("\n").entries())
      if (/\bimport\s*\.\s*meta\b/.test(line))
        found.push(`${relative(root, file)}:${i + 1}: ${line.trim()}`);
  assert.deepEqual(
    found,
    [],
    "The plugin server is bundled to CJS and run with eval, so import.meta (url, dirname, filename) breaks in the daemon. Inline the bytes or import the module instead.",
  );
});

test("the workspace artifacts folder is named only in server/files.ts", async () => {
  const files = [...(await sources(join(root, "server"))), join(root, "index.server.ts")];
  const found = [];
  for (const file of files)
    if (!file.endsWith(join("server", "files.ts")))
      for (const [i, line] of (await readFile(file, "utf8")).split("\n").entries())
        if (/["'`]artifacts["'`]/.test(line)) found.push(`${relative(root, file)}:${i + 1}: ${line.trim()}`);
  assert.deepEqual(found, [], "Use artifactsFolder or artifactRoot from server/files.ts");
});
