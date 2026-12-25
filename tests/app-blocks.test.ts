import assert from "node:assert/strict";
import { test } from "node:test";
import { appBlocks } from "../server/app";

const app = `import { Bar, BarChart } from "recharts";
import { useState } from "react";
type Row = { month: string; sales: number };
const rows: Row[] = [{ month: "Jan", sales: 4 }]
const stock = [{ name: "Tea", left: 2 }];
const kpis = [
  { id: "revenue", label: "Revenue", value: 41 },
  { id: "orders", label: "Orders", value: 12 },
];
function Trend({ data }: { data: Row[] }) {
  return <BarChart data={data}><Bar dataKey="sales" /></BarChart>;
}
const Tile = ({ id, label }: { id: string; label: string }) => (
  <article data-art-id={id}><h2>{label}</h2></article>
);
function Note({ words }: { words: string }) {
  return <aside data-art-id="note">{words}</aside>;
}
export default function App() {
  const [open, setOpen] = useState(false);
  const total = rows.reduce((sum, row) => sum + row.sales, 0)
  return (
    <main data-art-id="app">
      <section data-art-id="trend"><h2>Trend {total}</h2><Trend data={rows} /></section>
      <section data-art-id="stock">{stock.map((s) => <p key={s.name}>{s.name}</p>)}</section>
      <button data-art-id={"toggle"} onClick={() => setOpen(!open)}>{open ? "Hide" : "Show"}</button>
      {kpis.map((k) => <article key={k.id} data-art-id={\`kpi-\${k.id}\`}>{k.label} {k.value}</article>)}
      <Tile id="margin" label="Margin" />
      <Tile id="returns" label="Returns" />
      <Note words="Prices are examples" />
    </main>
  );
}
`;
const ids = ["trend", "stock", "toggle", "kpi-revenue", "margin", "returns", "note", "app"];
async function changed(find: string, replace: string) {
  assert.equal(app.split(find).length, 2, find);
  const before = (await appBlocks(app, ids))!;
  const after = (await appBlocks(app.replace(find, replace), ids))!;
  return ids.filter((id) => before[id]!.hash !== after[id]?.hash);
}

test("a block changes with its own code and whatever in the file draws it, and with nothing else", async () => {
  // Its own code.
  assert.deepEqual(await changed("Trend {total}", "Sales {total}"), ["trend", "app"]);
  assert.deepEqual(await changed('"Hide"', '"Close"'), ["toggle", "app"]);
  // A component it uses, and the component's data.
  assert.deepEqual(await changed('<Bar dataKey="sales" />', '<Bar dataKey="sales" fill="red" />'), ["trend", "app"]);
  assert.deepEqual(await changed("sales: 4", "sales: 5"), ["trend", "app"]);
  assert.deepEqual(await changed("left: 2", "left: 3"), ["stock", "app"]);
  // A value computed beside it, and state.
  assert.deepEqual(await changed("sum + row.sales, 0", "sum + row.sales, 1"), ["trend", "app"]);
  assert.deepEqual(await changed("useState(false)", "useState(true)"), ["toggle", "app"]);
  // The list a repeated block is drawn from.
  assert.deepEqual(await changed("value: 41", "value: 42"), ["kpi-revenue", "app"]);
  // Only this use of a shared component, then the component itself.
  assert.deepEqual(await changed('label="Margin"', 'label="Profit"'), ["margin", "app"]);
  assert.deepEqual(await changed("<h2>{label}</h2>", "<h3>{label}</h3>"), ["margin", "returns", "app"]);
  // What a component is given counts for the block inside it.
  assert.deepEqual(await changed("Prices are examples", "Sample prices"), ["note", "app"]);
  // Imports, types, spacing and comments draw nothing.
  assert.deepEqual(await changed("{ Bar, BarChart }", "{ Bar, BarChart, LineChart }"), []);
  assert.deepEqual(await changed("sales: number }", "sales: number; note?: string }"), []);
  assert.deepEqual(await changed("  return (\n", "  // The page.\n  return (\n\n"), []);
});

test("names declared together count one by one", async () => {
  const source = `const tea = [1, 2], cups: Map<string, number> = new Map([["a", 1]]), { left, right } = { left: 1, right: 2 };
export default () => <main>
  <p data-art-id="tea">{tea.length}</p><p data-art-id="cups">{cups.size}</p><p data-art-id="left">{left}</p>
</main>;`;
  const ids = ["tea", "cups", "left"];
  const before = (await appBlocks(source, ids))!;
  const changed = async (find: string, replace: string) => {
    const after = (await appBlocks(source.replace(find, replace), ids))!;
    return ids.filter((id) => before[id]!.hash !== after[id]!.hash);
  };
  assert.deepEqual(await changed("[1, 2]", "[1, 3]"), ["tea"]);
  assert.deepEqual(await changed('["a", 1]', '["a", 2]'), ["cups"]);
  assert.deepEqual(await changed("left: 1", "left: 4"), ["left"]);
  assert.deepEqual(ids.map((id) => before[id]!.uses.map((use) => use.name)), [["tea"], ["cups"], []]);
});

test("a block's place in the source comes with the names it uses", async () => {
  const { trend, "kpi-revenue": kpi, gone } = (await appBlocks(app, ["trend", "kpi-revenue", "gone"]))!;
  assert.deepEqual(trend!.lines, [{ line: 24, endLine: 24 }]);
  assert.deepEqual(trend!.uses, [
    { name: "rows", line: 4, endLine: 4 },
    { name: "Trend", line: 10, endLine: 12 },
    { name: "total", line: 21, endLine: 21 },
  ]);
  assert.deepEqual(kpi!.lines, [{ line: 27, endLine: 27 }]);
  // Tile takes any ID, so nothing proves that this one can't exist.
  assert.deepEqual(gone!.lines, [{ line: 14, endLine: 14 }]);
});

test("a removed block is known only when every ID in the source is readable", async () => {
  const page = (body: string) => `export default function App() { return <main>${body}</main>; }`;
  assert.deepEqual(await appBlocks(page('<p data-art-id="a">A</p>'), ["b"]), { b: null });
  assert.deepEqual(await appBlocks(page("{[1].map((n) => <p data-art-id={'row-' + n}>{n}</p>)}"), ["card-1"]), { "card-1": null });
  // An ID in an object can reach an element without an attribute, so nothing proves that one is gone.
  const attrs = 'const attrs = { "data-art-id": "a", title: "T" };\n';
  for (const [before, body] of [[attrs, "<p {...attrs}>A</p>"], ["", '{createElement("p", { "data-art-id": "a", title: "T" })}'], [attrs, '{createElement("p", attrs)}']]) {
    const source = before + page(body!);
    const found = (await appBlocks(source, ["a", "b"]))!;
    assert.ok(found.a && found.b, body);
    assert.notEqual((await appBlocks(source.replace('"T"', '"U"'), ["a"]))!.a!.hash, found.a.hash, body);
    assert.equal((await appBlocks(source.replace("<main>", "<main>Hi"), ["a"]))!.a!.hash, found.a.hash, body);
  }
  assert.ok((await appBlocks('const key = "data-art-id";\n' + page('{createElement("p", { [key]: "a" })}'), ["a"]))!.a);
  // Spreading something else says nothing about IDs, and neither does a spread inside an attribute.
  assert.deepEqual(await appBlocks(page("<p {...{ title: 'T' }}>A</p>"), ["a"]), { a: null });
  assert.deepEqual((await appBlocks(attrs + page("<i style={{ ...x }} /><p {...attrs}>A</p>"), ["a"]))!.a!.lines, [{ line: 2, endLine: 2 }, { line: 1, endLine: 1 }]);
  assert.equal(await appBlocks(page("<p"), ["a"]), undefined);
  assert.equal(await appBlocks(page("a"), []), undefined);
  assert.equal(await appBlocks("(".repeat(20000), ["a"]), undefined);
});

// Each case: what stands before the App, what the part "p" draws, one edit, and whether it counts as a change to the part.
const edits: [name: string, before: string, draws: string, find: string, replace: string, counts: boolean][] = [
  // Types end nothing early.
  ["a value typed Record<string, {...}>", 'const d: Record<string, { label: string }> = { a: { label: "One" } };', "{d.a.label}", '"One"', '"Two"', true],
  ["a value in new Map<string, [...]>", 'const d = new Map<string, [number, number]>([["a", [1, 2]]]);', "{d.size}", "[1, 2]", "[1, 3]", true],
  ["a function that returns {...}", "function f(): { sum: number } { return { sum: 1 }; }", "{f().sum}", "sum: 1", "sum: 2", true],
  ["a function that returns {...}[]", 'function f(): { m: string }[] { return [{ m: "a" }]; }', "{f()[0].m}", '"a"', '"b"', true],
  ["a function that returns Array<{...}>", "function f(): Array<{ a: number }> { return [{ a: 1 }]; }", "{f()[0].a}", "a: 1", "a: 2", true],
  ["a generic arrow function", "const f = <T,>(x: T): { v: T } => ({ v: x });", "{f(1).v}", "v: x", "v: [x]", true],
  ["a class that extends D<{...}>", "class D<T> { a?: T }\nclass C extends D<{ a: number }> { n = 1; }", "{new C().n}", "n = 1", "n = 2", true],
  // Types draw nothing.
  ["an annotation", "const d: number[] = [1];", "{d[0]}", "number[]", "Array<number>", false],
  ["an annotation over several lines", "const d: { a: number } = { a: 1 }\nconst e = 2", "{d.a}", "{ a: number }", "{\n  a: number;\n  b?: string;\n}", false],
  ["as, satisfies and !", "const d = [1] as number[];", "{d[0]}", " as number[]", " satisfies {\n}", false],
  ["a parameter's type and a return type", "function f(a: number): number { return a; }", "{f(1)}", "(a: number): number", "(a?: any): unknown", false],
  ["a type inside the part", "", "{[1].map((n: number) => n)}", "n: number", "n: any", false],
  // Later writes to what the part draws.
  ["a push in a loop", "const r: number[] = []; for (let i = 0; i < 9; i++) r.push(i * 2);", "{r.join()}", "i * 2", "i * 3", true],
  ["a later assignment", 'let d = "a"; if (1) d = "b";', "{d}", '"b"', '"c"', true],
  ["a sum in a loop", "let d = 0; for (const n of [1]) d += n * 2;", "{d}", "n * 2", "n * 3", true],
  ["an in-place sort", "const r = [2, 1]\nr.sort((a, b) => a - b)", "{r.join()}", "a - b", "b - a", true],
  ["a write to a field", "const d: any = { a: [{}] }; d.a[0].b = 1;", "{d.a[0].b}", "= 1", "= 2", true],
  ["a value that a write uses", "const n = 1; const r: number[] = []; r.push(n);", "{r.join()}", "n = 1", "n = 2", true],
  ["a state setter in an effect", "function P() { const [n, setN] = useState(0); useEffect(() => { setN(5); }, []); return <b>{n}</b>; }", "<P />", "setN(5)", "setN(6)", true],
  ["a dispatch", "const useIt = (): any => []; function P() { const [n, go] = useIt(); go({ to: 5 }); return <b>{n}</b>; }", "<P />", "to: 5", "to: 6", true],
  ["a write to something else", "const r = [1], q = [1]; q.push(2);", "{r.join()}", "push(2)", "push(3)", false],
  ["a write to another name spelled the same", "const r = [1]; { const r = [1]; r.push(2); }", "{r.join()}", "push(2)", "push(3)", false],
  ["reading it elsewhere", "const r = [1]; const q = r.slice(0);", "{r.join()}", "slice(0)", "slice(1)", false],
];
const drawn = (before: string, draws: string) => `import { useEffect, useState } from "react";
${before}
export default function App() { return <main><p data-art-id="p">${draws}</p></main>; }`;
for (const [name, before, draws, find, replace, counts] of edits)
  test(`${name}: an edit ${counts ? "counts" : "doesn't count"}`, async () => {
    const source = drawn(before, draws);
    assert.equal(source.split(find).length, 2, find);
    const [old, now] = await Promise.all([source, source.replace(find, () => replace)].map((s) => appBlocks(s, ["p"])));
    assert.equal(old!.p!.hash !== now!.p!.hash, counts);
  });

test("a setter called beside the part counts, and the part's own surroundings don't", async () => {
  const page = `import { useState } from "react";
export default function App() {
  const [n, setN] = useState(0);
  return <main>{n < 9 && <p data-art-id="p">{n}</p>}<button onClick={() => setN(n + 1)}>Add</button><i>Hi</i></main>;
}`;
  const read = async (source: string) => (await appBlocks(source, ["p"]))!.p!;
  const old = await read(page);
  assert.notEqual((await read(page.replace("n + 1", "n + 2"))).hash, old.hash);
  assert.deepEqual(old.uses.map((use) => use.name), []);
  for (const [find, replace] of [["n < 9", "n < 5"], ["Hi", "Hello"]])
    assert.equal((await read(page.replace(find!, replace!))).hash, old.hash);
});
