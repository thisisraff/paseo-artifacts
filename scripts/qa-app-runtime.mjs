// Runs two hard-coded Apps in interactive boards on a disposable Paseo, in a headless browser.
// node --import tsx scripts/qa-app-runtime.mjs
// It installs a copy of this checkout where a board's page is built from the App runtime and a
// component compiled on the server. Everything else is the plugin as it ships.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { allow, checks, openHosts, until } from "./hosts.mjs";
import { validateBoard } from "../server/board.ts";

const shots = ".qa/app-runtime";
await mkdir(shots, { recursive: true });

const apps = {
  chart: `import { useState } from "react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
type Day = { day: string; bookings: number; weekend?: boolean };
const days: Day[] = [
  { day: "Mon", bookings: 42 }, { day: "Tue", bookings: 38 }, { day: "Wed", bookings: 51 },
  { day: "Thu", bookings: 47 }, { day: "Fri", bookings: 73 },
  { day: "Sat", bookings: 96, weekend: true }, { day: "Sun", bookings: 88, weekend: true },
];
export default function App() {
  const [weekend, setWeekend] = useState(false);
  const shown = weekend ? days.filter((d) => d.weekend) : days;
  return (
    <main data-art-id="app" className="min-h-screen bg-slate-50 p-8 text-slate-900">
      <div className="mb-6 flex items-center justify-between">
        <h1 data-art-id="title" className="text-2xl font-semibold">Ferry bookings</h1>
        <button data-art-id="filter" onClick={() => setWeekend(!weekend)}
          className="rounded-lg bg-teal-700 px-4 py-2.5 text-white hover:bg-teal-800">
          {weekend ? "Show all days" : "Weekend only"}
        </button>
      </div>
      <ResponsiveContainer width="100%" height={360}>
        <BarChart data={shown}>
          <CartesianGrid vertical={false} stroke="#e2e8f0" />
          <XAxis dataKey="day" /><YAxis /><Tooltip />
          <Bar dataKey="bookings" fill="#0f766e" radius={[6, 6, 0, 0]} />
        </BarChart>
      </ResponsiveContainer>
    </main>
  );
}`,
  broken: `const trip: { stops?: string[] } = {};
export default function App() {
  return <p data-art-id="app">{trip.stops!.length} stops</p>;
}`,
};

// What later App support will do in the plugin itself, as small as it can be.
const proofRpc = `import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
export const appProof = defineRpc({
  name: "artifacts.app.proof", input: z.strictObject({ id: z.string() }),
  output: z.object({ hash: z.string(), code: z.string() }),
});`;
const proofServer = `import type { PluginServerContext } from "@getpaseo/plugin/server";
import { appProof } from "../shared/app-proof";
import { compileApp } from "./app";
import { runtimeHash } from "./app-runtime";
const apps: Record<string, string> = ${JSON.stringify(apps)};
export const registerProof = (server: PluginServerContext) =>
  server.handle(appProof, ({ id }) => ({ hash: runtimeHash, code: compileApp(apps[id]) }));`;
const proofClient = `
import { useQuery } from "@tanstack/react-query";
import { appPage, readAppRuntime } from "../shared/app-runtime";
import { appProof } from "../shared/app-proof";
function Running(props: Parameters<typeof RunningBoard>[0]) {
  const compile = useRpc(appProof);
  const read = useRpc(readAppRuntime);
  const id = props.page.id;
  const app = useQuery({ queryKey: ["app-proof", id], queryFn: () => compile({ id }) }).data;
  const runtime = useQuery({
    queryKey: ["app-runtime", app?.hash], enabled: !!app, staleTime: Infinity, gcTime: Infinity,
    queryFn: () => {
      const w = window as any;
      w.runtimeReads = (w.runtimeReads ?? 0) + 1;
      w.readRuntime = () => read({ hash: app!.hash });
      return w.readRuntime();
    },
  }).data;
  if (!app || !runtime) return null;
  return <RunningBoard {...props} page={{ ...props.page, html: appPage(runtime, app.code) }} />;
}`;

async function edit(file, from, to) {
  const source = await readFile(file, "utf8");
  assert.equal(source.split(from).length, 2, `${file} no longer has one "${from}"`);
  await writeFile(file, source.replace(from, () => to));
}
async function proofPlugin() {
  // Not beside the hosts: Paseo took five times as long to install the same copy from there.
  const dir = resolve(shots, "plugin");
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir);
  for (const name of ["client", "server", "shared", "index.client.tsx", "index.server.ts", "package.json", "paseo-plugin.json", "tsconfig.json"])
    await cp(name, join(dir, name), { recursive: true });
  await symlink(resolve("node_modules"), join(dir, "node_modules"));
  await writeFile(join(dir, "shared/app-proof.ts"), proofRpc);
  await writeFile(join(dir, "server/app-proof.ts"), proofServer);
  await edit(join(dir, "index.server.ts"), "  registerAppRuntime(server);", "  registerAppRuntime(server);\n  registerProof(server);");
  await edit(join(dir, "index.server.ts"), 'import { registerLibrary }', 'import { registerProof } from "./server/app-proof";\nimport { registerLibrary }');
  const frame = join(dir, "client/interactive.web.tsx");
  await edit(frame, "function Running({", "function RunningBoard({");
  await writeFile(frame, (await readFile(frame, "utf8")) + proofClient);
  return dir;
}

// Runs in every document, before its own scripts. Watches the App's chart settle.
function watch() {
  if (window === top) {
    window.appErrors = [];
    addEventListener("message", ({ data }) => data?.type === "app-error" && window.appErrors.push(data));
    return;
  }
  const seen = (window.seen = { load: 0, first: 0, last: 0, violations: [] });
  window.bar = () => document.querySelector(".recharts-bar-rectangle path")?.getBBox().height ?? 0;
  addEventListener("securitypolicyviolation", (e) => seen.violations.push(e.effectiveDirective));
  addEventListener("load", () => {
    seen.load = performance.now();
    setTimeout(() => (seen.early = window.bar()), 220);
  });
  new MutationObserver((changes) => {
    if (!changes.some(({ target }) => target.closest?.("svg"))) return;
    seen.last = performance.now();
    seen.first ||= seen.last;
  }).observe(document, { subtree: true, childList: true, attributes: true });
}

const { hosts: [host], page, url, close } = await openHosts([{ name: "A", label: "Laptop A" }]);
process.on("SIGINT", () => void close().then(() => process.exit(130)));
const { check, finish } = checks(page);
const frame = page.frameLocator('iframe[data-testid="interactive-preview"]');
const inside = (run, arg) => frame.locator(":root").evaluate(run, arg);
const median = (list) => [...list].sort((a, b) => a - b)[list.length >> 1];
const ms = (list) => `median ${Math.round(median(list))} ms of ${list.map(Math.round).join(", ")}`;
const settled = () => until("the chart to stop moving", () =>
  inside(() => window.seen.first && performance.now() - window.seen.last > 1000 && window.seen));
const open = async (title) => {
  await page.getByRole("button", { name: "Artifacts", exact: true }).first().click();
  await page.getByRole("button", { name: new RegExp(`Design ${title}`) }).first().click();
};

const requests = [];
const received = [];
const noise = [];
let hits = 0;
const listener = createServer((_, res) => { hits++; res.end(); });
await new Promise((done) => listener.listen(0, "127.0.0.1", done));

try {
  await page.addInitScript(watch);
  page.on("request", (r) => r.frame() !== page.mainFrame() && requests.push(`${r.method()} ${r.url().slice(0, 100)}`));
  page.on("websocket", (ws) => ws.on("framereceived", ({ payload }) => received.push(payload.length)));
  page.on("console", (m) => ["error", "warning"].includes(m.type()) && noise.push(m.text().slice(0, 200)));

  const studio = join(host.dir, "Studio");
  for (const [id, title] of [["chart", "Ferry app"], ["broken", "Broken app"]]) {
    const dir = join(studio, "artifacts/designs", id);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "app.html"), '<!doctype html><html><body><p data-art-id="app">Placeholder</p></body></html>');
    await writeFile(join(dir, "design.json"), JSON.stringify({
      title, boards: [{ id, title, file: "app.html", mode: "interactive", width: 1000, height: 640 }],
    }));
  }
  await host.cli("workspace", "create", "--isolation", "local", "--path", studio, "--title", "Studio");
  const file = await readFile("server/app-runtime/runtime.js", "utf8");
  await check("Paseo's compiler imports the runtime as bytes", async () => {
    const started = Date.now();
    await host.install(await proofPlugin());
    return `Paseo ${(await host.cli("--version")).trim()}, installed and running in ${Date.now() - started} ms`;
  });
  await page.goto(url);
  await allow(page, 1);
  await open("Ferry app");
  await frame.getByRole("button", { name: "Weekend only" }).waitFor();

  await check("a chart runs live in an interactive board", async () => {
    const seen = await settled();
    const { bars, final, color, size } = await inside(() => ({
      bars: document.querySelectorAll(".recharts-bar-rectangle").length,
      final: window.bar(),
      color: getComputedStyle(document.querySelector("button")).backgroundColor,
      size: document.documentElement.outerHTML.length,
    }));
    assert.equal(bars, 7);
    assert.notEqual(color, "rgba(0, 0, 0, 0)", "Tailwind styles the button");
    await page.screenshot({ path: `${shots}/chart.png` });
    const still = Math.round(seen.last - seen.load);
    return `${size} characters; loaded at ${Math.round(seen.load)} ms, chart still ${still} ms after load. ` +
      `First bar ${Math.round(seen.early)} px at the current capture (220 ms), ${Math.round(final)} px at rest. Button ${color}`;
  });
  await check("the filter button changes the chart", async () => {
    await frame.getByRole("button", { name: "Weekend only" }).click();
    await frame.getByRole("button", { name: "Show all days" }).waitFor();
    await settled();
    const days = await inside(() => [...document.querySelectorAll(".recharts-xAxis-tick-labels text")].map((t) => t.textContent));
    assert.deepEqual(days, ["Sat", "Sun"]);
    assert.equal(await inside(() => document.querySelectorAll(".recharts-bar-rectangle").length), 2);
    await page.screenshot({ path: `${shots}/chart-filtered.png` });
    return "7 bars became Sat and Sun";
  });
  await check("a finished chart makes a still, apart from Tailwind's escaped class names", async () => {
    const html = await inside(() => {
      const copy = document.documentElement.cloneNode(true);
      for (const node of copy.querySelectorAll("script,meta,link")) node.remove();
      return copy.outerHTML;
    });
    await writeFile(`${shots}/still.html`, html);
    // Boards refuse every backslash in CSS, and Tailwind writes .py-2\\.5 and .hover\\:bg-teal-800.
    assert.throws(() => validateBoard(html), /backslash escapes/);
    validateBoard(html.replaceAll("\\", "_"));
    return `${html.length} characters; the escapes are the only thing refused`;
  });
  await check("page start, five restarts", async () => {
    const loads = [], charts = [], rests = [];
    for (let i = 0; i < 5; i++) {
      await page.getByRole("button", { name: "Restart", exact: true }).click();
      await until("a fresh page", () => inside(() => window.seen.first && performance.now() < 3000).catch(() => false));
      const seen = await settled();
      loads.push(seen.load); charts.push(seen.first); rests.push(seen.last - seen.load);
    }
    return `load ${ms(loads)}; first chart ${ms(charts)}; still after load ${ms(rests)}`;
  });
  await check("a component that throws reports through the boundary", async () => {
    await open("Broken app");
    await frame.getByRole("alert").waitFor();
    const [error, ...more] = await until("the error on the host", () => page.evaluate(() => window.appErrors.length && window.appErrors));
    assert.equal(more.length, 0);
    assert.match(error.message, /length/);
    await page.screenshot({ path: `${shots}/broken.png` });
    return `on the host: ${error.message}; in the frame: ${await frame.getByRole("alert").innerText()}`;
  });
  await check("one RPC carries the runtime, once for both Apps", async () => {
    assert.equal(await page.evaluate(() => window.runtimeReads), 1);
    const before = received.length;
    const { text, times } = await page.evaluate(async () => {
      const times = [];
      let text;
      for (let i = 0; i < 5; i++) {
        const started = performance.now();
        text = await window.readRuntime();
        times.push(performance.now() - started);
      }
      return { text, times };
    });
    const hash = (value) => createHash("sha256").update(value).digest("hex");
    assert.equal(hash(text), hash(file));
    const sent = received.slice(before);
    return `${text.length} characters, hash matches the committed file; ${ms(times)}. ` +
      `Five reads: ${sent.length} messages, ${sent.reduce((a, b) => a + b, 0)} bytes, largest ${Math.max(...sent)}`;
  });
  await check("no request leaves the frame", async () => {
    const { entries, violations } = await inside(() => ({
      entries: performance.getEntriesByType("resource").map((e) => e.name), violations: window.seen.violations,
    }));
    assert.deepEqual([requests, entries, violations], [[], [], []]);
    const blocked = await inside((_, target) => fetch(target).then(() => "sent", () => "refused"), `http://127.0.0.1:${listener.address().port}/`);
    assert.deepEqual([blocked, hits], ["refused", 0]);
    return "0 in the request log, 0 resources and 0 refusals inside the frame; a deliberate fetch was refused and never arrived";
  });
  console.log("console:", JSON.stringify([...new Set(noise)], null, 1));
  finish();
} finally {
  listener.close();
  await close();
  await rm(resolve(shots, "plugin"), { recursive: true, force: true });
}
