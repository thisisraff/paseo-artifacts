// Runs Apps in the studio of a disposable Paseo, in a headless browser.
// node --import tsx --import ./tests/bytes.mjs scripts/qa-app.mjs [studio|errors|tabs|freezes|pins|data]
import assert from "node:assert/strict";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { allow, checks, openHosts, until } from "./hosts.mjs";
import { publish, updatePins, initialize } from "../server/store.ts";

const shots = ".qa/app";
await mkdir(shots, { recursive: true });

const chart = `import { useState } from "react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
type Day = { day: string; bookings: number; weekend?: boolean };
const days: Day[] = [
  { day: "Mon", bookings: 42 }, { day: "Tue", bookings: 38 }, { day: "Wed", bookings: 51 },
  { day: "Thu", bookings: 47 }, { day: "Fri", bookings: 73 },
  { day: "Sat", bookings: 96, weekend: true }, { day: "Sun", bookings: 88, weekend: true },
];
export default function App() {
  const [weekend, setWeekend] = useState(false);
  return (
    <main data-art-id="app" className="min-h-screen bg-slate-50 p-8 text-slate-900">
      <h1 data-art-id="title" className="text-2xl font-semibold">Ferry bookings</h1>
      <button data-art-id="filter" onClick={() => setWeekend(!weekend)}
        className="my-4 rounded-lg bg-teal-700 px-4 py-2.5 text-white hover:bg-teal-800">
        {weekend ? "Show all days" : "Weekend only"}
      </button>
      <ResponsiveContainer width="100%" height={360}>
        <BarChart data={weekend ? days.filter((d) => d.weekend) : days}>
          <CartesianGrid vertical={false} stroke="#e2e8f0" />
          <XAxis dataKey="day" /><YAxis /><Tooltip />
          <Bar dataKey="bookings" fill="#0f766e" radius={[6, 6, 0, 0]} />
        </BarChart>
      </ResponsiveContainer>
    </main>
  );
}
`;
// No Tailwind classes, so its still can be saved.
const budget = (title) => `import { useState } from "react";
const rows = [{ name: "Stay", cost: 620 }, { name: "Food", cost: 410 }];
export default function Budget() {
  const [n, setN] = useState(0);
  const [bad, setBad] = useState(false);
  return (
    <main data-art-id="app" style={{ padding: 24, fontFamily: "sans-serif" }}>
      <h1 data-art-id="title">${title}</h1>
      <button data-art-id="count" onClick={() => setN(n + 1)}>Count {n}</button>
      <button data-art-id="click" onClick={() => { throw new Error("The click handler broke"); }}>Fail a click</button>
      <button data-art-id="promise" onClick={() => void Promise.reject(new Error("The save was refused"))}>Reject</button>
      <button data-art-id="crash" onClick={() => setBad(true)}>Crash</button>
      <ul data-art-id="rows">{bad ? rows[0] as never : rows.map((r) => <li key={r.name}>{r.name} {r.cost}</li>)}</ul>
    </main>
  );
}
`;
const broken = `const trip: { stops?: string[] } = {};
export default function App() {
  return <p data-art-id="app">{trip.stops!.length} stops</p>;
}
`;
const hostile = `import { useEffect } from "react";
export default function App() {
  useEffect(() => {
    for (let i = 0; i < 20000; i++)
      parent.postMessage({ type: "app-error", kind: "error", message: "Forged " + i, drawn: true }, "*");
    parent.postMessage({ type: "app-error", kind: "crash", message: { nested: true } }, "*");
  }, []);
  return <p data-art-id="app">Still here</p>;
}
`;

const freezer = (button, effect = "") => `import { useEffect } from "react";
export default function App() {
  useEffect(() => { ${effect} }, []);
  return <main data-art-id="app"><h1 data-art-id="title">Still fine</h1><button data-art-id="go" ${button}>Go</button></main>;
}
`;
// Counts pings in its title, so a click can be timed against them.
const worker = `import { useEffect, useState } from "react";
const work = (ms: number) => { const end = performance.now() + ms; while (performance.now() < end); };
export default function App() {
  const [runs, setRuns] = useState(0);
  useEffect(() => {
    let pings = 0;
    const count = (event: MessageEvent) => { if (event.data?.type === "app-ping") document.title = String(++pings); };
    addEventListener("message", count);
    return () => removeEventListener("message", count);
  }, []);
  return (
    <main data-art-id="app">
      <h1 data-art-id="title">Worked {runs} times</h1>
      <button data-art-id="long" onClick={() => { work(3000); setRuns(runs + 1); }}>Work 3 s</button>
      <button data-art-id="stuck" onClick={() => { work(6000); setRuns(runs + 1); }}>Freeze 6 s</button>
    </main>
  );
}
`;
// Two tabs, a counter to lose, repeated cards and one block far down.
const pinned = (chartId = "sales-chart") => `import { useState } from "react";
import { Bar, BarChart, XAxis } from "recharts";
const rows = [{ month: "Oct", sales: 40 }, { month: "Nov", sales: 52 }, { month: "Dec", sales: 61 }];
const kpis = [{ id: "sales", label: "Sales", value: "$153k" }, { id: "orders", label: "Orders", value: "1,204" }];
export default function App() {
  const [n, setN] = useState(0);
  const [tab, setTab] = useState("Overview");
  const [note, setNote] = useState(false);
  return (
    <main className="min-h-screen space-y-4 bg-slate-50 p-5 text-slate-900" onPointerDown={() => setN((x) => x + 1)}>
      <div data-art-id="tabs" className="flex gap-2">
        {["Overview", "Stock"].map((t) => <button key={t} className="h-10 rounded border px-3" onClick={() => setTab(t)}>{t}</button>)}
        <button className="h-10 rounded border px-3" onClick={() => setNote(!note)}>Note</button>
        <input aria-label="Search" className="h-10 w-24 rounded border px-2" />
      </div>
      <p>Presses: {n}</p>
      {note && <p className="py-6">Figures are examples.</p>}
      {tab === "Overview" ? <>
        <div className="grid grid-cols-2 gap-3">
          {kpis.map((k) => <article key={k.id} data-art-id={"kpi-" + k.id} className="rounded-lg border bg-white p-4"><p>{k.label}</p><b className="text-2xl">{k.value}</b></article>)}
        </div>
        <section data-art-id="${chartId}" className="rounded-lg border bg-white p-4">
          <h2>Sales by month</h2>
          <BarChart width={340} height={200} data={rows}><XAxis dataKey="month" /><Bar dataKey="sales" fill="#0f766e" isAnimationActive={false} /></BarChart>
        </section>
        <div style={{ height: 900 }} />
        <footer data-art-id="source" className="rounded border bg-white p-4">Source: sample data</footer>
      </> : <section data-art-id="stock">12 items left</section>}
    </main>
  );
}
`;
const packing = `import { useState } from "react";
import { useBoardData } from "artifacts";
type Item = { text: string; done: boolean };
export default function App() {
  const [items, setItems, status] = useBoardData<Item[]>("items", []);
  const [text, setText] = useState("");
  return (
    <main data-art-id="app" className="min-h-screen bg-stone-50 p-6 text-stone-900">
      <h1 data-art-id="title" className="text-2xl font-semibold">Packing list</h1>
      {status.message && <p role="alert" className="my-3 rounded bg-amber-100 p-3">{status.message}</p>}
      <form className="my-4 flex gap-2" onSubmit={(e) => { e.preventDefault(); setItems((all) => [...all, { text, done: false }]); setText(""); }}>
        <input data-art-id="new" aria-label="New item" className="h-10 flex-1 rounded border px-3" value={text} onChange={(e) => setText(e.target.value)} />
        <button data-art-id="add" className="h-10 rounded bg-teal-700 px-4 text-white">Add</button>
      </form>
      {items.map((item, i) => (
        <label key={i} data-art-id={"item-" + i} className="flex items-center gap-3 border-b py-2.5">
          <input type="checkbox" checked={item.done} onChange={() => setItems((all) => all.map((x, j) => (j === i ? { ...x, done: !x.done } : x)))} />
          {item.text}
        </label>
      ))}
      <p data-art-id="count" className="mt-4">{items.filter((x) => x.done).length} of {items.length} packed</p>
    </main>
  );
}
`;
const scores = `import { useBoardData } from "artifacts";
export default function App() {
  const [scores, setScores] = useBoardData<number[]>("scores", []);
  return (
    <main data-art-id="app" style={{ padding: 24 }}>
      <h1 data-art-id="title">{scores.map(String).length} scores</h1>
      <button data-art-id="add" onClick={() => setScores((all) => [...all, 7])}>Add score</button>
    </main>
  );
}
`;
const loop = `export default function App() { let i = 0; while (true) { i++; } return <p>{i}</p>; }
`;

// Answers every message. It has no Artifacts tools, so attaching to it fails.
const echo = join(resolve(shots), `echo-agent-${process.argv[2] ?? "all"}.mjs`);
await writeFile(echo, `import { createInterface } from "node:readline";
for await (const line of createInterface({ input: process.stdin })) {
  const { method, id, params } = JSON.parse(line);
  if (id == null) continue;
  let result = {};
  if (method === "initialize") result = { protocolVersion: 1, agentCapabilities: { loadSession: true } };
  if (method === "session/new" || method === "session/load")
    result = { sessionId: params.sessionId ?? "echo", models: { currentModelId: "echo", availableModels: [{ modelId: "echo", name: "Echo" }] } };
  if (method === "session/prompt") result = { stopReason: "end_turn" };
  console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
}`);

const { hosts: [host], page, url, close } = await openHosts([{ name: "A", label: "Laptop A", agents: { echo: {
  extends: "acp", label: "Echo", command: [process.execPath, echo], models: [{ id: "echo", label: "Echo" }],
} } }]);
process.on("SIGINT", () => void close().then(() => process.exit(130)));
const { check: every, finish } = checks(page);
// Each part has its own Paseo, so they can run at once.
const part = process.argv[2];
let group = "";
const check = (name, run) => (!part || !group || part === group) && every(name, run);
const button = (name) => page.getByRole("button", { name, exact: true });
const act = async (name) => {
  await button("Artifact actions").click();
  await page.getByRole("menuitem", { name, exact: true }).click();
};
// An App runs one frame deeper, in the shell that stops it from leaving.
const frame = page.frameLocator('iframe[data-testid="interactive-preview"]').frameLocator("iframe");
// A locator inside two frames throws when the App restarts under it, so look again instead.
const see = (text, timeout = 10000) => until(text, () => frame.getByText(text).isVisible().catch(() => false), timeout);
const alert = page.locator(".artifacts-app").getByRole("alert");
const shot = async (name) => {
  for (const colorScheme of ["dark", "light"]) {
    await page.emulateMedia({ colorScheme });
    await page.waitForTimeout(150);
    await page.screenshot({ path: `${shots}/${name}-${colorScheme}.png` });
  }
};
const library = () => button("Artifacts").first().click();
const open = async (title) => {
  await library();
  await page.getByRole("button", { name: new RegExp(`^App ${title}`) }).first().click();
  await page.locator(".artifacts-app").waitFor();
};

// Saves the way an agent's render does, into this host's own history.
process.env.PASEO_HOME = host.home;
let studio = join(host.dir, "Studio");
let project;
const saved = {};
async function save(title, source) {
  const first = !saved[title];
  const app = (saved[title] ??= { key: await initialize(studio, title, project) });
  const screen = { id: "app", title, width: 1000, height: 640, mode: "component" };
  const { sourceRevision } = await publish(studio, app.key, source, title, screen, app.base, project, undefined, first ? undefined : "turn-" + app.base);
  app.base = sourceRevision;
  app.file = join(studio, "artifacts/designs", app.key, "app.tsx");
}

const requests = [];
let hits = 0;
const listener = createServer((_, res) => { hits++; res.end(); });
await new Promise((done) => listener.listen(0, "127.0.0.1", done));
let runtimes = 0;
let stillsSent = 0;
let dataSent = 0;
let loads = 0;

try {
  await page.addInitScript(() => {
    if (window === top) return;
    window.refused = [];
    addEventListener("securitypolicyviolation", (e) => window.refused.push(e.effectiveDirective));
  });
  page.on("request", (r) => r.frame() !== page.mainFrame() && requests.push(r.url().slice(0, 100)));
  page.on("websocket", (ws) => {
    // The runtime is the only reply over 512 KB. It arrives in chunks, and the first one names the reply.
    ws.on("framereceived", ({ payload }) => { if (payload.length === 512 * 1024 && payload.toString("latin1", 0, 200).includes("plugin.rpc.invoke.response")) runtimes++; });
    ws.on("framesent", ({ payload }) => { if (payload.includes("artifacts.poster.save")) stillsSent++; if (payload.includes("artifacts.board.data")) dataSent++; });
  });
  await mkdir(studio);
  studio = await realpath(studio);
  await host.cli("workspace", "create", "--isolation", "local", "--path", studio, "--title", "Studio");
  const [workspace] = JSON.parse(await host.cli("workspace", "ls", "--json"));
  [{ projectId: project }] = JSON.parse(await host.cli("project", "ls", "--json"));
  const second = join(await realpath(host.dir), "Second");
  await mkdir(second);
  await host.cli("workspace", "create", "--isolation", "local", "--path", second, "--title", "Second");
  await publish(second, await initialize(second, "Flat page", second), "<!doctype html><html><body><h1 data-art-id=\"title\">Flat and fine</h1></body></html>", "Flat page", { id: "flat", title: "Flat page", width: 800, height: 500 }, undefined, second);
  await save("Ferry app", chart);
  await save("Budget app", budget("Trip budget"));
  await save("Broken app", broken);
  await save("Hostile app", hostile);
  await save("Loop app", budget("Before the loop"));
  await save("Working app", worker);
  await save("Pinned app", pinned());
  // An App that reacts to touch and holds on to Tab, beside an HTML screen.
  await save("Mixed app", pinned().replace("onPointerDown=", 'onTouchStart={() => setN((x) => x + 1)} onKeyDown={(e) => { if (e.key === "Tab") e.preventDefault(); }} onPointerDown='));
  await publish(studio, saved["Mixed app"].key, '<!doctype html><html><body><h1 data-art-id="title">Opening hours</h1></body></html>', "Mixed app", { id: "hours", title: "Hours", width: 800, height: 500 }, undefined, project);
  for (const [board, element, text] of [["app", "source", "Name the source"], ["hours", "title", "Add Sunday"]])
    await updatePins(studio, saved["Mixed app"].key, project, { kind: "pin", board, element, u: 0, v: 0, text });
  // Forged as the studio, inside the frame and by way of the shell, and as the shell to the studio.
  await save("Forging app", freezer("", `setInterval(() => {
    const off = { type: "app-inspect", commenting: false };
    dispatchEvent(new MessageEvent("message", { data: off, source: parent }));
    postMessage(off, "*");
    parent.postMessage(off, "*");
    parent.parent.postMessage({ type: "app-exit" }, "*");
    parent.parent.postMessage({ type: "app-pick", element: "title", u: 0, v: 0, seen: "Forged" }, "*");
  }, 50);`));
  await save("Packing app", packing);
  await save("Score app", scores);
  await save("Click loop app", freezer("onClick={() => { while (true); }}"));
  await save("Styled app", `export default function App() {
  return <main data-art-id="app"><link rel="stylesheet" precedence="default" href="http://127.0.0.1:${listener.address().port}/font.css" /><h1 data-art-id="title">Drawn anyway</h1></main>;
}
`);
  await save("Leaving app", freezer(`onClick={() => { location.href = "http://127.0.0.1:${listener.address().port}/left"; }}`));
  await save("Later loop app", freezer("", "setTimeout(() => { while (true); }, 6000);"));
  // Written by hand, since saving some of these is refused.
  const exported = { Text: '"hello"', Number: "42", Element: "<p>Hi</p>" };
  const blank = {
    Null: "export default function App() { return null; }",
    Unreturned: "export default function App() { <p>Hi</p>; }",
    Waiting: 'import { use } from "react";\nconst never = new Promise(() => {});\nexport default function App() { use(never); return <p>Hi</p>; }',
    Late: 'import { useEffect, useState } from "react";\nexport default function App() { const [on, set] = useState(false); useEffect(() => void setTimeout(() => set(true), 3000), []); return on ? <p>Here now</p> : null; }',
  };
  const byHand = {
    ...Object.fromEntries(Object.entries(exported).map(([name, value]) => [name, `export default ${value};`])),
    ...blank,
    Speechless: "export default function App() { throw null; }",
  };
  if (!part || part === "errors")
    for (const [name, source] of Object.entries(byHand)) {
      await save(name + " app", broken);
      await writeFile(saved[name + " app"].file, source + "\n");
    }

  await check("Paseo installs the plugin with its App runtime", async () => {
    const started = Date.now();
    await host.install(resolve("."));
    return `Paseo ${(await host.cli("--version")).trim()}, ${Date.now() - started} ms`;
  });
  await page.goto(url);
  loads++;
  await allow(page, 1);

  group = "studio";
  await check("an App opens running and fills the tab", async () => {
    await open("Ferry app");
    await frame.getByRole("button", { name: "Weekend only" }).click();
    await frame.getByRole("button", { name: "Show all days" }).waitFor();
    await until("the filtered chart", async () => (await frame.locator(".recharts-xAxis-tick-labels text").allTextContents()).join() === "Sat,Sun");
    assert.equal(await page.getByRole("button", { name: /^Zoom, / }).count(), 0);
    const [app, tab] = await Promise.all([page.getByTestId("interactive-preview").boundingBox(), page.locator(".artifacts-app").boundingBox()]);
    assert.ok(Math.abs(app.width - tab.width) < 2 && app.height > tab.height - 90, JSON.stringify([app, tab]));
    await page.waitForTimeout(1200);
    await shot("running");
    return `${Math.round(app.width)}×${Math.round(app.height)} in a tab of ${Math.round(tab.width)}×${Math.round(tab.height)}, and its filter works`;
  });
  await check("Code is read-only, and the App keeps running behind it", async () => {
    await act("Show code");
    assert.ok((await page.getByLabel("App code, read only").innerText()).includes("function App()"));
    const font = await page.getByLabel("App code, read only").locator("span").first().evaluate((el) => getComputedStyle(el).fontFamily);
    assert.match(font, /monospace/);
    await page.evaluate(() => { navigator.clipboard.writeText = async (text) => { window.copied = text; }; });
    await act("Copy code");
    await page.getByText("Copied", { exact: true }).waitFor();
    const copied = await page.evaluate(() => window.copied);
    if (copied) assert.equal(copied, chart);
    await shot("code");
    await button("Back to App").click();
    await frame.getByRole("button", { name: "Show all days" }).waitFor();
    return "the filter was still on after coming back";
  });
  await check("no request leaves the App", async () => {
    const root = frame.locator(":root");
    const entries = await root.evaluate(() => performance.getEntriesByType("resource").length + window.refused.length);
    const sent = await root.evaluate((_, target) => fetch(target).then(() => "sent", () => "refused"), `http://127.0.0.1:${listener.address().port}/`);
    assert.deepEqual([requests, entries, sent, hits], [[], 0, "refused", 0]);
    return "0 requests; a deliberate fetch was refused and never arrived";
  });
  await check("a new version runs by itself and says Updated", async () => {
    await open("Budget app");
    await see("Trip budget");
    await save("Budget app", budget("Lisbon budget"));
    await see("Lisbon budget");
    await page.getByText("Updated", { exact: true }).waitFor();
    return "within the studio's normal refresh";
  });
  await check("Undo and Redo switch versions", async () => {
    await button("Undo revision").click();
    await see("Trip budget");
    await button("Redo revision").click();
    await see("Lisbon budget");
    return "Trip budget, then Lisbon budget again";
  });
  await check("a click handler or promise that fails leaves the App running", async () => {
    await frame.getByRole("button", { name: "Fail a click" }).click();
    await alert.getByText("The click handler broke").waitFor();
    await frame.getByRole("button", { name: /Count/ }).click();
    await see("Count 1");
    const click = (await alert.innerText()).replace(/\s+/g, " ");
    await act("Restart");
    await alert.waitFor({ state: "detached" });
    await frame.getByRole("button", { name: "Reject" }).click();
    await alert.getByText("The save was refused").waitFor();
    return click;
  });
  await check("a crash dims the App and explains itself", async () => {
    await act("Restart");
    // The still is taken shortly after the App starts.
    await page.waitForTimeout(1500);
    await frame.getByRole("button", { name: "Crash" }).click();
    await alert.getByText("The App stopped with an error").waitFor();
    assert.match(await alert.innerText(), /Objects are not valid as a React child \(found: object with keys \{name, cost\}\)/);
    assert.ok(await frame.getByText("Lisbon budget").isVisible(), "the App stays on screen");
    assert.equal(await frame.locator("[inert]").count(), 1);
    await button("Details").click();
    await page.getByLabel("Error details").waitFor();
    await shot("crash");
    assert.equal(await button("Restart").count(), 1, "Restart is beside the error");
    return (await alert.innerText()).replace(/\s+/g, " ");
  });
  await check("its Library card and Quick look keep the last good still, marked", async () => {
    await library();
    const card = page.getByRole("button", { name: /^App Budget app/ });
    await card.getByText("Needs a fix").waitFor();
    assert.ok(await card.getByTestId("artifact-snapshot").count());
    // The studio's own App waits in its hidden tab.
    assert.equal(await page.locator('iframe[data-testid="interactive-preview"]:visible').count(), 0, "nothing runs in the Library");
    await shot("library");
    await page.getByRole("button", { name: /^Quick look Budget app/ }).click();
    await page.getByText("Needs a fix").last().waitFor();
    await shot("quick-look");
    await button("Close quick look").click();
    return "still with Needs a fix, no frame";
  });
  await check("running again without a crash clears the mark", async () => {
    await open("Budget app");
    await act("Restart");
    await alert.waitFor({ state: "detached" });
    await see("Lisbon budget");
    await page.waitForTimeout(1500);
    await library();
    const card = page.getByRole("button", { name: /^App Budget app/ });
    await card.getByTestId("artifact-snapshot").waitFor();
    assert.equal(await card.getByText("Needs a fix").count(), 0);
    return "still without the mark";
  });
  await check("a Tailwind chart gets a still of its finished bars", async () => {
    await open("Ferry app");
    await frame.locator(".recharts-bar-rectangle").first().waitFor();
    // Longer than the wait for a still, and nothing is pressed meanwhile.
    await page.waitForTimeout(3000);
    const bars = await frame.locator(".recharts-bar-rectangle path").evaluateAll((all) => all.map((bar) => bar.getAttribute("d")));
    assert.equal(bars.length, 7);
    await library();
    const src = await page.getByRole("button", { name: /^App Ferry app/ }).getByTestId("artifact-snapshot").getAttribute("src");
    // The image writes line breaks inside a path as entities.
    const flat = (text) => text.replace(/&#(10|xA);|\s/gi, "");
    const still = flat(decodeURIComponent(src));
    assert.deepEqual(bars.filter((path) => !still.includes(flat(path))), [], "bars the still shows at another height");
    assert.match(still, /\.py-2\\\.5/);
    await shot("library-chart");
    return "all 7 bars at full height, with Tailwind's escaped class names";
  });
  await check("source that doesn't compile keeps the last working version running", async () => {
    await open("Budget app");
    await see("Lisbon budget");
    await frame.getByRole("button", { name: /Count/ }).click();
    const good = await readFile(saved["Budget app"].file, "utf8");
    await writeFile(saved["Budget app"].file, good.replace("</h1>", ""));
    await alert.getByText("The new version doesn’t compile").waitFor();
    await page.getByText(/Showing the last working version, saved/).waitFor();
    await see("Count 1");
    await shot("compile");
    await act("Show code");
    await shot("compile-code");
    await button("Back to App").click();
    const text = (await alert.innerText()).replace(/\s+/g, " ");
    await writeFile(saved["Budget app"].file, good);
    await alert.waitFor({ state: "detached" });
    return text;
  });
  group = "errors";
  await check("a first version that fails is never blank", async () => {
    await open("Broken app");
    await alert.getByText("The App couldn’t start").waitFor();
    await page.getByText("Nothing to show yet").waitFor();
    assert.equal(await page.getByTestId("interactive-preview").count(), 0);
    await shot("first-run");
    return (await alert.innerText()).replace(/\s+/g, " ");
  });
  await check("a default export that isn't a component is never blank", async () => {
    const seen = [];
    for (const [name, value] of Object.entries(exported)) {
      await open(name + " app");
      await alert.getByText(/needs one component/).waitFor();
      await page.getByText("Nothing to show yet").waitFor();
      seen.push(value);
    }
    return seen.join(", ") + ": " + (await alert.innerText()).replace(/\s+/g, " ");
  });
  await check("an App with an external stylesheet still draws, and says what to use instead", async () => {
    await open("Styled app");
    await see("Drawn anyway", 5000);
    await alert.getByText("External stylesheets aren’t available in an App. Use Tailwind classes").waitFor();
    assert.ok(await button("Fix with agent").isVisible());
    assert.equal(hits, 0);
    await shot("stylesheet");
    return (await alert.innerText()).replace(/\s+/g, " ");
  });
  await check("throwing nothing still says something", async () => {
    await open("Speechless app");
    await alert.getByText(/without saying why/).waitFor();
    return (await alert.innerText()).replace(/\s+/g, " ");
  });
  await check("an App that never worked says Needs a fix in the Library", async () => {
    await library();
    await page.getByRole("button", { name: /^App Broken app/ }).getByText("Needs a fix").waitFor();
    await shot("library-never-worked");
    return "on a card without a still";
  });
  await check("an App that draws nothing says so, until it draws", async () => {
    const note = page.getByText("Nothing was drawn", { exact: false });
    for (const name of Object.keys(blank)) {
      await open(name + " app");
      await note.waitFor();
      assert.equal(await alert.count(), 0, name);
      if (name === "Null") await shot("nothing-drawn");
    }
    await see("Here now");
    await note.waitFor({ state: "detached" });
    return Object.keys(blank).join(", ");
  });
  await check("the actions menu works by keyboard and gives the focus back", async () => {
    await open("Broken app");
    await alert.waitFor();
    const focused = () => page.evaluate(() => document.activeElement.getAttribute("aria-label"));
    await button("Artifact actions").focus();
    await page.keyboard.press("Enter");
    await page.getByRole("menu", { name: "Artifact actions" }).waitFor();
    await page.keyboard.press("Escape");
    assert.equal(await focused(), "Artifact actions");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await page.getByLabel("App code, read only").waitFor();
    assert.equal(await focused(), "Artifact actions");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await page.getByLabel("App code, read only").waitFor({ state: "detached" });
    return "Escape closes it, and Enter shows the code and the App again";
  });
  await check("every control is reachable by keyboard", async () => {
    await button("Artifact actions").focus();
    await page.keyboard.press("Shift+Tab");
    const names = [];
    for (let i = 0; i < 12; i++) {
      names.push(await page.evaluate(() => {
        const el = document.activeElement;
        return el.closest(".artifacts-app") && (el.getAttribute("aria-label") ?? el.innerText);
      }));
      await page.keyboard.press("Tab");
    }
    for (const name of ["Artifact actions", "Details", "Restart", "Fix with agent"]) assert.ok(names.includes(name), `${name} in ${names}`);
    return names.filter(Boolean).join(", ");
  });
  group = "tabs";
  await check("the error attaches once, and a failed attach keeps what was typed", async () => {
    await host.cli("run", "--provider", "echo/echo", "--workspace", workspace.workspaceId, "--title", "Ferry chat", "hello");
    // Paseo returns to this workspace after the reload.
    await open("Broken app");
    await alert.waitFor();
    await page.goto(url);
    loads++;
    const input = page.getByRole("textbox", { name: /message/i }).or(page.getByPlaceholder(/message/i)).first();
    // Paseo 0.23 made this an editable block.
    const typed = () => input.evaluate((el) => (el.value ?? el.innerText).trim());
    // Its status dot animates, so the tab never counts as still.
    const chat = () => until("the chat's input", async () => {
      const box = await page.getByTestId(/^workspace-tab-agent_/).getByText("Ferry chat").first().boundingBox();
      if (box) await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await page.waitForTimeout(300);
      return input.isVisible();
    });
    await chat();
    await input.fill("Half a thought");
    await open("Broken app");
    await alert.getByText("The App couldn’t start").waitFor();
    await button("Fix with agent").click();
    await button("Attached · press Send").waitFor();
    await page.getByText("Error on line 3", { exact: true }).first().waitFor();
    assert.equal(await typed(), "Half a thought");
    await shot("attached");
    // Paseo 0.21 shows the button only under the pointer.
    await page.getByText("Error on line 3", { exact: true }).first().hover();
    await page.getByRole("button", { name: /^remove/i }).first().click();
    await button("Fix with agent").waitFor();
    // The studio still shows the version before this edit, so the server refuses.
    await writeFile(saved["Broken app"].file, broken + "\n");
    await button("Fix with agent").click();
    const reason = page.locator(".artifacts-app").getByText("Couldn’t attach to the chat.");
    await reason.waitFor();
    assert.equal(await typed(), "Half a thought");
    assert.equal(await page.getByText("Error on line 3", { exact: true }).count(), 0);
    await shot("attach-failed");
    return (await reason.innerText()).replace(/\s+/g, " ");
  });
  // Opens another tab beside the studio, then comes back.
  const away = async (meanwhile = () => page.waitForTimeout(1000)) => {
    const studioTab = page.getByTestId(/^workspace-tab-/).getByText("Artifacts", { exact: true }).last();
    const bar = await studioTab.boundingBox();
    await page.getByRole("button", { name: "New tab" }).last().click();
    await page.getByRole("menuitem", { name: /^Agent/ }).or(page.getByText("Agent", { exact: true })).last().click();
    await until("another tab", async () => !(await page.locator(".artifacts-app").isVisible()));
    await meanwhile();
    await page.mouse.click(bar.x + bar.width / 2, bar.y + bar.height / 2);
    await page.locator(".artifacts-app").waitFor();
  };
  await check("switching tabs keeps the App where it was", async () => {
    await open("Budget app");
    await frame.getByRole("button", { name: /Count/ }).click();
    await see("Count 1");
    await away();
    await see("Count 1");
    return "Count 1 before and after";
  });
  await check("a flood of forged reports counts once", async () => {
    await open("Hostile app");
    await alert.getByText("Forged 0").waitFor();
    await see("Still here");
    await page.waitForTimeout(500);
    assert.match(await alert.innerText(), /Something in the App failed\s+Forged 0/);
    return "20,000 messages, one report, and the App still runs";
  });
  await check("it fits a narrow tab", async () => {
    await page.setViewportSize({ width: 420, height: 800 });
    await page.waitForTimeout(400);
    if (!(await page.locator(".artifacts-app").isVisible())) await open("Hostile app");
    const { scroll, client } = await page.locator(".artifacts-app").evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }));
    assert.ok(scroll <= client, `${scroll} in ${client}`);
    assert.ok(await button("Fix with agent").isVisible());
    await shot("compact");
    await page.setViewportSize({ width: 1280, height: 900 });
    return `${client} px wide, nothing cut off`;
  });
  await check("an App that hangs while it draws keeps its last still under a banner", async () => {
    await open("Loop app");
    await see("Before the loop");
    await page.waitForTimeout(1500);
    await writeFile(saved["Loop app"].file, loop);
    await alert.getByText("It took too long to start.").waitFor({ timeout: 15000 });
    await page.getByLabel("Last working version").getByTestId("artifact-snapshot").waitFor();
    assert.ok(await button("Fix with agent").isVisible());
    await shot("hang");
    await library();
    await page.getByRole("button", { name: /^App Loop app/ }).getByText("Needs a fix").waitFor();
    await open("Loop app");
    await writeFile(saved["Loop app"].file, budget("After the loop"));
    await see("After the loop", 30000);
    await alert.waitFor({ state: "detached" });
    return "banner, still, Needs a fix in the Library, and a fixed version runs";
  });
  group = "freezes";
  await check("an App that freezes on a click says so", async () => {
    await open("Click loop app");
    await see("Still fine");
    await page.waitForTimeout(1500);
    // The click never returns, so don't wait for it.
    void frame.getByRole("button", { name: "Go" }).click({ timeout: 2000 }).catch(() => {});
    await alert.getByText("The App stopped responding").waitFor({ timeout: 9000 });
    await page.getByLabel("Last working version").getByTestId("artifact-snapshot").waitFor();
    assert.ok(await button("Fix with agent").isVisible());
    await shot("froze");
    await act("Restart");
    await see("Still fine", 25000);
    await alert.waitFor({ state: "detached" });
    return "banner over the last still, and Restart runs it again";
  });
  await check("an App that opens another page is stopped, and no request leaves", async () => {
    await open("Leaving app");
    await see("Still fine");
    await page.waitForTimeout(1500);
    await frame.getByRole("button", { name: "Go" }).click();
    await alert.getByText("It tried to open another page, so it was stopped.").waitFor();
    await page.getByLabel("Last working version").getByTestId("artifact-snapshot").waitFor();
    assert.ok(await button("Fix with agent").isVisible());
    assert.equal(hits, 0);
    await act("Restart");
    await see("Still fine");
    return "banner over the last still, and Restart runs it again";
  });
  await check("an App may work for 3 seconds, and one frozen for longer goes after about 5", async () => {
    await open("Working app");
    await see("Worked 0 times");
    const inner = await (await frame.owner().elementHandle()).contentFrame();
    const press = async (name, offset) => {
      const { x, y } = await frame.getByRole("button", { name }).boundingBox();
      const pings = await inner.title();
      await inner.waitForFunction((n) => document.title !== n, pings, { polling: 20 });
      await page.waitForTimeout(offset);
      // The App answers no click while it works, so don't wait for it.
      void page.mouse.click(x + 5, y + 5).catch(() => {});
    };
    const offsets = [50, 300, 550, 800, 1200, 1700];
    for (const [i, offset] of offsets.entries()) {
      await press("Work 3 s", offset);
      await see(`Worked ${i + 1} times`, 8000);
      assert.equal(await alert.count(), 0);
    }
    await press("Freeze 6 s", 300);
    const started = Date.now();
    await alert.getByText("The App stopped responding").waitFor({ timeout: 9000 });
    const seconds = (Date.now() - started) / 1000;
    assert.ok(seconds > 4 && seconds < 5.6, `stopped after ${seconds} s`);
    return `${offsets.length} clicks of 3 s kept their count, and the frozen one stopped after ${seconds.toFixed(1)} s`;
  });
  await check("an App that freezes behind a tab stops quietly, and others still open", async () => {
    await open("Later loop app");
    await see("Still fine");
    await away(() => page.waitForTimeout(11500));
    await page.getByText("Restarted", { exact: true }).waitFor();
    assert.equal(await alert.count(), 0);
    await see("Still fine", 25000);
    // Freeze it again, now behind the Library and another workspace.
    await library();
    await page.waitForTimeout(6500);
    const started = Date.now();
    await page.getByRole("button", { name: /^Design Flat page/ }).first().click();
    const shown = () => Promise.all(page.frames().map((f) => Promise.race([f.getByText("Flat and fine").isVisible().catch(() => false), new Promise((done) => setTimeout(done, 500, false))])));
    await until("the static design in the other workspace", async () => (await shown()).includes(true), 30000);
    await shot("flat-after-freeze");
    return `restarted with a note, and a static design elsewhere showed after ${((Date.now() - started) / 1000).toFixed(1)} s`;
  });
  group = "pins";
  const comment = button("Comment");
  const marker = (n) => page.locator(`[data-art-pin="${n}"]`);
  const block = (id) => frame.locator(`[data-art-id="${id}"]`);
  const drawn = (id) => until(id, () => block(id).isVisible().catch(() => false));
  // The marker's tip is on the block's top left corner.
  const tipOff = async (n, id) => {
    const [pin, at] = await Promise.all([marker(n).boundingBox(), block(id).boundingBox().catch(() => null)]);
    if (!pin || !at) return Infinity;
    const app = await page.getByTestId("interactive-preview").boundingBox();
    assert.ok(pin.x >= app.x, `marker ${n} is cut off`);
    return Math.hypot(Math.min(0, pin.x + pin.width + 5 - at.x - 2) , pin.y - at.y - 2) + Math.max(0, pin.x - at.x);
  };
  const near = (n, id) => until(`pin ${n} on ${id}`, async () => (await marker(n).count()) && (await tipOff(n, id)) < 3);
  const pin = async (id, text) => {
    const { x, y, width, height } = await block(id).boundingBox();
    await page.mouse.move(x + width / 2, y + height / 2);
    await page.mouse.click(x + width / 2, y + height / 2);
    await page.getByLabel("Pin comment").fill(text);
    await page.keyboard.press("Enter");
  };
  const presses = (n) => frame.getByText(`Presses: ${n}`, { exact: true }).waitFor();
  await check("an App can't switch Comment off or pin by going around the shell", async () => {
    await open("Forging app");
    await see("Still fine");
    await comment.click();
    await page.getByText("Click a part to pin it.").waitFor();
    // It forges both ways every 50 ms.
    await page.waitForTimeout(1000);
    assert.equal(await comment.getAttribute("aria-pressed"), "true");
    assert.equal(await page.getByLabel("Pin comment").count(), 0);
    await frame.getByRole("button", { name: "Go" }).click();
    await page.getByRole("dialog", { name: /^New pin/ }).waitFor();
    return "Comment stays on, no pin opens by itself, and a click still pins";
  });
  await check("Comment pins parts of a running App, which notices nothing", async () => {
    await open("Pinned app");
    await frame.getByLabel("Search").fill("tea");
    await frame.getByText("Sales by month").click();
    await presses(1);
    await comment.click();
    await page.getByText("Click a part to pin it.").waitFor();
    const { x, y, width } = await block("sales-chart").boundingBox();
    await page.mouse.move(x + width / 2, y + 60);
    await shot("pin-hover");
    await pin("sales-chart", "Make this a line chart");
    await near(1, "sales-chart");
    await pin("kpi-orders", "Show the change since last month");
    await near(2, "kpi-orders");
    // A control in the App: pinned, not pressed.
    await frame.getByRole("button", { name: "Stock" }).click();
    await page.getByRole("dialog", { name: /^New pin/ }).waitFor();
    await shot("pin-write");
    await page.keyboard.press("Escape");
    await page.getByRole("dialog", { name: /^New pin/ }).waitFor({ state: "detached" });
    await presses(1);
    await page.keyboard.press("Escape");
    await until("Comment off", async () => (await comment.getAttribute("aria-pressed")) === "false");
    await frame.getByText("Sales by month").click();
    await presses(2);
    assert.equal(await frame.getByLabel("Search").inputValue(), "tea");
    return "2 pins; the App kept its count and its typed text, and works again after Escape";
  });
  await check("pins follow their blocks and say when one isn't showing", async () => {
    await frame.getByRole("button", { name: "Note" }).click();
    await frame.getByText("Figures are examples.").waitFor();
    await Promise.all([near(1, "sales-chart"), near(2, "kpi-orders")]);
    await frame.getByRole("button", { name: "Stock" }).click();
    await marker(1).waitFor({ state: "detached" });
    await button("Pins, 2").click();
    await until("both not showing", async () => (await page.getByRole("dialog", { name: "Pins list" }).getByText("Not showing").count()) === 2);
    await shot("pin-hidden");
    await frame.getByRole("button", { name: "Overview" }).click();
    await page.getByRole("dialog", { name: "Pins list" }).waitFor({ state: "detached" });
    await Promise.all([near(1, "sales-chart"), near(2, "kpi-orders")]);
    return "they move with a re-render, hide on the other tab and come back";
  });
  await check("the list scrolls to a pin far down, and a pin can be edited and deleted", async () => {
    await comment.click();
    await block("source").scrollIntoViewIfNeeded();
    await page.waitForTimeout(200);
    // As when an agent's turn ends just before: the studio hasn't seen this version of the file yet.
    const manifest = join(saved["Pinned app"].file, "../design.json");
    await writeFile(manifest, (await readFile(manifest, "utf8")) + "\n");
    await pin("source", "Name the source");
    await near(3, "source");
    await comment.click();
    await frame.locator(":root").evaluate(() => scrollTo(0, 0));
    await near(1, "sales-chart");
    await button("Pins, 3").click();
    await page.getByRole("button", { name: /Name the source/ }).last().click();
    const card = page.getByRole("dialog", { name: "Pin 3" });
    await card.waitFor();
    await until("the block in view", async () => (await frame.locator(":root").evaluate(() => scrollY)) > 100);
    await near(3, "source");
    await card.getByRole("button", { name: "Edit pin" }).click();
    await page.getByLabel("Pin comment").fill("Name the real source");
    await page.keyboard.press("Enter");
    await card.getByText("Name the real source").waitFor();
    await card.getByRole("button", { name: "Delete pin" }).click();
    await button("Pins, 2").waitFor();
    return "scrolled, renamed and deleted";
  });
  await check("a new version keeps its pins, and a removed block says so until Undo", async () => {
    await save("Pinned app", pinned().replace("Sales by month", "Monthly sales"));
    await see("Monthly sales");
    await near(1, "sales-chart");
    await save("Pinned app", pinned("trend"));
    await drawn("trend");
    await near(2, "kpi-orders");
    assert.equal(await marker(1).count(), 0);
    await button("Pins, 2").click();
    await page.getByRole("dialog", { name: "Pins list" }).getByText("Element removed").waitFor();
    await shot("pin-removed");
    await page.keyboard.press("Escape");
    await button("Undo revision").click();
    await near(1, "sales-chart");
    await button("Redo revision").click();
    await drawn("trend");
    await marker(1).waitFor({ state: "detached" });
    await button("Undo revision").click();
    await near(1, "sales-chart");
    return "Element removed, then back on the chart";
  });
  await check("a half-written pin and all controls survive a narrow panel and another tab", async () => {
    await page.setViewportSize({ width: 420, height: 800 });
    await act("Restart");
    await comment.click();
    await block("kpi-sales").click({ timeout: 5000 });
    await page.getByLabel("Pin comment").fill("Half a thought");
    for (const name of ["Comment", "Pins, 2", "Artifact actions", "Ask · 2"]) {
      const box = await button(name).boundingBox();
      assert.ok(box.x >= 0 && box.x + box.width <= 420, `${name} at ${JSON.stringify(box)}`);
    }
    await shot("pin-420");
    await page.setViewportSize({ width: 1440, height: 900 });
    await library();
    const card = page.getByRole("button", { name: /^App Pinned app/ });
    await card.getByTestId("artifact-snapshot").waitFor();
    assert.equal(await page.getByRole("button", { name: /^App Pinned app/ }).count(), 1);
    await shot("pin-library");
    await open("Pinned app");
    await button("Pins, 2").click();
    await page.getByRole("button", { name: /Half a thought.*Unsaved/ }).waitFor();
    return "every control fits at 420 px, and the draft is still there";
  });
  await check("a pin whose reply is lost is saved once", async () => {
    // A page of its own, so the counts below stay about the studio's page.
    const other = await page.context().browser().newPage();
    let calls = 0;
    let lost;
    await other.routeWebSocket(/.*/, (ws) => {
      const server = ws.connectToServer();
      ws.onMessage((m) => {
        const text = String(m);
        if (text.includes('"artifacts.feedback"') && !calls++) lost = JSON.parse(text).message.requestId;
        server.send(m);
      });
      server.onMessage((m) => {
        if (!lost || !String(m).includes(lost)) return ws.send(m);
        const payload = { requestId: lost, requestType: "plugin.rpc.invoke.request", error: "Request timed out" };
        lost = undefined;
        ws.send(JSON.stringify({ type: "session", message: { type: "rpc_error", payload } }));
      });
    });
    const manifest = join(saved["Pinned app"].file, "../design.json");
    const pins = async () => JSON.parse(await readFile(manifest, "utf8")).pins.map((p) => p.text);
    const before = await pins();
    await other.goto(url);
    await allow(other, 1);
    await other.getByRole("button", { name: "Artifacts", exact: true }).first().click();
    await other.getByRole("button", { name: /^App Pinned app/ }).first().click();
    await other.getByRole("button", { name: "Comment", exact: true }).click();
    await other.getByText("Click a part to pin it.").waitFor();
    await other.frameLocator('[data-testid="interactive-preview"]').frameLocator("iframe").locator('[data-art-id="kpi-sales"]').click();
    await other.getByLabel("Pin comment").fill("Only once");
    await other.keyboard.press("Enter");
    await other.getByLabel("Pin comment").waitFor({ state: "detached" });
    await other.getByRole("button", { name: "Pins, 3", exact: true }).waitFor();
    assert.deepEqual(await pins(), [...before, "Only once"]);
    await other.close();
    return `${calls} calls, one pin`;
  });
  await check("touch and Tab reach parts, not the App, and a pin of another screen opens there", async () => {
    const other = await page.context().browser().newPage({ hasTouch: true, viewport: { width: 1280, height: 900 } });
    await other.goto(url);
    await allow(other, 1);
    const named = (name) => other.getByRole("button", { name, exact: true });
    await named("Artifacts").first().click();
    await other.getByRole("button", { name: /Mixed app/ }).first().click();
    const app = other.frameLocator('[data-testid="interactive-preview"]').frameLocator("iframe");
    const writing = other.getByRole("dialog", { name: /^New pin/ });
    await named("Comment").click();
    await other.getByText("Click a part to pin it.").waitFor();
    await app.locator('[data-art-id="kpi-sales"][tabindex]').tap();
    await writing.waitFor();
    await other.keyboard.press("Escape");
    await writing.waitFor({ state: "detached" });
    await app.locator('[data-art-id="kpi-sales"]').focus();
    await other.keyboard.press("Tab");
    await other.keyboard.press("Enter");
    await writing.waitFor();
    await other.getByLabel("Pin comment").fill("By keyboard");
    await other.keyboard.press("Enter");
    await until("the third pin", async () => (await named("Pins, 3").count()) === 1);
    const { pins } = JSON.parse(await readFile(join(saved["Mixed app"].file, "../design.json"), "utf8"));
    assert.equal(pins.at(-1).element, "kpi-orders");
    await app.getByText("Presses: 0", { exact: true }).waitFor();
    // To the canvas, and back to a part far down in the App.
    await named("Pins, 3").click();
    await other.getByRole("button", { name: /Add Sunday/ }).last().click();
    await other.getByRole("dialog", { name: "Pin 2" }).waitFor();
    await other.locator('[data-art-pin="2"]').waitFor();
    assert.equal(await other.getByLabel("Screen").inputValue(), "");
    await other.screenshot({ path: `${shots}/pin-to-canvas.png` });
    await other.keyboard.press("Escape");
    await other.getByRole("button", { name: /^Pins/ }).click();
    await other.getByRole("button", { name: /Name the source/ }).last().click();
    await other.getByRole("dialog", { name: "Pin 1" }).waitFor();
    await other.locator('[data-art-pin="1"]').waitFor();
    await until("the part in view", async () => (await app.locator(":root").evaluate(() => scrollY)) > 100);
    await other.screenshot({ path: `${shots}/pin-to-app.png` });
    await other.close();
    return "a tap and Tab with Enter pinned, the App counted nothing, and both ways led to the pin";
  });
  const askedElsewhere = dataSent;
  group = "data";
  const packed = (text) => see(text);
  const item = (name) => frame.getByLabel(name, { exact: true });
  // What a still shows, wherever it is drawn.
  const pictured = (text) => until(`a picture with "${text}"`, async () =>
    (await Promise.all(page.frames().map((f) => f.content().catch(() => "")))).some((html) => html.includes(text)), 10000);
  await check("a to-do App keeps its items across Restart, closing and a page reload", async () => {
    await open("Packing app");
    await packed("0 of 0 packed");
    for (const name of ["Passport", "Towel", "Charger"]) {
      await frame.getByLabel("New item").fill(name);
      await page.keyboard.press("Enter");
    }
    await item("Towel").check();
    await packed("1 of 3 packed");
    // Never saved, so it's gone once the new run is here.
    await frame.getByLabel("New item").fill("Half typed");
    await act("Restart");
    await until("the App to start again", async () => (await frame.getByLabel("New item").inputValue({ timeout: 500 }).catch(() => "gone")) === "", 10000);
    await packed("1 of 3 packed");
    assert.deepEqual([await item("Towel").isChecked(), await item("Passport").isChecked()], [true, false]);
    // Closed right after a change, which still has to arrive.
    await item("Passport").check();
    await library();
    await open("Ferry app");
    await frame.getByText("Ferry bookings").waitFor();
    await open("Packing app");
    await packed("2 of 3 packed");
    await page.goto(url);
    loads++;
    await open("Packing app");
    await packed("2 of 3 packed");
    await shot("data-kept");
    return "3 items and 2 ticks each time";
  });
  await check("the items survive a plugin reload", async () => {
    await host.cli("plugin", "reload", "paseo-artifacts");
    await page.goto(url);
    loads++;
    await open("Packing app");
    await packed("2 of 3 packed");
    await item("Charger").check();
    await packed("3 of 3 packed");
    // The App shows a tick before it's saved.
    await until("the third tick to be saved", async () => {
      const { data } = JSON.parse(await readFile(join(studio, "artifacts/designs", saved["Packing app"].key, "state.json"), "utf8"));
      return data.items.length === 3 && data.items.every((x) => x.done);
    });
    assert.ok(await button("Undo").or(button("Undo revision")).isDisabled(), "saved data went into history");
    return "and it still saves, outside the history";
  });
  await check("the Library picture shows the saved items", async () => {
    await page.waitForTimeout(1800);
    await library();
    await page.getByRole("button", { name: /^App Packing app/ }).first().getByTestId("artifact-snapshot").waitFor();
    await pictured("3 of 3 packed");
    await shot("data-library");
    return "3 of 3 packed";
  });
  await check("Loading saved data… shows until a slow read answers", async () => {
    const other = await page.context().browser().newPage({ viewport: { width: 1280, height: 900 } });
    other.setDefaultTimeout(10000);
    let held = [];
    await other.routeWebSocket(() => true, (ws) => {
      const server = ws.connectToServer();
      ws.onMessage((message) => {
        if (held && String(message).includes("artifacts.board.data")) held.push(() => server.send(message));
        else server.send(message);
      });
    });
    await other.goto(url);
    await allow(other, 1);
    await other.getByRole("button", { name: "Artifacts", exact: true }).first().click();
    await other.getByRole("button", { name: /^App Packing app/ }).first().click();
    const note = other.getByText("Loading saved data…", { exact: true });
    await note.waitFor();
    for (const colorScheme of ["dark", "light"]) {
      await other.emulateMedia({ colorScheme });
      await other.screenshot({ path: `${shots}/data-loading-${colorScheme}.png` });
    }
    for (const send of held) send();
    held = undefined;
    await other.frameLocator('iframe[data-testid="interactive-preview"]').frameLocator("iframe").getByText("3 of 3 packed", { exact: true }).waitFor();
    await note.waitFor({ state: "detached" });
    await other.close();
    return "over the empty App, and gone once its items are there";
  });
  await check("Clear saved data opens an App that old data crashes", async () => {
    const file = join(studio, "artifacts/designs", saved["Score app"].key, "state.json");
    const old = '{"version":1,"data":{\n"scores":{"first":7}\n}}\n';
    await writeFile(file, old);
    await open("Score app");
    await alert.getByText("The App stopped with an error").waitFor();
    await button("Restart").click();
    await alert.waitFor({ state: "detached" });
    await alert.getByText("The App stopped with an error").waitFor();
    const ask = page.getByRole("dialog", { name: "Clear saved data?" });
    await page.setViewportSize({ width: 420, height: 800 });
    await page.waitForTimeout(400);
    const { scroll, client } = await page.locator(".artifacts-app-bar").evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }));
    assert.ok(scroll <= client, `the toolbar needs ${scroll} of ${client}`);
    await act("Clear saved data…");
    await ask.waitFor();
    await shot("data-clear-compact");
    await page.setViewportSize({ width: 1280, height: 900 });
    await shot("data-clear");
    await page.keyboard.press("Escape");
    await ask.waitFor({ state: "detached" });
    await act("Clear saved data…");
    await ask.getByRole("button", { name: "Cancel" }).click();
    assert.equal(await readFile(file, "utf8"), old);
    await act("Clear saved data…");
    await ask.getByRole("button", { name: "Clear saved data", exact: true }).click();
    await frame.getByText("0 scores").waitFor();
    await alert.waitFor({ state: "detached" });
    await ask.waitFor({ state: "detached" });
    await assert.rejects(readFile(file), { code: "ENOENT" });
    await frame.getByRole("button", { name: "Add score" }).click();
    await frame.getByText("1 scores").waitFor();
    await until("the new score", async () => (await readFile(file, "utf8").catch(() => "")).includes("[7]"));
    return "Escape and Cancel keep it, Clear starts the App empty, and it saves again";
  });
  await check("Continue in… takes the items along, and Delete removes them", async () => {
    await library();
    await button("Manage Packing app Studio / Studio").or(page.getByRole("button", { name: /^Manage Packing app/ })).first().click();
    await button("Continue in…").click();
    await page.getByRole("button", { name: /Second$/ }).last().click();
    await packed("3 of 3 packed");
    await frame.getByLabel("New item").fill("Copy only");
    await page.keyboard.press("Enter");
    await packed("3 of 4 packed");
    await library();
    await page.getByRole("button", { name: /^Manage Packing app Studio/ }).click();
    await button("Delete…").click();
    await button("Delete").click();
    const dir = (root) => join(root, "artifacts/designs", saved["Packing app"].key, "state.json");
    await until("the data to be deleted", () => readFile(dir(studio)).then(() => false, (e) => e.code === "ENOENT"));
    await until("the copy's new item to be saved", async () => JSON.parse(await readFile(dir(second), "utf8")).data.items.length === 4);
    return "the copy kept its own 4 items";
  });
  group = "";
  await check("one RPC carries the runtime for every App", async () => {
    assert.equal(runtimes, loads);
    return "sent once per page load, for every App and every restart";
  });
  await check("an App saves its stills without asking for saved data", async () => {
    // Nearly every App in the errors part is broken, so it may send none.
    assert.ok(stillsSent > 0 || part === "errors", "no still was sent");
    assert.equal(askedElsewhere, 0);
    return `${stillsSent} stills sent, 0 requests for saved data outside the data part`;
  });
  finish();
} finally {
  listener.close();
  await close();
}
