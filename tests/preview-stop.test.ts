import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { build } from "esbuild";
import { attachment, failureAttachment, type Pin } from "../shared/feedback";

type Props = Record<string, any>;
type Element = { type: unknown; props: Props; key?: string };
type Hook = { value?: any; deps?: unknown[]; run?: () => void | (() => void); clean?: void | (() => void) };

// Enough of React to keep a tree's state between draws: keys, effects with cleanup, and state set while drawing.
function renderer(draw: () => Element) {
  let live = new Map<string, { type: unknown; hooks: Hook[] }>();
  let hosts: Element[] = [];
  let hooks: Hook[] = [];
  let at = 0;
  let dirty = true;
  const slot = (make: () => Hook) => (hooks[at] ??= make(), hooks[at++]);
  const same = (a?: unknown[], b?: unknown[]) => !!a && !!b && a.every((v, i) => Object.is(v, b[i]));
  const useState = (first: any) => {
    const s = slot(() => ({ value: typeof first === "function" ? first() : first }));
    const set = (next: any) => {
      const value = typeof next === "function" ? next(s.value) : next;
      if (Object.is(value, s.value)) return;
      s.value = value;
      dirty = true;
    };
    return [s.value, set];
  };
  const memo = (make: () => unknown, deps: unknown[]) => {
    const s = slot(() => ({}));
    if (!same(s.deps, deps)) Object.assign(s, { value: make(), deps });
    return s.value;
  };
  const useEffect = (run: Hook["run"], deps?: unknown[]) => {
    const s = slot(() => ({}));
    if (!same(s.deps, deps)) Object.assign(s, { run, deps });
  };
  const useRef = (current: unknown) => slot(() => ({ value: { current } })).value;
  const jsx = (type: unknown, props: Props, key?: string) => ({ type, props, key });
  function flush() {
    for (let turns = 0; dirty; turns++) {
      assert.ok(turns < 50, "the tree settles");
      const before = live;
      live = new Map();
      hosts = [];
      const visit = (node: any, path: string): void => {
        if (Array.isArray(node)) return node.forEach((n, i) => visit(n, path + "/" + (n?.key ?? i)));
        if (node === null || typeof node !== "object") return;
        const { type, props } = node as Element;
        path += ":" + (node.key ?? "");
        const old = before.get(path);
        const fiber = old?.type === type ? old! : { type, hooks: [] };
        live.set(path, fiber);
        if (typeof type !== "function") {
          hosts.push(node);
          return visit(props.children, path);
        }
        let result;
        do {
          dirty = false;
          [hooks, at] = [fiber.hooks, 0];
          result = type(props);
        } while (dirty);
        visit(result, path);
      };
      visit(draw(), "");
      dirty = false;
      for (const [path, old] of before)
        if (live.get(path) !== old) for (const h of old.hooks) h.clean?.();
      for (const { props } of hosts) if (props.ref) props.ref.current ??= element();
      for (const { hooks } of [...live.values()].reverse())
        for (const h of hooks) {
          const run = h.run;
          if (!run) continue;
          h.run = undefined;
          h.clean?.();
          h.clean = run();
        }
    }
  }
  return {
    react: { useState, useMemo: memo, useEffect, useLayoutEffect: useEffect, useRef, useCallback: (f: unknown, deps: unknown[]) => memo(() => f, deps), useReducer: (_: unknown, first: unknown) => useState(first),
      // JSX with a key after a spread.
      createElement: (type: unknown, { key, ...props }: Props, ...children: unknown[]) =>
        jsx(type, children.length ? { ...props, children } : props, key) },
    jsx: { jsx, jsxs: jsx, Fragment: ({ children }: Props) => children },
    act(run: () => void) {
      run();
      flush();
    },
    redraw() {
      dirty = true;
      flush();
    },
    find: (match: (host: Element) => unknown) => hosts.find(match)?.props,
    close: () => live.forEach(({ hooks }) => hooks.forEach((h) => h.clean?.())),
  };
}
const focus = { inside: true, taken: 0 };
const element = () => ({
  clientWidth: 1000,
  clientHeight: 800,
  offsetWidth: 200,
  offsetHeight: 800,
  scrollHeight: 800,
  getClientRects: () => [1],
  focus: () => focus.taken++,
  closest: () => ({ contains: () => focus.inside }),
  contains: () => focus.inside,
  addEventListener() {},
  removeEventListener() {},
  postMessage() {},
});

const { outputFiles } = await build({
  stdin: { contents: 'export { Apps } from "./client/app.web"; export { Canvas } from "./client/canvas.web"; export { Running } from "./client/interactive.web"; export { useFeedback } from "./client/feedback.web";', resolveDir: process.cwd() },
  bundle: true, write: false, format: "cjs", platform: "browser", jsx: "automatic",
  plugins: [{
    name: "stubs",
    setup: (b) =>
      b.onResolve({ filter: /^(react|react\/jsx-runtime|@getpaseo\/plugin\/client(\/ui)?|@tanstack\/react-query|\.\/images|\.\/(poster|live-board|recovery|editing|bar-menu)\.web)$/ }, ({ path }) => ({ path, external: true })),
  }],
});

// The chat box of the artifact's only chat.
function chatBox(...items: Props[]) {
  const box = {
    items,
    running: false,
    client: {
      useAgents: () => [{ id: "chat" }],
      useAgent: (_: string, pick: (agent: Props) => unknown) => pick({ status: box.running ? "running" : "idle" }),
      useComposers: () => [{
        attachments: box.items.map((item) => ({ sourceId: "artifact-feedback", item })),
        addAttachment: ({ item }: Props) => void (box.items = [...box.items, item]),
        removeAttachment: ({ itemId }: Props) => void (box.items = box.items.filter((i) => i.id !== itemId)),
        focus: async () => {},
      }],
    },
  };
  return box;
}
const appError = (board: string) =>
  failureAttachment("e", "Plan", "k", board + ".tsx", { board, sourceRevision: "1", message: "rows.sum is not a function" });

// The real Canvas and playback, showing one running board in full Preview. `settle` ends the wait
// for the change that board just made. With `mixed` screens, the design holds Apps too.
function preview(t: TestContext, history = ["week"], mixed?: Props[], chat?: ReturnType<typeof chatBox>, more: Props = {}) {
  const board = (id: string) => ({ id, title: id, mode: "interactive", x: 0, y: 0, width: 800, height: 600, html: `<p>${id}</p>`, error: null, sourceRevision: "1" });
  let boards: Props[] = mixed?.map((b) => ({ ...board(b.id), ...b })) ?? [board("week"), board("month")];
  const waits: (() => void)[] = [];
  const keys = new Set<(event: unknown) => void>();
  let show: (entries: unknown) => void = () => {};
  let remembered: Props = {};
  let canvas: Props = {};
  const props = {
    hostId: "h", workspaceId: "w", fileKey: "k", revision: "1", controls: null, pins: more.pins ?? [], remember: (state: Props) => void (remembered = state), files: { options: [], theme: { colors: {} } },
    initial: { history, editing: more.editing }, theme: { colors: {} },
  };
  const module = { exports: {} as { Apps: unknown; Canvas: unknown } };
  const tree = renderer(() => ({ type: mixed ? module.exports.Apps : module.exports.Canvas, props: { ...props, boards } }));
  const through = ({ children }: Props) => children;
  const modules: Props = {
    react: tree.react,
    "react/jsx-runtime": tree.jsx,
    "@getpaseo/plugin/client": { useRpc: () => async () => {}, useAgent() {}, useComposers: () => [], useWorkspaceLayout() {}, usePaseo() {}, useAgents: () => [], ...chat?.client },
    "@getpaseo/plugin/client/ui": { HtmlFrame: "HtmlFrame", Icon: "Icon" },
    "@tanstack/react-query": { useQuery: () => ({}) },
    "./images": { useImages: (html: string) => html },
    "./poster.web": { usePoster: () => ({ data: null, isFetchedAfterMount: true }), StillImage: "img" },
    "./recovery.web": { FrameGate: through, LiveSlot: through, HoldLoad: ({ children }: Props) => children(() => {}) },
    "./editing.web": { useEditing: (...args: any[]) => (canvas = { opened: args[0].openedPin, reveal: args[6] }, { state: {}, deselect() {}, forget() {} }) },
    "./bar-menu.web": { BarMenu: "BarMenu" },
    "./live-board.web": {
      dataBridge: "",
      useLiveBoard: () => () => ({ instance: "i", receive() {}, settled: () => new Promise<void>((done) => waits.push(done)) }),
    },
  };
  class Resize {
    constructor(private run: (entries: unknown[]) => void) {}
    observe() { this.run([{ contentRect: { width: 1000, height: 800 } }]); }
    disconnect() {}
  }
  class Intersection extends Resize {
    constructor(run: typeof show) { super(() => {}); show = run; }
  }
  const window = {
    addEventListener: (_: string, run: (event: unknown) => void) => keys.add(run),
    removeEventListener: (_: string, run: (event: unknown) => void) => keys.delete(run),
  };
  new Function("module", "require", "window", "document", "ResizeObserver", "IntersectionObserver", "cancelAnimationFrame", outputFiles[0]!.text)(
    module, (name: string) => modules[name], window, { ...window, body: {}, activeElement: {} }, Resize, Intersection, () => {},
  );
  t.after(tree.close);
  const frame = () => tree.find((h) => h.props.testID === "interactive-preview");
  const select = (label: string) => tree.find((h) => h.type === "select" && h.props["aria-label"] === label);
  const button = (label: string) => tree.find((h) => h.type === "button" && h.props["aria-label"] === label)!;
  const act = tree.act;
  const visible = (isIntersecting: boolean) => act(() => show([{ isIntersecting }]));
  tree.redraw();
  visible(true);
  if (!mixed) act(() => frame()!.onLoad());
  Object.assign(focus, { inside: true, taken: 0 });
  return {
    showing: () => /p>(week|month)/.exec(frame()?.html ?? "")?.[1],
    error: () => act(() => frame()!.onError({ type: "script" })),
    update() {
      boards = boards.map((b) => ({ ...b, sourceRevision: "2" }));
      tree.redraw();
    },
    async settle() {
      waits.splice(0).forEach((done) => done());
      await new Promise((done) => setImmediate(done));
      act(() => {});
    },
    ways: {
      Stop: () => act(() => button("Stop").onClick()),
      Canvas: () => act(() => button("Canvas").onClick()),
      Escape: () => act(() => [...keys].forEach((run) => run({ key: "Escape", target: { closest: () => null }, stopPropagation() {}, preventDefault() {} }))),
      "Escape in the page": () => act(() => frame()!.onMessage(/send\(\\"([\da-f-]{36})/.exec(frame()!.html)![1])),
    },
    restart: () => act(() => button("Restart").onClick()),
    back: () => act(() => button("Back").onClick()),
    pick: (value: string) => act(() => tree.find((h) => h.type === "select")!.onChange({ target: { value } })),
    hide: () => visible(false),
    // The App on screen, or "" for the canvas.
    screen: () => select("Screen")!.value,
    open: (id: string) => act(() => select("Screen")!.onChange({ target: { value: id } })),
    remembered: () => remembered,
    canvas: () => canvas,
    choosePin(text: string) {
      act(() => tree.find((h) => h.props["data-art-opener"] === "list")!.onClick());
      act(() => tree.find((h) => h.props.className === "artifacts-pin-row" && h.props.title === text)!.onClick());
    },
    card: () => tree.find((h) => h.props.role === "dialog")?.["aria-label"],
    // The HTML screen in Preview.
    previewed: () => select("Preview screen")?.value,
    press: (element: string) => act(() => tree.find((h) => h.type === "HtmlFrame")!.onMessage({ type: "navigate", board: "home", element })),
    fix: () => tree.find((h) => h.type === "button" && /agent|press Send|Fixing/.test(h.props.children))!,
    says: (text: string) => !!tree.find((h) => h.props.role === "status" && JSON.stringify(h.props.children).includes(text)),
    act,
    redraw: tree.redraw,
    alert: () => JSON.stringify(tree.find((h) => h.props.role === "alert")?.children),
  };
}
const ways = ["Stop", "Canvas", "Escape", "Escape in the page"] as const;

for (const way of ways) {
  test(`${way} in full Preview waits for a change that was just made`, async (t) => {
    const view = preview(t);
    assert.equal(view.showing(), "week");
    view.ways[way]();
    assert.equal(view.showing(), "week", "the page stays until its change is saved");
    await view.settle();
    assert.equal(view.showing(), undefined);
  });
  test(`a second press, ${way}, leaves full Preview at once`, (t) => {
    for (const first of ways) {
      const view = preview(t);
      view.ways[first]();
      assert.equal(view.showing(), "week", first);
      view.ways[way]();
      assert.equal(view.showing(), undefined, first);
    }
  });
}

test("going to another screen, or hiding the tab, waits too", async (t) => {
  const picked = preview(t);
  picked.pick("month");
  assert.equal(picked.showing(), "week");
  await picked.settle();
  assert.equal(picked.showing(), "month");

  const back = preview(t, ["month", "week"]);
  back.back();
  assert.equal(back.showing(), "week");
  await back.settle();
  assert.equal(back.showing(), "month");

  const hidden = preview(t);
  hidden.pick("month");
  hidden.hide();
  assert.equal(hidden.showing(), "week", "hiding isn't a second press");
  await hidden.settle();
  assert.equal(hidden.showing(), undefined, "a hidden tab starts no other screen");
});

test("hiding the tab during an inline Stop keeps waiting, and a second Stop doesn't", async (t) => {
  const inline = () => {
    const view = preview(t, []);
    assert.equal(view.showing(), "week");
    return view;
  };
  const stopped = inline();
  stopped.ways.Stop();
  stopped.hide();
  assert.equal(stopped.showing(), "week", "hiding isn't a second press");
  await stopped.settle();
  assert.equal(stopped.showing(), undefined);

  const running = inline();
  running.hide();
  assert.equal(running.showing(), "week");
  await running.settle();
  assert.equal(running.showing(), undefined, "hiding a running board stops it");

  const twice = inline();
  twice.ways.Stop();
  twice.ways.Stop();
  assert.equal(twice.showing(), undefined);
});

test("leaving still happens when the page fails or is updated during the wait, and Restart cancels it", async (t) => {
  for (const event of ["error", "update"] as const) {
    const view = preview(t);
    view.ways.Stop();
    assert.equal(view.showing(), "week");
    view[event]();
    assert.equal(view.showing(), undefined, event);
  }
  const view = preview(t);
  view.ways.Stop();
  view.restart();
  await view.settle();
  assert.equal(view.showing(), "week");
});

test("the end of the wait doesn't take focus from another part of the app", async (t) => {
  for (const inside of [true, false]) {
    const view = preview(t);
    view.ways.Stop();
    focus.inside = inside;
    await view.settle();
    assert.equal(view.showing(), undefined);
    assert.equal(focus.taken, inside ? 1 : 0);
  }
});

test("a link in an HTML screen opens the App it names, also a broken one", (t) => {
  const links = ["plan", "sales", "costs", "gone", "torn"].map((to) => ({ element: "to-" + to, to }));
  const app = { mode: "component", html: null, links: [] };
  const view = preview(t, ["home"], [
    { id: "home", mode: undefined, links },
    { id: "plan", mode: undefined, links: [] },
    { id: "torn", mode: undefined, html: null, error: "Missing file", links: [] },
    { ...app, id: "stock" },
    { ...app, id: "sales" },
    { ...app, id: "costs", error: "Syntax error at line 3" },
  ]);
  for (const id of ["sales", "costs"]) {
    view.open("");
    assert.equal(view.previewed(), "home");
    view.press("to-" + id);
    assert.equal(view.screen(), id);
  }
  view.open("");
  for (const id of ["gone", "torn"]) {
    view.press("to-" + id);
    assert.deepEqual([view.screen(), view.previewed()], ["", "home"], id);
    assert.match(view.alert(), /This screen is missing or broken/, id);
  }
  view.press("to-plan");
  assert.deepEqual([view.screen(), view.previewed()], ["", "plan"]);
});

const both = [
  { id: "home", mode: undefined, links: [] },
  { id: "stock", mode: "component", html: null, links: [] },
  { id: "sales", mode: "component", html: null, links: [] },
];
test("choosing a pin of another board opens it there, from an App and from the canvas", (t) => {
  const pin = (n: number, board: string) => ({ pin: n, board, element: "title", u: 0, v: 0, text: "On " + board, generation: 0, missing: false });
  const view = preview(t, [], both, undefined, { pins: [pin(1, "home"), pin(2, "stock"), pin(3, "sales")] });
  assert.equal(view.screen(), "stock");
  view.choosePin("On sales");
  assert.deepEqual([view.screen(), view.card()], ["sales", "Pin 3"]);
  view.choosePin("On home");
  assert.deepEqual([view.screen(), view.canvas().opened], ["", 1]);
  view.act(() => view.canvas().reveal("stock", undefined, "title", 2));
  assert.deepEqual([view.screen(), view.card()], ["stock", "Pin 2"]);
  // Going there by hand opens nothing.
  view.open("sales");
  assert.equal(view.card(), undefined);
});

test("an App keeps a canvas edit that isn't saved yet", (t) => {
  const pending = { phase: "failed", action: { kind: "text", board: "home", element: "title", text: "New" }, message: "Offline" };
  const target = { board: "home", element: "title" };
  const view = preview(t, [], both, undefined, { editing: { pending, target } });
  assert.equal(view.screen(), "stock");
  assert.deepEqual(view.remembered().editing, { pending, target, comment: undefined });
});

// The real Running, as an App or an interactive board, before its imported pictures have arrived.
function starting(t: TestContext, app: boolean) {
  let now = 0;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(performance, "now", () => now);
  let pictures = false;
  let phase = "";
  const module = { exports: {} as { Running: unknown } };
  const tree = renderer(() => ({ type: Host, props: {} }));
  const reports = { message() {}, script() {}, hung() {} };
  function Host() {
    const [current, set] = tree.react.useState("starting");
    phase = current;
    return tree.jsx.jsx(module.exports.Running, {
      page: { html: "<p>week</p>" }, address: {}, theme: { colors: {} }, phase, set, ready() {}, app: app ? reports : undefined,
    });
  }
  const modules: Props = {
    react: tree.react,
    "react/jsx-runtime": tree.jsx,
    "@getpaseo/plugin/client/ui": { HtmlFrame: "HtmlFrame" },
    "./images": { useImages: (html: string) => (pictures ? html : undefined) },
    "./bar-menu.web": { BarMenu: "BarMenu" },
    "./live-board.web": { dataBridge: "", useLiveBoard: () => () => ({ instance: "i", receive() {} }) },
  };
  new Function("module", "require", outputFiles[0]!.text)(module, (name: string) => modules[name] ?? {});
  t.after(tree.close);
  tree.redraw();
  const frame = () => tree.find((h) => h.type === "HtmlFrame");
  return {
    phase: () => phase,
    frame,
    wait: (ms: number) => tree.act(() => { now += ms; t.mock.timers.tick(ms); }),
    // This page is held up itself, so its timers are late.
    freeze: (ms: number) => void (now += ms),
    arrive() {
      pictures = true;
      tree.redraw();
    },
    started: () => tree.act(() => (app ? frame()!.onMessage({ type: "app-started" }) : frame()!.onLoad())),
  };
}

for (const [name, app] of [["an App", true], ["an interactive board", false]] as const) {
  test(`${name} has its whole start limit after slow pictures arrive`, (t) => {
    const view = starting(t, app);
    view.wait(20_000);
    assert.equal(view.phase(), "starting", "loading pictures isn't a slow start");
    assert.equal(view.frame(), undefined);
    view.arrive();
    view.wait(5999);
    assert.equal(view.phase(), "starting");
    view.started();
    assert.equal(view.phase(), "running");
  });
  test(`${name} that doesn't start within the limit is still stopped`, (t) => {
    const view = starting(t, app);
    view.wait(3000);
    view.arrive();
    view.wait(5999);
    assert.equal(view.phase(), "starting");
    view.wait(1);
    assert.equal(view.phase(), "timeout");
  });
  test(`${name} that reports its start after the limit is stopped, also when the timer is late`, (t) => {
    const view = starting(t, app);
    view.wait(3000);
    view.arrive();
    view.freeze(6000);
    view.started();
    assert.equal(view.phase(), "timeout");
  });
}

test("Fix with agent says Attached and Fixing only for this App's own error", (t) => {
  const app = { mode: "component", html: null, links: [], error: "Syntax error at line 3" };
  const label = (item: Props) => {
    const chat = chatBox(item);
    const view = preview(t, [], [{ ...app, id: "sales" }, { ...app, id: "sales 2" }], chat);
    const attached = view.fix().children;
    if (!view.fix().disabled) {
      view.act(() => void view.fix().onClick());
      assert.ok(view.says("already holds an artifact"));
    }
    Object.assign(chat, { items: [], running: true });
    view.redraw();
    return [attached, view.fix().children];
  };
  assert.deepEqual(label(appError("sales")), ["Attached · press Send", "Fixing…"]);
  const pin: Pin = { pin: 1, board: "home", element: "title", u: 0, v: 0, text: "Shorter", generation: 0 };
  for (const other of [attachment("p", "Plan", "k", [pin]), appError("sales 2")])
    assert.deepEqual(label(other), ["Fix with agent", "Fix with agent"], other.title);
});

// The real pins and Ask of a canvas, with one unsent pin, over a chat box.
function pinning(t: TestContext, chat: ReturnType<typeof chatBox>, open: Props, comment?: Props) {
  let pins: Props[] = [{ pin: 1, board: "home", element: "title", u: 0, v: 0, text: "Shorter", generation: 0, missing: true }];
  const asked: Props[] = [];
  const module = { exports: {} as { useFeedback: (props: Props, view: Props) => Props } };
  const tree = renderer(() => ({ type: Host, props: {} }));
  const nothing = () => {};
  const rpcs: Props = {
    "artifacts.feedback": async ({ action }: Props) => {
      pins = action.kind === "delete" ? [] : [...pins, { ...action, pin: 2, generation: 0 }];
    },
    "artifacts.ask": async (input: Props) => (asked.push(input), attachment("p" + asked.length, "Plan", "k", pins as Pin[])),
  };
  function Host() {
    const [state, update] = tree.react.useState({ comment });
    const [shown, show] = tree.react.useState(open);
    const { ask, popups } = module.exports.useFeedback(
      {
        owner: "chat", workspaceId: "w", fileKey: "k", revision: "1", theme: { colors: {} }, pins,
        boards: [{ id: "home", html: "<p>home</p>", error: null }], refresh: async () => "2",
      },
      {
        view: { x: 0, y: 0, zoom: 1 }, placed: [], geometry: {}, state, update, saved: nothing, open: shown, show,
        pane: { width: 480, height: 640 }, reveal: nothing, refocus: nothing,
      },
    );
    return [ask, popups(false)];
  }
  const modules: Props = {
    react: tree.react,
    "react/jsx-runtime": tree.jsx,
    "@getpaseo/plugin/client": {
      ...chat.client, usePaseo() {}, useRpc: ({ name }: Props) => rpcs[name], useWorkspaceLayout: () => ({ get: () => ({ panes: [], tabs: [] }) }),
    },
    "@getpaseo/plugin/client/ui": { Icon: "Icon" },
    "@tanstack/react-query": { useQuery: () => ({}) },
  };
  new Function("module", "require", "document", outputFiles[0]!.text)(module, (name: string) => modules[name] ?? {}, { activeElement: {} });
  t.after(tree.close);
  tree.redraw();
  return {
    asked,
    pins: () => pins.map((p) => p.text),
    async press(label: string) {
      tree.act(() => tree.find((h) => h.type === "button" && [h.props["aria-label"], h.props.children].includes(label))!.onClick());
      for (let i = 0; i < 5; i++) {
        await new Promise((done) => setImmediate(done));
        tree.redraw();
      }
    },
    alert: () => JSON.stringify(tree.find((h) => h.props.role === "alert")?.children),
  };
}
const added = { board: "home", element: "fare", u: 0, v: 0, text: "Add tax" };

test("pins and Ask leave an unsent App error in the chat box", async (t) => {
  const error = appError("sales");
  const adding = chatBox(error);
  const add = pinning(t, adding, { kind: "write" }, added);
  await add.press("Add pin");
  assert.deepEqual([add.pins(), add.asked, adding.items], [["Shorter", "Add tax"], [], [error]]);

  const deleting = chatBox(error);
  const remove = pinning(t, deleting, { kind: "pin", pin: 1 });
  await remove.press("Delete pin");
  assert.deepEqual([remove.pins(), remove.asked, deleting.items], [[], [], [error]]);

  const asking = chatBox(error);
  const ask = pinning(t, asking, { kind: "list" });
  await ask.press("Ask · 1");
  // The chat remembers one request, so preparing another would cancel the error's.
  assert.deepEqual([ask.asked, asking.items], [[], [error]]);
  assert.match(ask.alert(), /holds an App’s error.*Send it or remove it there, then Ask again/);
});

test("pins still update and leave with their own attachment", async (t) => {
  const pin: Pin = { pin: 1, board: "home", element: "title", u: 0, v: 0, text: "Shorter", generation: 0 };
  const held = attachment("p", "Plan", "k", [pin]);
  const adding = chatBox(held);
  await pinning(t, adding, { kind: "write" }, added).press("Add pin");
  assert.deepEqual(adding.items.map((i) => i.title), ["Plan · 2 pins"]);
  const deleting = chatBox(held);
  await pinning(t, deleting, { kind: "pin", pin: 1 }).press("Delete pin");
  assert.deepEqual(deleting.items, []);
});
