import { test } from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { build } from "esbuild";
import { loaderDelay, loaderHold, steady } from "../client/steady";
import { sending } from "../shared/new-artifact";

test("work that outlasts the loader's delay keeps it up long enough to read, pass or fail", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  // When the work settles, and how long it takes to say so.
  async function ends(ms: number, fail = false) {
    const start = Date.now();
    let ended: number | undefined;
    const work = steady(
      () => new Promise<void>((yes, no) => setTimeout(fail ? () => no(new Error("no")) : yes, ms)),
    );
    void work().catch(() => {}).finally(() => (ended = Date.now() - start));
    for (let i = 0; i < 1000 && ended === undefined; i++) {
      t.mock.timers.tick(1);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    }
    return ended!;
  }
  const near = (a: number, b: number) => assert.ok(Math.abs(a - b) <= 6, `${a} is not near ${b}`);
  near(await ends(loaderDelay - 50), loaderDelay - 50);
  near(await ends(loaderDelay + 20), loaderDelay + loaderHold);
  near(await ends(loaderDelay + 20, true), loaderDelay + loaderHold);
  near(await ends(loaderDelay + loaderHold + 100), loaderDelay + loaderHold + 100);
});

test("the loader says what Create is doing from the three inputs", () => {
  const newWorkspace = { project: "p", key: "k" };
  assert.equal(sending({ brief: "", newWorkspace }), "Creating your workspace…");
  // Retry after the workspace was made: only its chat is missing.
  assert.equal(sending({ brief: "", newWorkspace: { ...newWorkspace, made: "w" } }), "Starting your chat…");
  assert.equal(sending({ brief: "", workspaceId: "w" }), "Starting your chat…");
  assert.equal(sending({ brief: "", workspaceId: "w", agentId: "a" }, "Harbour"), "Sending to Harbour…");
});

// A hook's file with just enough of React to render it, run its effects and unmount it.
async function hooks<T>(file: string, client: object = {}) {
  const { outputFiles } = await build({
    entryPoints: [file],
    bundle: true,
    write: false,
    format: "cjs",
    external: ["react", "@getpaseo/plugin/client"],
  });
  const module = { exports: {} as T };
  let slots: unknown[] = [];
  let slot = 0;
  let queue: (() => void)[] = [];
  let again = () => {};
  const react = {
    useRef: (current: unknown) => (slots[slot++] ??= { current }),
    useLayoutEffect: (run: () => void | (() => void)) => react.useEffect(run),
    useEffect(run: () => void | (() => void), deps?: unknown[]) {
      const i = slot++;
      const mine = slots;
      queue.push(() => {
        const old = mine[i] as { deps?: unknown[]; stop?: () => void } | undefined;
        if (deps && old?.deps?.every((d, n) => d === deps[n])) return;
        old?.stop?.();
        const next: typeof old = { deps };
        mine[i] = next;
        next.stop = run() ?? undefined;
      });
    },
    useState(first: unknown) {
      const i = slot++;
      const [mine, render] = [slots, again];
      if (!(i in mine)) mine[i] = first;
      return [mine[i], (next: unknown) => { if (mine[i] !== next) { mine[i] = next; render(); } }];
    },
  };
  runInNewContext(outputFiles[0].text, {
    module, setTimeout, clearTimeout, Promise, Map,
    require: (name: string) => (name === "react" ? react : client),
  });
  function mount<R>(hook: () => R) {
    const mine: unknown[] = [];
    const shown = {} as { value: R; render: () => void; unmount: () => void };
    shown.render = () => {
      slots = mine;
      slot = 0;
      queue = [];
      again = shown.render;
      shown.value = hook();
      for (const run of queue) run();
    };
    shown.unmount = () => mine.forEach((e) => (e as { stop?: () => void } | undefined)?.stop?.());
    shown.render();
    return shown;
  }
  return { ...module.exports, mount };
}
const settled = async <T>(p: Promise<T>) => {
  let value: T | "waiting" = "waiting";
  void p.then((v) => (value = v));
  await new Promise((r) => setImmediate(r));
  return value;
};

test("a new chat opens once Paseo knows it, unless the person has gone elsewhere", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  async function start() {
    const seen = { workspace: null as string | null, agent: null as string | null };
    const { mount, arrive, useOnScreen, arrivalLimit } = await hooks<
      typeof import("../client/arrival")
    >("client/arrival.ts", {
      useWorkspace: (id: string) => id && seen.workspace,
      useAgent: (id: string) => id && seen.agent,
    });
    const show = (name = "first") => mount(() => useOnScreen("visit", { name }));
    const form = show();
    return { seen, form, show, arrivalLimit, wait: () => arrive(form.value, "w", "a") };
  }
  const late = await start();
  const wait = late.wait();
  late.seen.workspace = "w";
  late.form.render();
  assert.equal(await settled(wait), "waiting", "opened before the chat was known");
  late.seen.agent = "a";
  late.form.render();
  assert.equal(await settled(wait), true);
  assert.equal(await settled(late.wait()), true, "a chat Paseo already knows waits for nothing");

  const never = await start();
  const stuck = never.wait();
  t.mock.timers.tick(never.arrivalLimit - 1);
  assert.equal(await settled(stuck), "waiting");
  t.mock.timers.tick(1);
  assert.equal(await settled(stuck), false);

  // Crossing the phone width puts another form in its place, before or during the wait.
  const crossed = await start();
  const waiting = crossed.wait();
  crossed.form.unmount();
  const next = crossed.show("second");
  assert.equal(await settled(waiting), "waiting");
  assert.equal(crossed.form.value()?.name, "second");
  Object.assign(crossed.seen, { workspace: "w", agent: "a" });
  next.render();
  assert.equal(await settled(waiting), true);
  assert.equal(await settled(crossed.wait()), true);

  // Nothing opens for someone who left, whatever Paseo hears later.
  const left = await start();
  const during = left.wait();
  left.form.unmount();
  assert.equal(await settled(during), undefined);
  Object.assign(left.seen, { workspace: "w", agent: "a" });
  assert.equal(await settled(left.wait()), undefined);
});

test("a sheet counts as being made until it is read after its chat ends", async () => {
  const { mount, useCatchingUp } = await hooks<typeof import("../client/caught-up")>(
    "client/caught-up.ts",
  );
  const reads: { yes: () => void; no: () => void }[] = [];
  const refetch = () =>
    new Promise<void>((yes, no) => void reads.push({ yes, no: () => no(new Error("offline")) }));
  let running = false;
  const sheet = mount(() => useCatchingUp(running, refetch));
  const turn = (on: boolean) => {
    running = on;
    sheet.render();
  };
  const after = async (read: () => void) => {
    read();
    await new Promise((r) => setImmediate(r));
    return sheet.value;
  };
  assert.equal(sheet.value, false);
  assert.equal(reads.length, 0, "an idle chat needs no extra read");
  turn(true);
  turn(false);
  assert.equal(sheet.value, true, "a gap before the last rows are read");
  assert.equal(await after(reads[0].yes), false);
  turn(true);
  turn(false);
  assert.equal(await after(reads[1].no), false, "a failed read spins forever");
  // A read from before the chat went on says nothing about its new rows.
  turn(true);
  turn(false);
  turn(true);
  await after(reads[2].yes);
  turn(false);
  assert.equal(sheet.value, true);
  assert.equal(await after(reads[3].yes), false);
  assert.equal(reads.length, 4);
});

test("the Ask note goes when its pins leave the chat box, not before they are in it", async () => {
  const { mount, usePinsLeft } = await hooks<typeof import("../client/pins-left")>(
    "client/pins-left.ts",
  );
  let [held, settling, closed] = [false, true, 0];
  const pane = mount(() => usePinsLeft(held, settling, () => closed++));
  const after = (pins: boolean, busy = false) => {
    [held, settling] = [pins, busy];
    pane.render();
    return closed;
  };
  assert.equal(after(false), 0, "closed before the pins reached the chat box");
  assert.equal(after(true), 0);
  assert.equal(after(false, true), 0, "closed while the pins were being updated");
  assert.equal(after(true), 0);
  assert.equal(after(false), 1);
  assert.equal(after(false, true), 1);
  assert.equal(after(false), 1, "closed twice for one send");
});
