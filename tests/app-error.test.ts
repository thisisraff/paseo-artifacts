import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { checkApp } from "../server/app";
import { appReports } from "../shared/app-error";
// @ts-expect-error Plain JS bundled into the App runtime.
import { describeError } from "../scripts/app-error.mjs";

const root = join(import.meta.dirname, "..");
const codes = JSON.parse(await readFile(join(root, "scripts/react-errors.json"), "utf8"));

test("a React error code becomes React's own words", () => {
  const { message } = describeError(
    new Error("Minified React error #31; visit https://react.dev/errors/31?args[]=object%20with%20keys%20%7Bday%7D for the full message or use the non-minified dev environment for full errors and additional helpful warnings."),
  );
  assert.equal(
    message,
    "Objects are not valid as a React child (found: object with keys {day}). If you meant to render a collection of children, use an array instead.",
  );
  assert.match(describeError(new Error("Minified React error #9999; visit https://react.dev/errors/9999")).message, /#9999/);
});

test("the table covers every code React can report in an App", async () => {
  for (const file of ["react-dom/cjs/react-dom-client.production.js", "react-dom/cjs/react-dom.production.js", "react/cjs/react.production.js"]) {
    const source = await readFile(join(root, "node_modules", file), "utf8");
    for (const [, code] of source.matchAll(/formatProdErrorMessage\(\s*(\d+)/g))
      assert.ok(codes[code], `scripts/react-errors.json misses ${code}. Copy it from React's scripts/error-codes/codes.json`);
  }
});

test("an error names its line and component, and keeps only the App's own frames", () => {
  const error = new TypeError("rows.sum is not a function");
  error.stack = "TypeError: rows.sum is not a function\n    at Total (App.tsx:4:22)\n    at RE (about:srcdoc:372:34179)";
  assert.deepEqual(describeError(error, "\n    at li (<anonymous>)\n    at Total (App.tsx:4:22)\n    at div (<anonymous>)"), {
    message: "rows.sum is not a function",
    line: 4,
    component: "Total",
    details: "TypeError: rows.sum is not a function\n    at Total (App.tsx:4:22)",
  });
});

test("a stylesheet that didn't load says what to use instead", () => {
  const attributes: Record<string, string> = { rel: "stylesheet", href: "https://example.com/a.css" };
  assert.equal(
    describeError({ type: "error", target: { getAttribute: (name: string) => attributes[name] } }).message,
    "External stylesheets aren’t available in an App. Use Tailwind classes instead of https://example.com/a.css",
  );
});

test("a value that fights being read still reports", () => {
  const hostile = {
    get message() { throw 1; },
    get stack() { throw 2; },
    get name() { throw 3; },
    toString() { throw 4; },
  };
  assert.equal(describeError(hostile).message, "The App threw something that can’t be read.");
  for (const [thrown, name] of [[null, "null"], [undefined, "undefined"], ["Uncaught null", "null"]])
    assert.equal(describeError(thrown).message, `The App failed without saying why. It threw ${name}.`);
  assert.equal(describeError("plain text").message, "plain text");
  assert.equal(describeError(new Error("x".repeat(9000))).message.length, 2000);
});

test("the studio takes one report of each kind from a run, whatever the App posts", () => {
  const report = (kind: string, message = "Broken") => ({ type: "app-error", kind, message, drawn: true });
  const { receive } = appReports();
  for (const forged of [null, 1, "app-error", [], {}, { type: "app-error" }, report("other"),
    { ...report("crash"), message: 1 }, { ...report("crash"), message: "x".repeat(2001) },
    { ...report("crash"), line: "4" }, { ...report("crash"), extra: true }])
    assert.equal(receive(forged), undefined);
  assert.equal(receive(report("error", "First"))?.message, "First");
  let taken = 0;
  for (let i = 0; i < 20_000; i++) if (receive(report("error"))) taken++;
  assert.equal(taken, 0);
  assert.equal(receive(report("crash", "Worse"))?.message, "Worse");
  assert.equal(receive(report("crash")), undefined);
  assert.equal(receive(report("error")), undefined);
});

test("Paseo's own script errors count only until the runtime is there to report", () => {
  const early = appReports();
  assert.equal(early.script("ResizeObserver loop completed with undelivered notifications."), undefined);
  assert.deepEqual(early.script("Unexpected token"), { type: "app-error", kind: "crash", message: "Unexpected token", drawn: false });
  const running = appReports();
  running.receive({ type: "app-ready" });
  assert.equal(running.script("Uncaught Error: click"), undefined);
});

test("a name that recharts or react doesn't export is refused with the ones they do", async () => {
  const appProblem = async (source: string) => (await checkApp(source)).problem;
  const app = (use: string, imports: string) => `${imports}\nexport default function App() {\n  return ${use};\n}`;
  const problem = await appProblem(app("<PieGraph />", 'import { PieGraph } from "recharts";'));
  assert.match(problem!, /^Line 3 uses PieGraph, which recharts doesn't export\. It exports: .*\bPieChart\b.*\bTooltip\b/);
  assert.match(
    (await appProblem(app("<p>{useSignal(1)}</p>", 'import { useSignal } from "react";')))!,
    /^Line 3 uses useSignal, which react doesn't export\. It exports: .*\buseState\b/,
  );
  for (const [use, imports] of [
    ["<PieChart><Pie data={[]} dataKey=\"n\" /></PieChart>", 'import { Pie, PieChart } from "recharts";'],
    ["<Chart />", 'import { BarChart as Chart, type BarProps } from "recharts";'],
    ["<R.BarChart />", 'import * as R from "recharts";'],
    ["<React.Fragment />", 'import React, { useState } from "react";'],
  ])
    assert.equal(await appProblem(app(use, imports)), undefined, imports);
});
