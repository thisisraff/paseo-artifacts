import { test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import { build } from "esbuild";
import { begin, navigationTokens, presentationKeys, step } from "../client/present";

test("Present begins on the selected slide, stays in bounds and supports direct jumps", () => {
  const selected = begin(5, 2);
  assert.equal(selected.index, 2);
  let cursor = step(selected, "ArrowRight");
  assert.equal(cursor.index, 3);
  cursor = step(cursor, " ");
  assert.equal(cursor.index, 4);
  assert.equal(step(cursor, "PageDown").index, 4);
  assert.equal(step(cursor, "click").index, 4);
  assert.equal(step(cursor, "PageUp").index, 3);
  cursor = step(cursor, "Home");
  assert.equal(cursor.index, 0);
  assert.equal(step(cursor, "ArrowLeft").index, 0);
  assert.equal(step(cursor, "PageUp").index, 0);
  assert.equal(step(cursor, "PageDown").index, 1);
  assert.equal(step(cursor, "click").index, 1);
  assert.equal(step(cursor, "End").index, 4);
  assert.equal(step(step(cursor, "End"), "ArrowLeft").index, 3);
  assert.equal(step(begin(1, 0), "ArrowRight").index, 0);
});

test("Escape restores the starting selection and ignores late slide events", () => {
  const start = begin(5, 2);
  const exit = step(step(start, "End"), "Escape");
  assert.equal(exit.active, false);
  assert.equal(exit.index, 2);
  assert.deepEqual(step(exit, "click"), exit);
});

test("only the current frame’s navigation tokens can step or exit Present", () => {
  const old = navigationTokens();
  const frame = navigationTokens();
  for (const key of [...presentationKeys, "click"]) {
    assert.equal(frame.receive(key), undefined);
    assert.equal(frame.receive(old.tokens[key]), undefined);
    assert.equal(frame.receive(frame.tokens[key]), key);
  }
  assert.equal(frame.receive({ type: "artifact-poster" }), undefined);
  assert.equal(frame.receive(undefined), undefined);
});

type Props = Record<string, any>;

// Present without a browser: just enough of React to keep state and memos by place and key.
// Effects don't run, and the frame is a stub that hands over its props.
async function present(
  host: { call: (input: Props) => Promise<unknown>; save: (still: Props) => Promise<unknown> },
  slides = ["<script>boardData.list()</script>"],
) {
  const { outputFiles } = await build({
    entryPoints: ["client/presentation.web.tsx"],
    bundle: true,
    write: false,
    format: "cjs",
    platform: "browser",
    jsx: "automatic",
    external: [
      "react", "react-native", "@tanstack/react-query", "@getpaseo/plugin/client", "@getpaseo/plugin/client/ui",
      "./board-view", "./recovery.web", "./poster.web",
    ],
  });
  let slots = new Map<string, any[]>();
  let mounted = new Map<string, any[]>();
  let current: any[] = [];
  let at = 0;
  const slot = (make: () => unknown) => {
    if (at === current.length) current.push(make());
    return current[at++];
  };
  const remember = (make: () => unknown, deps: unknown[]) => {
    const memo = slot(() => ({}));
    if (!memo.deps || deps.some((dep, i) => !Object.is(dep, memo.deps[i]))) Object.assign(memo, { deps, value: make() });
    return memo.value;
  };
  const useReducer = (reduce: (state: unknown, action: unknown) => unknown, first: unknown) => {
    const state = slot(() => ({ value: first }));
    return [state.value, (action?: unknown) => void (state.value = reduce(state.value, action))];
  };
  const jsx = (type: unknown, props: Props, key?: string) => ({ type, props, key });
  const BoardView = () => null;
  let found: { type: unknown; props: Props }[] = [];
  const draw = (node: any, path: string): void => {
    if (Array.isArray(node)) return node.forEach((child, i) => draw(child, `${path}/${i}`));
    if (!node?.props) return;
    const place = `${path}/${node.type.name ?? node.type}:${node.key ?? ""}`;
    found.push(node);
    if (typeof node.type !== "function") return draw(node.props.children, place);
    current = slots.get(place) ?? [];
    mounted.set(place, current);
    at = 0;
    draw(node.type(node.props), place);
  };
  const Pass = ({ children }: Props) => (typeof children === "function" ? children(() => {}) : children);
  const client = { invalidateQueries() {} };
  const module = { exports: {} as { usePresentation: (props: Props, at: number, style: Props) => Props } };
  runInNewContext(outputFiles[0].text, {
    module, crypto, setTimeout, URL, TextEncoder,
    require: (name: string) =>
      ({
        "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: Pass },
        react: {
          useMemo: remember,
          useReducer,
          useCallback: (run: unknown, deps: unknown[]) => remember(() => run, deps),
          useRef: (value: unknown) => slot(() => ({ current: value })),
          useState: (value: unknown) => useReducer((_, next) => next, value),
          useEffect() {},
          useLayoutEffect() {},
        },
        "@tanstack/react-query": { useQueryClient: () => client },
        "@getpaseo/plugin/client": {
          useRpc: ({ name }: Props) => (name === "artifacts.poster.save" ? host.save : host.call),
        },
        "./board-view": { BoardView },
        "./recovery.web": { HoldLoad: Pass, LiveSlot: Pass },
        "./poster.web": {},
      })[name] ?? {},
  });
  const boards = slides.map((html, i) => ({
    id: `slide-${i}`, mode: "interactive", html, error: null, sourceRevision: "1", width: 320, height: 180,
  }));
  const props = { hostId: "h", workspaceId: "w", fileKey: "f", boards };
  const Root = () => {
    const { action, presentation } = module.exports.usePresentation(props, 0, {});
    return [action, presentation];
  };
  const render = () => {
    found = [];
    mounted = new Map();
    draw(jsx(Root, {}), "");
    slots = mounted;
  };
  return {
    press(label: string) {
      render();
      const button = found.find(({ type, props: { children } }) => type === "button" && children === label);
      assert.ok(button, label);
      button.props.onClick({ stopPropagation() {} });
    },
    label() {
      render();
      return found.find(({ props }) => props.role === "region")!.props["aria-label"];
    },
    frame() {
      render();
      const view = found.find(({ type }) => type === BoardView)!.props;
      // Only a page that uses boardData gets one.
      const instance = /instance:\\"([\w-]+)/.exec(view.slide.html)?.[1];
      const replies: any[] = [];
      return {
        instance,
        replies,
        // What the injected listeners post for a key or click inside the page.
        navigate: (key: string) =>
          view.onMessage(new RegExp(`\\\\"${key}\\\\":\\\\"([\\w-]+)`).exec(view.slide.html)![1], () => {}),
        status: view.onStatus as (status: string) => void,
        send: (message: Props) => view.onMessage(message, (reply: unknown) => replies.push(reply)),
        capture: (html: string, seen: number) =>
          view.onMessage({ type: "artifact-poster", instance, seen, width: 320, height: 180, html }, () => {}),
      };
    },
  };
}

test("Retry on a stopped slide starts a new run, whose still is saved after the last run's write failed", async () => {
  const saved: string[] = [];
  const show = await present({
    call: async ({ request }) => {
      if (request.op === "set") throw new Error("Connection lost");
      return { value: "[]", before: "a", after: "a" };
    },
    save: async ({ html }) => saved.push(html),
  });
  show.press("Present");
  const first = show.frame();
  first.status("ready");
  first.send({ type: "artifact-data", id: 1, op: "set", key: "k", value: "1" });
  await sleep(20);
  assert.match(first.replies[0]?.error, /Saved data isn’t available/);
  first.status("failed");

  show.press("Retry");
  const second = show.frame();
  second.status("ready");
  second.capture("<p>Second run</p>", 0);
  await sleep(20);
  assert.deepEqual(saved, ["<p>Second run</p>"]);
  assert.notEqual(second.instance, first.instance);
});

const data = "<script>boardData.list()</script>";
const plain = "<p>Plain</p>";
const write = { type: "artifact-data", id: 1, op: "set", key: "k", value: "1" };
const working = (saved: string[] = []) => ({
  call: async () => ({ value: "null", before: "a", after: "b" }),
  save: async ({ html }: Props) => saved.push(html),
});

test("a press that advances and saves data keeps its still, and repeated presses move one slide", async () => {
  const saved: string[] = [];
  const show = await present(working(saved), [data, plain, plain, plain]);
  show.press("Present");
  const frame = show.frame();
  frame.status("ready");
  // The page's own click handler runs after the injected one, so its write arrives second.
  frame.navigate("click");
  frame.send(write);
  frame.navigate("click");
  await sleep(60);
  frame.navigate("ArrowRight");
  assert.equal(show.label(), "Slide 1 of 4");
  frame.capture("<p>Done</p>", 1);
  await sleep(100);
  assert.deepEqual(saved, ["<p>Done</p>"]);
  assert.equal(show.label(), "Slide 2 of 4");
});

test("a press that advances waits for a slow read and the write that follows it", async () => {
  const saved: string[] = [];
  const ops: string[] = [];
  const show = await present({
    ...working(saved),
    call: async ({ request }) => {
      ops.push(request.op);
      if (request.op === "set") return { value: "null", before: "a", after: "b" };
      await sleep(80);
      // The page saves as soon as it has the answer, if it's still open.
      setTimeout(() => show.label() === "Slide 1 of 2" && frame.send({ ...write, id: 2 }), 5);
      return { value: "1", before: "a", after: "a" };
    },
  }, [data, plain]);
  show.press("Present");
  const frame = show.frame();
  frame.status("ready");
  frame.navigate("click");
  frame.send({ type: "artifact-data", id: 1, op: "get", key: "k" });
  await sleep(150);
  assert.deepEqual(ops, ["get", "set"]);
  assert.equal(show.label(), "Slide 1 of 2");
  frame.capture("<p>Done</p>", 2);
  await sleep(100);
  assert.deepEqual(saved, ["<p>Done</p>"]);
  assert.equal(show.label(), "Slide 2 of 2");
});

test("Escape during a wait still exits, whatever is pressed before or after it", async () => {
  const show = await present(working(), [plain, data, plain]);
  show.press("Present");
  show.frame().status("ready");
  show.frame().navigate("click");
  assert.equal(show.label(), "Slide 2 of 3", "a slide without saved data moves at once");
  const frame = show.frame();
  frame.status("ready");
  frame.send(write);
  for (const key of ["ArrowRight", "Escape", "ArrowRight"]) frame.navigate(key);
  await sleep(20);
  frame.capture("<p>Done</p>", 1);
  await sleep(100);
  assert.equal(show.label(), "Slide 1 of 3", "back on the slide it started from");
  show.frame().navigate("ArrowRight");
  await sleep(60);
  assert.equal(show.label(), "Slide 1 of 3", "and no longer active");
});

test("a slide that isn't running moves at once, and a wait it interrupts doesn't move again", async () => {
  const show = await present(working(), [data, data, plain, plain]);
  show.press("Present");
  show.frame().navigate("ArrowRight");
  assert.equal(show.label(), "Slide 2 of 4", "not started yet");
  const frame = show.frame();
  frame.status("ready");
  frame.navigate("ArrowRight");
  frame.status("failed");
  frame.navigate("ArrowRight");
  assert.equal(show.label(), "Slide 3 of 4");
  await sleep(100);
  assert.equal(show.label(), "Slide 3 of 4");
});
