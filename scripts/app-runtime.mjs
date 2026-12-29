// Builds the one file every App runs on: React, Recharts and Tailwind's browser build.
// Also builds the worker that checks an App before it is saved or opened.
// Run node scripts/app-runtime.mjs after npm ci, then node scripts/notices.mjs.
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { build } from "esbuild";

const root = join(import.meta.dirname, "..");
// Paseo only bundles plugin files from client/, server/ and shared/.
export const runtimeFile = join(root, "server/app-runtime/runtime.js.gz");
export const checkFile = join(root, "server/app-runtime/check.js.gz");
export const exportsFile = join(root, "server/app-runtime/exports.json");

// What an App can import by name. Saving checks an App's imports against it.
async function exportNames() {
  const names = {};
  for (const name of ["react", "recharts"]) {
    const module = await import(name);
    names[name] = Object.keys(module.default ?? module).filter((key) => !key.startsWith("__")).sort();
  }
  names.artifacts = Object.keys(await import("./app-data.mjs")).sort();
  names.globals = await globalNames();
  return JSON.stringify(names, null, 2) + "\n";
}
// What a browser defines by itself, from TypeScript's own list and a few newer names it lacks.
async function globalNames() {
  const lib = join(root, "node_modules/typescript/lib");
  const files = (await readdir(lib)).filter((file) => /^lib\.(dom|es\d+)(\..*)?\.d\.ts$/.test(file));
  const found = new Set(["Iterator", "SpeechRecognition", "Temporal", "scheduler", "webkitSpeechRecognition", "arguments", "async", "exports", "globalThis", "module", "require", "undefined"]);
  for (const file of files)
    for (const [, name] of (await readFile(join(lib, file), "utf8")).matchAll(/^declare (?:var|let|const|function|class|namespace) (\w+)/gm))
      found.add(name);
  return [...found].sort();
}

export async function buildCheck() {
  const { outputFiles } = await build({
    absWorkingDir: root,
    entryPoints: ["server/app-check.ts"],
    bundle: true,
    minify: true,
    write: false,
    format: "cjs",
    platform: "node",
    target: "node20",
    charset: "ascii",
    // THIRD-PARTY-NOTICES.txt carries the licenses.
    legalComments: "none",
  });
  return outputFiles[0].text;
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
  // The check bundles the export list, so it comes second.
  await writeFile(exportsFile, exports);
  await writeFile(checkFile, gzipSync(await buildCheck(), { level: 9 }));
  console.log(`${code.length} bytes, ${gzipSync(code).length} gzipped\n${packages.join("\n")}`);
}
