// Synthetic Lisbon trip budget in the spreadsheet source format.
// Usage: node scripts/spreadsheet.mjs <workspace> [expense rows]
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

const items = {
  Food: ["Pastel de nata at the bakery", "Bifana lunch by the river", "Seafood dinner in Alfama"],
  Transport: ["Tram 28 day pass", "Metro to the airport", "Train to Sintra"],
  Lodging: ["Guesthouse night in Graça"],
  Activities: ["Fado evening", "Tile museum entry", "Belém tower ticket"],
};
const categories = Object.keys(items);

export function lisbonBudget(expenses = 20) {
  // Line N is row N, so rows must be written in order without gaps.
  const line = (row, cells) => JSON.stringify(cells) + "\n";
  let budget = line(1, { A: "Date", B: "Category", C: "Item", D: "Amount", E: "Daily cap", F: "Status" });
  for (let i = 0; i < expenses; i++) {
    const row = i + 2;
    const category = categories[i % categories.length];
    budget += line(row, {
      A: `2027-05-${String((i % 28) + 1).padStart(2, "0")}`,
      B: category,
      C: items[category][i % items[category].length],
      D: String(((i * 37) % 9000) / 100 + 2),
      E: `=XLOOKUP(B${row},Rates!A:A,Rates!B:B)`,
      F: `=IF(D${row}>E${row},"over","ok")`,
    });
  }
  const last = expenses + 1;
  budget += line(last + 1, { C: "Total", D: `=SUM(D2:D${last})` });
  budget += line(last + 2, { C: "Average", D: `=AVERAGE(D2:D${last})` });
  budget += line(last + 3, { C: "Food cap", D: '=VLOOKUP("Food",Rates!A2:B5,2,FALSE)' });
  const rates =
    line(1, { A: "Category", B: "Daily cap" }) +
    [45, 15, 120, 40].map((cap, i) => line(i + 2, { A: categories[i], B: String(cap) })).join("");
  const euro = '#,##0.00 "€"';
  const manifest = {
    artifactId: "5b0f2a52-3c1e-4d8a-9a51-6f1e2d3c4b5a",
    title: "Lisbon trip budget",
    version: 1,
    sheets: [
      {
        name: "Budget",
        file: "budget.jsonl",
        columns: { A: { width: 12, format: "yyyy-mm-dd" }, C: { width: 32 }, D: { format: euro }, E: { format: euro } },
      },
      { name: "Rates", file: "rates.jsonl", columns: { B: { format: euro } } },
    ],
  };
  return {
    "spreadsheet.json": JSON.stringify(manifest, null, 2) + "\n",
    "budget.jsonl": budget,
    "rates.jsonl": rates,
  };
}

export async function writeLisbonBudget(workspace, expenses) {
  const dir = join(workspace, "artifacts", "spreadsheets", "lisbon-budget");
  await mkdir(dir, { recursive: true });
  for (const [name, text] of Object.entries(lisbonBudget(expenses)))
    await writeFile(join(dir, name), text, { flag: "wx" });
  return dir;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [workspace, rows = "2000"] = process.argv.slice(2);
  if (!workspace) throw Error("Usage: node scripts/spreadsheet.mjs <workspace> [expense rows]");
  console.log(await writeLisbonBudget(workspace, Number(rows)));
}
