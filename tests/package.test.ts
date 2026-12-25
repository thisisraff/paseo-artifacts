import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import ts from "typescript";

const read = (path: string) => readFileSync(path, "utf8");

test("public documentation omits personal attributions and internal team terms", () => {
  // Keep the name out of the exported test source as well.
  const internal = /\b(?:Raf{2}|leads?|reviewers?|engineers?|lanes?)\b/i;
  const docs = ["README.md", "CHANGELOG.md", "docs/architecture.md", "docs/one-library.md", "docs/qa.md"];
  for (const entry of readdirSync("fixtures", { recursive: true, withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith(".md")) docs.push(join(entry.parentPath, entry.name));
  }
  const hits = docs.flatMap(file =>
    read(file).split("\n").flatMap((line, index) =>
      internal.test(line) ? [`${file}:${index + 1}`] : [],
    ),
  );
  assert.deepEqual(hits, []);
});

function dependsOnHandoff(source: string, file = "probe.ts") {
  // Inspect literal values independently of the surrounding calls. Format values
  // use formatSchema.enum.design so a bare directory argument is never ambiguous.
  function visit(node: ts.Node): true | undefined {
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node)) {
      const value = node.text.replaceAll("\\", "/");
      if (/^(?:design(?:$|\/)|\.\/design)|(?<!\/)\/design\//.test(value)) return true;
      if (/(?:^|\/)\.\.\/design(?:$|\/)/.test(value)) return true;
    }
    return ts.forEachChild(node, visit);
  }
  return !!visit(ts.createSourceFile(file, source, ts.ScriptTarget.Latest));
}

test("the public package guard catches bare arguments and nested calls", () => {
  // Build probe source at runtime so the guard can also scan this file.
  const parentDesign = ".." + "/design";
  const probes = [
    'join(process.cwd(), "design", "private")',
    'resolve(process.cwd(), "design", "private")',
    'await cp("design", target)',
    'await readdir("design")',
    `await readdir(new URL("${parentDesign}", import.meta.url))`,
    `await cp("../${parentDesign}/private", target)`,
    `await readdir("nested/${parentDesign}")`,
    'const source = "design/private"',
    "const source = './design'",
    'const source = `design/${file}`',
  ];
  assert.deepEqual(probes.filter(source => !dependsOnHandoff(source)), []);
  assert.equal(dependsOnHandoff('join("artifacts", "designs", key, "design.json")'), false);
  assert.equal(dependsOnHandoff('new URL("../designs", import.meta.url)'), false);
});

test("tests and scripts do not depend on the internal design directory", () => {
  const offenders: string[] = [];
  for (const root of ["tests", "scripts"]) {
    for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const file = join(entry.parentPath, entry.name);
      const source = read(file);
      if (dependsOnHandoff(source, file)) offenders.push(file);
    }
  }
  assert.deepEqual(offenders, [], "Use public fixtures for these tests and scripts: " + offenders.join(", "));
});

test("distribution includes the Canvas notice and credits all locked runtime packages", () => {
  assert.ok(read("LICENSE").includes(read("server/LICENSE.canvas")));
  const file = "THIRD-PARTY-NOTICES.txt";
  assert.ok(JSON.parse(read("package.json")).files.includes(file));
  const notices = read(file);
  const lock: Record<string, { dev?: boolean; version: string }> =
    JSON.parse(read("package-lock.json")).packages;
  for (const [path, pkg] of Object.entries(lock)) {
    if (!path || pkg.dev) continue;
    const id = path.split("node_modules/").at(-1) + "@" + pkg.version;
    assert.ok(notices.includes(id + "\n"), "Run node scripts/notices.mjs to include " + id);
  }
});

test("the picture renderer and its fonts ship with their whole licences", () => {
  // The notices leave out spaces at the ends of lines.
  const text = (path: string) => read(path).replace(/[ \t]+$/gm, "").trim();
  const notices = text("THIRD-PARTY-NOTICES.txt");
  // Each package's section ends at the next rule.
  const section = (name: string) =>
    notices.split("\n" + "=".repeat(72) + "\n").find((part) => part.trimStart().startsWith(name + "@")) ?? "";
  const { version } = JSON.parse(read("node_modules/@resvg/resvg-wasm/package.json"));
  const engine = section("@resvg/resvg-wasm");
  assert.ok(engine.includes(`source form is available at https://github.com/yisibl/resvg-js/tree/v${version}.`));
  assert.ok(engine.includes(text("scripts/licenses/MPL-2.0.txt")));
  assert.match(engine, /Mozilla Public License Version 2\.0[^]*10\. Versions of the License[^]*Exhibit B/);
  // Upstream publishes no list of what it compiled in, but the file names most of it.
  const wasm = readFileSync("node_modules/@resvg/resvg-wasm/index_bg.wasm", "latin1");
  const crates = new Set([...wasm.matchAll(/index\.crates\.io-[\da-f]+\/([\w-]+?)-(\d+\.\d+\.\d+)\//g)].map((m) => m[1] + " " + m[2]));
  assert.ok(crates.size > 30);
  for (const crate of crates) assert.match(engine, new RegExp("^For .*\\b" + crate.replaceAll(".", "\\.") + "[,:]", "m"));
  assert.match(engine, /For alloc-no-stdlib[^]*?Redistributions in binary form/);
  assert.match(engine, /For tiny-skia 0\.10\.0[^]*?Redistributions in binary form/);
  // Its own notice only names its licence files.
  assert.match(engine, /For siphasher[^]*?Used here under the Apache License, whose full text is under @ironcalc\/wasm-xlsx above\./);
  assert.match(section("@ironcalc/wasm-xlsx"), /Apache License\s+Version 2\.0, January 2004[^]*?END OF TERMS AND CONDITIONS/);
  assert.match(engine, /For Unicode data[^]*?UNICODE, INC\. LICENSE AGREEMENT/);
  assert.match(engine, /zimond\/resvg\/tree\/3495d870/);
  for (const font of ["arimo", "noto-emoji", "noto-sans-symbols-2"]) {
    const own = section("@expo-google-fonts/" + font);
    assert.ok(own.includes(text(`node_modules/@expo-google-fonts/${font}/LICENSE_FONT`)), font);
    assert.match(own, /SIL OPEN FONT LICENSE[^]*OTHER DEALINGS IN THE FONT SOFTWARE/, font);
  }
});

test("Git installs prepare locked dependencies for the existing plugin id", () => {
  const manifest = JSON.parse(read("paseo-plugin.json"));
  const pkg = JSON.parse(read("package.json"));
  const lock = JSON.parse(read("package-lock.json"));
  assert.equal(manifest.id, "paseo-artifacts");
  assert.equal(pkg.version, lock.packages[""].version);
  assert.deepEqual(manifest.build, [["npm", "ci", "--omit=dev", "--ignore-scripts"]]);
});
