// Regenerate from the installed, locked production tree after npm ci.
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { buildRuntime } from "./app-runtime.mjs";

const read = (path) => readFileSync(path, "utf8").replaceAll("\r\n", "\n");
// What upstream compiled into the renderer. A new version needs a new list.
const crates = (version) => {
  const text = read("scripts/licenses/resvg-wasm-crates.txt");
  if (!text.startsWith("Rust crates compiled into @resvg/resvg-wasm " + version + "\n"))
    throw Error("Update scripts/licenses/resvg-wasm-crates.txt for " + version);
  return text;
};
const sections = [
  "Paseo Artifacts third-party notices\n\n" +
    "See LICENSE for the adapted Design Canvas 0.5.0 code and its upstream notices.\n" +
    "Run node scripts/notices.mjs after npm ci to regenerate this file.",
];
// Build-time packages whose code ships inside the committed App runtime.
const { packages: bundled } = await buildRuntime();
for (const [path, entry] of Object.entries(JSON.parse(read("package-lock.json")).packages)) {
  if (!path || (entry.dev && !bundled.includes(path))) continue;
  const local = (file) => read(path + "/" + file);
  const { name, version, license, author } = JSON.parse(local("package.json"));
  if (version !== entry.version) throw Error("Run npm ci before generating notices.");
  const texts = readdirSync(path)
    .filter((file) => /^(licen[cs]e|notice|third[-_]party[-_]notices)/i.test(file))
    .sort()
    .map(local);
  if (name === "jszip") texts[0] = texts[0].split("\nGPL version 3")[0];
  if (name === "@resvg/resvg-wasm")
    texts.push(
      "Shipped unmodified. Its source form is available at https://github.com/yisibl/resvg-js/tree/v" + version + ".",
      read("scripts/licenses/MPL-2.0.txt"),
      crates(version),
    );
  if (name === "isarray")
    texts.push(local("README.md").split("## License")[1].replaceAll("&lt;", "<").replaceAll("&gt;", ">"));
  if (name === "https")
    texts.push("Author: " + author + "\nThis metadata-only package declares ISC in package.json and supplies no license file.");
  if (name === "pako") texts.push(local("lib/zlib/inflate.js").split("\n\n")[1]);
  if (name === "docx")
    texts.push(local("dist/index.mjs").match(/\/\*\*\n\* @license MIT[\s\S]*?\*\//)?.[0]);
  // Code these copied from elsewhere, and its license, are only named in the source.
  if (name === "recharts") texts.push(local("es6/util/clsx.js").match(/\/\*![\s\S]*?\*\//)?.[0]);
  if (name === "d3-array")
    texts.push(
      local("dist/d3-array.js").match(/\/\/ Based on .*quickselect\n\/\/ ISC license.*/)?.[0],
      "ISC License\n\n" + texts[0].slice(texts[0].indexOf("Permission to use")),
    );
  if (!license || !texts.length || texts.some((text) => !text?.trim()))
    throw Error("Missing license for " + path);
  sections.push([name + "@" + version + "\n" + license, ...texts.map((text) => text.trim())].join("\n\n"));
}
writeFileSync("THIRD-PARTY-NOTICES.txt", sections.join("\n\n" + "=".repeat(72) + "\n\n").replace(/[ \t]+$/gm, "") + "\n");
