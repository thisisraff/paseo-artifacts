// Builds the one file every App runs on: React, Recharts and Tailwind's browser build.
// Run node scripts/app-runtime.mjs after npm ci, then node scripts/notices.mjs.
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { build } from "esbuild";

const root = join(import.meta.dirname, "..");
// Paseo only bundles plugin files from client/, server/ and shared/.
export const runtimeFile = join(root, "server/app-runtime/runtime.js.gz");
export const exportsFile = join(root, "server/app-runtime/exports.json");

// What an App can import by name. Saving checks an App's imports against it.
async function exportNames() {
  const names = {};
  for (const name of ["react", "recharts"]) {
    const module = await import(name);
    names[name] = Object.keys(module.default ?? module).filter((key) => !key.startsWith("__")).sort();
  }
  return JSON.stringify(names, null, 2) + "\n";
}

export async function buildRuntime() {
  const { outputFiles, metafile } = await build({
    absWorkingDir: root,
    entryPoints: ["scripts/app-runtime-entry.mjs"],
    outfile: "runtime.js",
    bundle: true,
    minify: true,
    write: false,
    metafile: true,
    format: "iife",
    platform: "browser",
    target: "es2022",
    charset: "ascii",
    // THIRD-PARTY-NOTICES.txt carries the licenses.
    legalComments: "none",
    define: { "process.env.NODE_ENV": '"production"' },
  });
  // Lockfile paths of the packages whose code is in the file.
  const packages = new Set();
  for (const [file, { bytesInOutput }] of Object.entries(metafile.outputs["runtime.js"].inputs)) {
    const path = file.match(/^.*node_modules\/(?:@[^/]+\/)?[^/]+/)?.[0];
    if (path && bytesInOutput) packages.add(path);
  }
  return { code: outputFiles[0].text, packages: [...packages].sort(), exports: await exportNames() };
}

if (import.meta.main) {
  const { code, packages, exports } = await buildRuntime();
  await writeFile(runtimeFile, gzipSync(code, { level: 9 }));
  await writeFile(exportsFile, exports);
  console.log(`${code.length} bytes, ${gzipSync(code).length} gzipped\n${packages.join("\n")}`);
}
