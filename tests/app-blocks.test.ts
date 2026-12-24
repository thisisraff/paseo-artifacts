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
  assert.equal(await appBlocks(page("<p"), ["a"]), undefined);
  assert.equal(await appBlocks(page("a"), []), undefined);
  assert.equal(await appBlocks("(".repeat(20000), ["a"]), undefined);
});
