// Runs Apps in the studio of a disposable Paseo, in a headless browser.
// node --import tsx --import ./tests/bytes.mjs scripts/qa-app.mjs
import assert from "node:assert/strict";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { allow, checks, openHosts, until } from "./hosts.mjs";
import { publish, initialize } from "../server/store.ts";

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

// Answers every message. It has no Artifacts tools, so attaching to it fails.
const echo = join(resolve(shots), "echo-agent.mjs");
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
const { check, finish } = checks(page);
const button = (name) => page.getByRole("button", { name, exact: true });
const frame = page.frameLocator('iframe[data-testid="interactive-preview"]');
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
  await page.getByRole("button", { name: new RegExp(`^Design ${title}`) }).first().click();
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
const received = [];

try {
  await page.addInitScript(() => {
    if (window === top) return;
    window.refused = [];
    addEventListener("securitypolicyviolation", (e) => window.refused.push(e.effectiveDirective));
  });
  page.on("request", (r) => r.frame() !== page.mainFrame() && requests.push(r.url().slice(0, 100)));
  page.on("websocket", (ws) => ws.on("framereceived", ({ payload }) => { if (payload.length > 100_000) received.push(payload.length); }));
  await mkdir(studio);
  studio = await realpath(studio);
  await host.cli("workspace", "create", "--isolation", "local", "--path", studio, "--title", "Studio");
  const [workspace] = JSON.parse(await host.cli("workspace", "ls", "--json"));
  [{ projectId: project }] = JSON.parse(await host.cli("project", "ls", "--json"));
  await save("Ferry app", chart);
  await save("Budget app", budget("Trip budget"));
  await save("Broken app", broken);
  await save("Hostile app", hostile);

  await check("Paseo installs the plugin with its App runtime", async () => {
    const started = Date.now();
    await host.install(resolve("."));
    return `Paseo ${(await host.cli("--version")).trim()}, ${Date.now() - started} ms`;
  });
  await page.goto(url);
  await allow(page, 1);

  await check("an App opens running and fills the tab", async () => {
    await open("Ferry app");
    await frame.getByRole("button", { name: "Weekend only" }).click();
    await frame.getByRole("button", { name: "Show all days" }).waitFor();
    await until("the filtered chart", async () => (await frame.locator(".recharts-xAxis-tick-labels text").allTextContents()).join() === "Sat,Sun");
    assert.equal(await page.getByRole("button", { name: "Zoom in" }).count(), 0);
    const [app, tab] = await Promise.all([page.getByTestId("interactive-preview").boundingBox(), page.locator(".artifacts-app").boundingBox()]);
    assert.ok(Math.abs(app.width - tab.width) < 2 && app.height > tab.height - 90, JSON.stringify([app, tab]));
    await page.waitForTimeout(1200);
    await shot("running");
    return `${Math.round(app.width)}×${Math.round(app.height)} in a tab of ${Math.round(tab.width)}×${Math.round(tab.height)}, and its filter works`;
  });
  await check("Code is read-only, and the App keeps running behind it", async () => {
    await page.getByRole("radio", { name: "Code" }).click();
    assert.ok((await page.getByLabel("App code, read only").innerText()).includes("function App()"));
    const font = await page.getByLabel("App code, read only").locator("span").first().evaluate((el) => getComputedStyle(el).fontFamily);
    assert.match(font, /monospace/);
    await page.evaluate(() => { navigator.clipboard.writeText = async (text) => { window.copied = text; }; });
    await button("Copy code").click();
    await page.getByText("Copied", { exact: true }).waitFor();
    const copied = await page.evaluate(() => window.copied);
    if (copied) assert.equal(copied, chart);
    await shot("code");
    await page.getByRole("radio", { name: "Preview" }).click();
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
    await frame.getByText("Trip budget").waitFor();
    await save("Budget app", budget("Lisbon budget"));
    await frame.getByText("Lisbon budget").waitFor();
    await page.getByText("Updated", { exact: true }).waitFor();
    return "within the studio's normal refresh";
  });
  await check("Undo and Redo switch versions", async () => {
    await button("Undo revision").click();
    await frame.getByText("Trip budget").waitFor();
    await button("Redo revision").click();
    await frame.getByText("Lisbon budget").waitFor();
    return "Trip budget, then Lisbon budget again";
  });
  await check("a click handler or promise that fails leaves the App running", async () => {
    await frame.getByRole("button", { name: "Fail a click" }).click();
    await alert.getByText("The click handler broke").waitFor();
    await frame.getByRole("button", { name: /Count/ }).click();
    await frame.getByText("Count 1").waitFor();
    const click = (await alert.innerText()).replace(/\s+/g, " ");
    await button("Restart").first().click();
    await alert.waitFor({ state: "detached" });
    await frame.getByRole("button", { name: "Reject" }).click();
    await alert.getByText("The save was refused").waitFor();
    return click;
  });
  await check("a crash dims the App and explains itself", async () => {
    await button("Restart").first().click();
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
    return (await alert.innerText()).replace(/\s+/g, " ");
  });
  await check("its Library card and Quick look keep the last good still, marked", async () => {
    await library();
    const card = page.getByRole("button", { name: /^Design Budget app/ });
    await card.getByText("Needs a fix").waitFor();
    assert.ok(await card.getByTestId("artifact-snapshot").count());
    assert.equal(await page.getByTestId("interactive-preview").count(), 0, "nothing runs in the Library");
    await shot("library");
    await page.getByRole("button", { name: /^Quick look Budget app/ }).click();
    await page.getByText("Needs a fix").last().waitFor();
    await shot("quick-look");
    await button("Close quick look").click();
    return "still with Needs a fix, no frame";
  });
  await check("running again without a crash clears the mark", async () => {
    await open("Budget app");
    await frame.getByText("Lisbon budget").waitFor();
    await page.waitForTimeout(1500);
    await library();
    const card = page.getByRole("button", { name: /^Design Budget app/ });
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
    const src = await page.getByRole("button", { name: /^Design Ferry app/ }).getByTestId("artifact-snapshot").getAttribute("src");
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
    await frame.getByText("Lisbon budget").waitFor();
    await frame.getByRole("button", { name: /Count/ }).click();
    const good = await readFile(saved["Budget app"].file, "utf8");
    await writeFile(saved["Budget app"].file, good.replace("</h1>", ""));
    await alert.getByText("The new version doesn’t compile").waitFor();
    await page.getByText(/Showing the last working version, saved/).waitFor();
    await frame.getByText("Count 1").waitFor();
    await shot("compile");
    await page.getByRole("radio", { name: "Code" }).click();
    await shot("compile-code");
    await page.getByRole("radio", { name: "Preview" }).click();
    const text = (await alert.innerText()).replace(/\s+/g, " ");
    await writeFile(saved["Budget app"].file, good);
    await alert.waitFor({ state: "detached" });
    return text;
  });
  await check("a first version that fails is never blank", async () => {
    await open("Broken app");
    await alert.getByText("The App couldn’t start").waitFor();
    await page.getByText("Nothing to show yet").waitFor();
    assert.equal(await page.getByTestId("interactive-preview").count(), 0);
    await shot("first-run");
    return (await alert.innerText()).replace(/\s+/g, " ");
  });
  await check("a default export that isn't a component is never blank", async () => {
    const { file } = saved["Broken app"];
    const seen = [];
    for (const value of ['"div"', "<p>Hi</p>"]) {
      await writeFile(file, `export default ${value};\n`);
      const text = await until(value, async () => {
        const banner = (await alert.innerText().catch(() => "")).replace(/\s+/g, " ");
        return /component/.test(banner) && !seen.includes(banner) && banner;
      });
      await page.getByText("Nothing to show yet").waitFor();
      seen.push(text);
    }
    await writeFile(file, broken);
    await alert.getByText("Cannot read properties").waitFor();
    return seen.join(" / ");
  });
  await check("every control is reachable by keyboard", async () => {
    await page.getByRole("radio", { name: "Preview" }).focus();
    const names = [];
    for (let i = 0; i < 12; i++) {
      names.push(await page.evaluate(() => {
        const el = document.activeElement;
        return el.closest(".artifacts-app") && (el.getAttribute("aria-label") ?? el.innerText);
      }));
      await page.keyboard.press("Tab");
    }
    for (const name of ["Preview", "Code", "Restart", "Details", "Fix with agent"]) assert.ok(names.includes(name), `${name} in ${names}`);
    return names.filter(Boolean).join(", ");
  });
  await check("the error attaches once, and a failed attach keeps what was typed", async () => {
    await host.cli("run", "--provider", "echo/echo", "--workspace", workspace.workspaceId, "--title", "Ferry chat", "hello");
    await page.goto(url);
    const input = page.getByRole("textbox", { name: /message/i }).or(page.getByPlaceholder(/message/i)).first();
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
    assert.equal(await input.inputValue(), "Half a thought");
    await shot("attached");
    await page.getByRole("button", { name: /^remove/i }).first().click();
    await button("Fix with agent").waitFor();
    // The studio still shows the version before this edit, so the server refuses.
    await writeFile(saved["Broken app"].file, broken + "\n");
    await button("Fix with agent").click();
    const reason = page.locator(".artifacts-app").getByText("Couldn’t attach to the chat.");
    await reason.waitFor();
    assert.equal(await input.inputValue(), "Half a thought");
    assert.equal(await page.getByText("Error on line 3", { exact: true }).count(), 0);
    await shot("attach-failed");
    return (await reason.innerText()).replace(/\s+/g, " ");
  });
  await check("a flood of forged reports counts once", async () => {
    await open("Hostile app");
    await alert.getByText("Forged 0").waitFor();
    await frame.getByText("Still here").waitFor();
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
    return `${client} px wide, nothing cut off`;
  });
  await check("one RPC carries the runtime for every App", async () => {
    // It arrives as two full 512 KB chunks and a rest.
    const chunks = received.filter((size) => size === 512 * 1024).length;
    assert.equal(chunks, 4, received.join());
    return "sent once per page load, for four Apps and every restart";
  });
  finish();
} finally {
  listener.close();
  await close();
}
