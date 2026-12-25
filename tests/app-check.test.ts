import { home } from "./home";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { syncBuiltinESMExports } from "node:module";
import { test } from "node:test";
import threads from "node:worker_threads";
import { checkApp } from "../server/app";
import { listDesigns } from "../server/designs";
import { initialize, preview, publish } from "../server/store";

const app = (body: string) => `export default function App() { return ${body}; }`;
// Sucrase reads each level twice, so its time doubles with every one.
const slow = (levels: number) => app("(a=".repeat(levels) + "1" + ")=>1".repeat(levels));
const screen = { id: "x", title: "X", width: 800, height: 600, mode: "component" as const };

async function studio() {
  const root = await mkdtemp(join(home, "check-"));
  const key = await initialize(root, "Check");
  const { sourceRevision } = await publish(root, key, app("<p>Hi</p>"), "Check", screen);
  const file = join(root, "artifacts/designs", key, "x.tsx");
  return { root, key, file, sourceRevision };
}

// First, while no worker is waiting for reuse.
test("a worker that couldn't start is tried again for the same App", async () => {
  const { Worker } = threads;
  threads.Worker = class { constructor() { throw Error("No threads left"); } } as never;
  syncBuiltinESMExports();
  const source = app("<p>Threads</p>");
  try {
    await assert.rejects(checkApp(source), /No threads left/);
  } finally {
    threads.Worker = Worker;
    syncBuiltinESMExports();
  }
  assert.ok((await checkApp(source)).code);
});

test("a busy plugin still takes an answer that arrived in time", async () => {
  const answer = checkApp(app("<p>Busy</p>"));
  const until = Date.now() + 2300;
  while (Date.now() < until);
  assert.equal((await answer).problem, undefined);
});

test("an App that takes too long to check is refused while other work stays fast", async () => {
  const [annex, other] = await Promise.all([studio(), studio()]);
  await writeFile(annex.file, slow(60));
  const started = Date.now();
  let open;
  const opening = preview(annex.root, annex.key).then((design) => (open = design));
  let slowest = 0;
  while (!open) {
    const from = performance.now();
    await new Promise((done) => setTimeout(done, 5));
    await listDesigns(other.root);
    slowest = Math.max(slowest, performance.now() - from);
  }
  assert.ok(Date.now() - started < 4000, `${Date.now() - started} ms`);
  assert.ok(slowest < 500, `${slowest} ms`);
  const refusal = /^This App is too complex to check; simplify the deeply nested code\.$/;
  assert.match((await opening).boards[0].error!, refusal);
  // The answer is kept, so the studio's next refresh doesn't pay again.
  const again = Date.now();
  await preview(annex.root, annex.key);
  assert.ok(Date.now() - again < 500);
  await assert.rejects(
    publish(other.root, other.key, slow(61), "Check", screen, other.sourceRevision),
    { message: refusal },
  );
  assert.equal((await preview(other.root, other.key)).boards[0].error, null);
});

test("many slow Apps don't hold up a good one", async () => {
  const [annex, other] = await Promise.all([studio(), studio()]);
  await publish(annex.root, annex.key, app("<p>Two</p>"), "Check", { ...screen, id: "y" });
  const slowOnes = Array.from({ length: 8 }, async (_, i) => {
    const { root, key, file } = await studio();
    await writeFile(file, slow(70 + i));
    return preview(root, key);
  });
  await new Promise((done) => setTimeout(done, 300));
  await writeFile(other.file, app("<p>Changed</p>"));
  const from = Date.now();
  assert.equal((await preview(other.root, other.key)).boards[0].error, null);
  assert.ok(Date.now() - from < 3500, `${Date.now() - from} ms`);
  for (const design of await Promise.all(slowOnes)) assert.match(design.boards[0].error!, /too complex/);
});

test("nesting that is too deep is refused with that reason", async () => {
  const { root, key, file, sourceRevision } = await studio();
  const divs = app("<div>".repeat(5000) + "</div>".repeat(5000));
  const callbacks = app("f(() => ".repeat(5000) + "1" + ")".repeat(5000));
  for (const source of [divs, callbacks]) {
    await assert.rejects(publish(root, key, source, "Check", screen, sourceRevision),
      { message: /nested too deep.*separate components/ });
    await writeFile(file, source);
    const [board] = (await preview(root, key)).boards;
    assert.match(board.error!, /nested too deep/);
    assert.equal((board as { source: string }).source, source);
    await writeFile(file, app("<p>Hi</p>"));
  }
});

test("names nobody defined are refused, all at once", async () => {
  const problem = async (source: string) => (await checkApp(source)).problem;
  assert.equal(
    await problem(`import { useState } from "react";
import { BarChart } from "recharts";
const rows = [{ cost: 1 }];
function Row() { const local = 1; return <li>{local}</li>; }
export default function App() {
  const [n, setN] = useState(totl);
  return <main onClick={() => setN(n + 1)}><BarChart data={rows}><Bar dataKey="cost" /></BarChart>
    <Row />{local}{totl}</main>;
}`),
    "Not defined: totl (line 6, line 8), Bar (line 7), local (line 8). Define or import each one, or correct its name.",
  );
  assert.match((await problem("export default () => { const [n] = React.useState(0); return n; };"))!, /^Not defined: React \(line 1\)/);
  assert.match((await problem("const a = 1;\nexport default () => ({ a, b }).a;"))!, /^Not defined: b \(line 2\)/);
});

test("every way to define a name passes", async () => {
  const source = `import React, { useState as state, type ReactNode } from "react";
import * as R from "recharts";
enum Color { Red, Blue = 4 }
type Props<T = Missing> = { children?: ReactNode; row: T };
interface Later { of: Unknown }
declare const fromElsewhere: number;
class Box<T> extends Map<string, T> { size2 = 1; static kind = Color.Red; #hidden = 2; get area() { return this.#hidden + Box.kind; } }
function outer(x: number, [y, { z = x }]: any = [1, {}], ...more: number[]) {
  for (var early = 0, late = 1; early < 2; early++) late += early;
  for (var last of more) if (last) break;
  console.log(early, late, last);
  loop: for (let i = 0, j = 1; i < x; i++) { if (i > j) break loop; else continue loop; }
  return typeof nowhere === "undefined" ? arguments.length : y + z + more.length + hoisted;
  var hoisted = 1;
}
const again = function self(n: number): number { return n ? self(n - 1) : 0; };
const Named = class Inner { static make() { return new Inner(); } };
const grab = async ({ a: { b = 1 } = {}, "c-d": e, ...rest }: any) => { try { await b; } catch (error) { console.log(error, e, rest); } catch2(); };
function catch2() { switch (1 as number) { case 1: { let only = 2; return only; } default: return Math.max(1); } }
function* steps() { yield* [1]; }
const tag = (parts: TemplateStringsArray, ...rest: unknown[]) => \`\${parts[0]}\${rest.map((r) => \`\${r}\`)}\`;
export const helper = () => { for (const [k, v] of Object.entries({ a: 1 })) if (v) return k; };
export const memo = React.memo(function Memo({ children }: Props) { return <>{children}</>; });
let count = 0;
export default function App({ row = "x" as string }: Partial<Props<string>>) {
  const [n, setN] = state<number>(0);
  const spread = { n, count };
  const Chart = R.BarChart;
  React.useEffect(() => { const timer = window.setTimeout(() => setN((old) => old + (count += 1)), 10); return () => clearTimeout(timer); }, []);
  return <main {...spread} aria-label={tag\`a\${n}\`} style={{ color: "red" }}>
    <Chart data={[]} /><R.Tooltip content={({ payload, label }) => <b>{label}{payload?.length}</b>} />
    {[1, 2].map((item, i) => <li key={i} onClick={(event) => { event.preventDefault(); outer(item); grab({}); }}>{item}</li>)}
    {helper()}{again(1)}{String(Named)}{[...steps()]}{new Box().area}{row}{new Intl.NumberFormat("en").format(NaN)}{localStorage && crypto.randomUUID()}
    {new SpeechRecognition().lang}{Temporal.Now.plainDateISO().toString()}{String(scheduler.yield())}
  </main>;
}`;
  assert.equal((await checkApp(source)).problem, undefined);
});
