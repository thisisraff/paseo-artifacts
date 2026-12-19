import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { builtinModules } from "node:module";
import { join } from "node:path";
import { test } from "node:test";

const root = join(import.meta.dirname, "..");
const json = async (name: string) => JSON.parse(await readFile(join(root, name), "utf8"));
async function sources(dir: string): Promise<string[]> {
  const files = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await sources(path)));
    else if (/\.(ts|tsx)$/.test(entry.name)) files.push(path);
  }
  return files;
}

// A Git or registry install runs only the manifest's build commands, without dev dependencies.
// Static, side-effect, dynamic and require() imports of a bare package.
const specs = (code: string) =>
  [...code.matchAll(/(?:\bfrom\s*|^\s*import\s*|\bimport\s*\(\s*|\brequire\s*\(\s*)["']([^"'.][^"']*)["']/gm)].map((m) => m[1]);

test("the package scan sees every import form", () => {
  const code = 'import a from "a";\nimport "b";\nconst c = require("c");\nawait import(\'d\');\nexport { e } from "e";\nimport f from "./f";';
  assert.deepEqual(specs(code), ["a", "b", "c", "d", "e"]);
});

test("a Git install gets every runtime package the plugin imports", async () => {
  assert.deepEqual((await json("paseo-plugin.json")).build, [
    ["npm", "ci", "--omit=dev", "--ignore-scripts"],
  ]);
  const { dependencies } = await json("package.json");
  const host = /^(@getpaseo\/plugin|react|react-native|@tanstack\/react-query|zod)(\/|$)/;
  const missing = new Set<string>();
  const files = [
    ...(await Promise.all(["client", "server", "shared"].map((d) => sources(join(root, d))))).flat(),
    join(root, "index.client.tsx"),
    join(root, "index.server.ts"),
  ];
  for (const file of files)
    for (const spec of specs(await readFile(file, "utf8"))) {
      const name = spec.match(/^(@[^/]+\/[^/]+|[^/]+)/)![1];
      if (!spec.startsWith("node:") && !builtinModules.includes(name) && !host.test(spec) && !dependencies[name])
        missing.add(name);
    }
  assert.deepEqual([...missing], [], "Move these to dependencies so npm ci --omit=dev installs them");
});
