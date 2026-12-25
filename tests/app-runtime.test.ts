import "./home";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import contribute from "../index.server";
import { checkApp } from "../server/app";
import { appRuntime } from "../server/app-runtime";
import { appPage, readAppRuntime } from "../shared/app-runtime";
// @ts-expect-error Plain JS bundled into the App runtime.
import { loadApp } from "../scripts/app-load.mjs";
// @ts-expect-error Plain JS build script.
import { buildCheck, buildRuntime, checkFile, exportsFile, runtimeFile } from "../scripts/app-runtime.mjs";

const root = join(import.meta.dirname, "..");
const built = buildRuntime() as Promise<{ code: string; packages: string[]; exports: string }>;

test("the committed App runtime matches its script and lockfile", async () => {
  const lock = JSON.parse(await readFile(join(root, "package-lock.json"), "utf8")).packages;
  const { code, packages, exports } = await built;
  for (const path of packages) {
    const installed = JSON.parse(await readFile(join(root, path, "package.json"), "utf8"));
    assert.equal(installed.version, lock[path].version, `${path} is not the locked version. Run npm ci`);
  }
  assert.ok(
    gunzipSync(await readFile(runtimeFile)).toString() === code,
    "The App runtime is stale. Run node scripts/app-runtime.mjs",
  );
  assert.equal(await readFile(exportsFile, "utf8"), exports, "The export list is stale. Run node scripts/app-runtime.mjs");
});

test("the committed App check matches its source", async () => {
  const code = gunzipSync(await readFile(checkFile)).toString();
  assert.ok(code === (await buildCheck()), "The App check is stale. Run node scripts/app-runtime.mjs");
});

test("the notices credit every package inside the runtime", async () => {
  const notices = await readFile(join(root, "THIRD-PARTY-NOTICES.txt"), "utf8");
  for (const path of (await built).packages) {
    const { name, version } = JSON.parse(await readFile(join(root, path, "package.json"), "utf8"));
    assert.ok(notices.includes(`${name}@${version}\n`), `Run node scripts/notices.mjs to include ${name}`);
  }
  // Code copied into those packages, under its own license.
  for (const text of [
    "Adapted from clsx v2.1.1.",
    "Copyright (c) Luke Edwards <luke.edwards05@gmail.com>",
    "derived from Lodash",
    "Copyright OpenJS Foundation and other contributors",
    "https://github.com/mourner/quickselect",
    "Copyright 2018 Vladimir Agafonkin",
  ])
    assert.ok(notices.includes(text), `The notices miss "${text}"`);
});

test("the runtime can sit in a script element and in Paseo's server bundle", async () => {
  const { code } = await built;
  // The first two change how HTML reads a script. Paseo's compiler follows the others as imports.
  assert.doesNotMatch(code, /<\/script|<!--|\brequire\s*\(|\bimport\s*\(/i);
});

test("the plugin serves the runtime by hash", async () => {
  const handlers = new Map<string, Function>();
  const dispose = contribute({
    addHook: () => () => {},
    registerSettings: () => ({ read: async () => ({ status: "ready", values: { automatic: true } }) }),
    handle: (contract: { name: string }, handler: Function) => handlers.set(contract.name, handler),
  } as never);
  dispose();
  const read = handlers.get(readAppRuntime.name)!;
  assert.ok(read({ hash: appRuntime().hash }) === (await built).code);
  assert.throws(() => read({ hash: "0".repeat(64) }), /Reopen this App/);
});

test("Sucrase compiles an App to code that can't end its script element", async () => {
  const { code } = await checkApp(`import { useState } from "react";
    type Props = { title?: string };
    export default function App({ title = "</script>" }: Props) {
      const [n] = useState<number>(1);
      return <p className="p-4">{title}{n}</p>;
    }`);
  assert.ok(code);
  const exports = {} as { default(props: object): unknown };
  new Function("require", "exports", code)(
    (name: string) =>
      name === "react" ? { useState: (n: number) => [n] } : { jsx: Array.of, jsxs: Array.of },
    exports,
  );
  assert.deepEqual(exports.default({}), [
    "p", { className: "p-4", children: ["</script>", 1] },
  ]);
  assert.equal(appPage("", code).match(/<\/script/g)!.length, 2);
  assert.match((await checkApp("export default () => <p>")).problem!, /^Syntax error at line 1, column \d+/);
});

test("only a component runs as an App", async () => {
  const load = createRequire(import.meta.url);
  const run = async (source: string) => loadApp((await checkApp(source)).code!, load);
  for (const value of ['"hello"', '"div"', '""', "42", "true", "null", "undefined", "{}", "[]", "<p>Hi</p>", "<></>", "React.Fragment", "React.createContext(0)"])
    await assert.rejects(run(`import React from "react";\nexport default ${value};`), { message: "An App needs one component as its default export." }, value);
  for (const value of ["function App() { return <p />; }", "class App extends React.Component {}", "React.memo(() => <p />)", "React.forwardRef(() => <p />)", "React.lazy(async () => ({ default: () => <p /> }))"])
    assert.ok(await run(`import React from "react";\nexport default ${value};`), value);
});
