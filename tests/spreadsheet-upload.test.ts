import { home } from "./home";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import ExcelJS from "exceljs";
import type { PluginRpcContract, RpcInput, RpcOutput } from "@getpaseo/plugin";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { importSheet } from "../shared/spreadsheet";
import { chunkSize } from "../shared/slide-export";
import { readSpreadsheet, viewSpreadsheet } from "../server/spreadsheet";
import { MutationObserver, QueryClient } from "@tanstack/react-query";
import { sheetUpload, uploadSheet } from "../client/sheet-upload.web";
import contribute from "../index.server";

type Send = (input: RpcInput<typeof importSheet>) => Promise<RpcOutput<typeof importSheet>>;
async function fixture() {
  const root = await mkdtemp(join(home, "upload-"));
  const workspace = { directory: root, projectId: "orchard", refresh: async () => true, current: () => ({}) };
  const paseo = { workspaces: { ref: () => workspace } };
  let send!: Send;
  const dispose = contribute({
    registerSettings: () => ({ read: async () => ({ status: "ready", values: { automatic: true } }) }),
    addHook: () => () => {},
    handle(contract: PluginRpcContract, handler: Function) {
      if (contract.name === importSheet.name)
        send = async (input) => importSheet.output.parse(await handler(contract.input.parse(input), { paseo }));
    },
  } as unknown as PluginServerContext);
  const sheets = () => readdir(join(root, "artifacts/spreadsheets")).catch(() => []);
  return { root, send, dispose, sheets };
}
const file = (bytes: Buffer, name: string) => Object.assign(new Blob([bytes]), { name });

test("a CSV uploaded from New artifact imports like the agent tool, titled by its file name", async (t) => {
  const f = await fixture();
  t.after(f.dispose);
  const steps: string[] = [];
  const result = await uploadSheet(file(Buffer.from("Item,Cost\nFerry,14.5\n"), "Harbour costs.csv"), "qa", f.send, (s) => steps.push(s));
  assert.equal(result.title, "Harbour costs");
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(steps, ["Uploading…", "Importing…"]);
  const { rows } = await readSpreadsheet(f.root, result.key);
  assert.deepEqual(rows[1].cells, { A: "Ferry", B: "14.5" });
});

test("an .xlsx larger than one RPC arrives in ordered chunks and keeps every sheet", async (t) => {
  const f = await fixture();
  t.after(f.dispose);
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet("Budget");
  sheet.addRow(["Ferry", 14.5]);
  sheet.getColumn(1).width = 33;
  // Random image bytes don't compress, so the package spans more than one chunk.
  const image = book.addImage({ buffer: randomBytes(1_500_000) as never, extension: "png" });
  sheet.addImage(image, "D2:F8");
  book.addWorksheet("Notes").getCell("A1").value = "kept";
  const bytes = Buffer.from(await book.xlsx.writeBuffer());
  assert.ok(bytes.length > chunkSize);
  const parts: number[] = [];
  const send: Send = (input) => {
    if (input.action === "part") parts.push(input.data.length);
    return f.send(input);
  };
  const result = await uploadSheet(file(bytes, "Budget.xlsx"), "qa", send, () => {});
  assert.ok(parts.length > 1 && parts.every((n) => n <= chunkSize));
  assert.equal(result.title, "Budget");
  assert.deepEqual(result.warnings, ["Images omitted from the copy."]);
  const view = await viewSpreadsheet(f.root, "orchard", result.key, undefined, 1, 5);
  assert.equal(view.widths.A, 33, "L17: widths survive an upload");
  assert.deepEqual((await readSpreadsheet(f.root, result.key, "Notes")).rows[0].cells, { A: "kept" });
});

test("a file over the upload limit or of another type is refused before any bytes are sent", async (t) => {
  const f = await fixture();
  t.after(f.dispose);
  for (const [name, size, message] of [
    ["Big.csv", 2_000_001, /Big\.csv is over the 2 MB limit/],
    ["Big.xlsx", 32_000_001, /^This workbook is over 32 MB\. Put it in the workspace and ask an agent to import it\.$/],
    ["Notes.txt", 10, /^Choose a \.csv or \.xlsx file\.$/],
    ["Empty.csv", 0, /^This file is empty\. Choose another file\.$/],
  ] as const) {
    const result = await f.send({ action: "start", workspaceId: "qa", name, size });
    assert.equal(result.status, "failed");
    assert.match(result.status === "failed" ? result.message : "", message);
  }
  const sent: string[] = [];
  const huge = { name: "Big.xlsx", size: 32_000_001, slice: () => assert.fail("read the file") };
  await assert.rejects(
    uploadSheet(huge as never, "qa", (input) => (sent.push(input.action), f.send(input)), () => {}),
    /over 32 MB/,
  );
  assert.deepEqual(sent, ["start"]);
  assert.deepEqual(await f.sheets(), []);
});

test("a non-UTF-8 CSV fails with the import's message and leaves nothing; the fixed file then imports", async (t) => {
  const f = await fixture();
  t.after(f.dispose);
  const latin1 = Buffer.from("Caf\xe9,3\n", "latin1");
  await assert.rejects(uploadSheet(file(latin1, "Menu.csv"), "qa", f.send, () => {}), /: Save the CSV as UTF-8 and retry\.$/);
  assert.deepEqual(await f.sheets(), []);
  const { key } = await uploadSheet(file(Buffer.from("Café,3\n"), "Menu.csv"), "qa", f.send, () => {});
  assert.deepEqual(await f.sheets(), [key]);
  const log = await readFile(join(f.root, "artifacts/spreadsheets", key, "spreadsheet.json"), "utf8");
  assert.equal(JSON.parse(log).title, "Menu");
});

test("parts must match the declared size and order, and an unknown ticket asks for a retry", async (t) => {
  const f = await fixture();
  t.after(f.dispose);
  const start = await f.send({ action: "start", workspaceId: "qa", name: "A.csv", size: 6 });
  assert.equal(start.status, "ready");
  const ticket = start.status === "ready" ? start.ticket : "";
  const data = Buffer.from("a,b\n1,2\n").toString("base64");
  assert.deepEqual(await f.send({ action: "part", ticket, offset: 0, data, last: true }), {
    status: "failed",
    message: "The file changed while uploading. Choose it again and retry.",
  });
  assert.deepEqual(await f.send({ action: "part", ticket, offset: 0, data, last: true }), {
    status: "failed",
    message: "Upload expired. Retry the import.",
  });
  const tickets = [];
  for (let i = 0; i < 4; i++) tickets.push(await f.send({ action: "start", workspaceId: "qa", name: "A.csv", size: 4 }));
  assert.ok(tickets.every((r) => r.status === "ready"));
  assert.deepEqual(await f.send({ action: "start", workspaceId: "qa", name: "A.csv", size: 4 }), {
    status: "failed",
    message: "Other imports are in progress. Retry in a few minutes.",
  });
  assert.deepEqual(await f.sheets(), []);
});

test("an import stays with its workspace when the form switches to another, during or after it", async (t) => {
  const f = await fixture();
  t.after(f.dispose);
  const opened: unknown[] = [];
  const form = (workspaceId: string, send: Send = f.send) =>
    sheetUpload(workspaceId, send, () => {}, (...call) => opened.push(call));
  const upload = new MutationObserver(new QueryClient(), form("studio"));
  const unsubscribe = upload.subscribe(() => {});
  t.after(unsubscribe);

  // With warnings the form stays open, and its Open link uses the result.
  const book = new ExcelJS.Workbook();
  book.addWorksheet("Plan").addRow(["Ferry", 14.5]);
  book.addWorksheet("Old", { state: "hidden" }).addRow(["x"]);
  const warned = await upload.mutate(file(Buffer.from(await book.xlsx.writeBuffer()), "Plan.xlsx"));
  assert.ok(warned.warnings.length);
  upload.setOptions(form("sandbox"));
  assert.equal(upload.getCurrentResult().data?.workspaceId, "studio");
  assert.deepEqual(opened.splice(0), [["studio", warned.key, false]]);

  // The form re-renders with another workspace while the file is still on its way.
  const sent: string[] = [];
  upload.setOptions(
    form("studio", async (input) => {
      if (input.action === "start") sent.push(input.workspaceId);
      if (input.action === "part") upload.setOptions(form("sandbox"));
      return f.send(input);
    }),
  );
  const plain = await upload.mutate(file(Buffer.from("Item,Cost\nFerry,14.5\n"), "Costs.csv"));
  assert.deepEqual(sent, ["studio"]);
  assert.deepEqual(opened, [["studio", plain.key, true]]);
});
