import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
// @ts-expect-error Plain JS shared with the QA scripts.
import { launchChrome } from "../scripts/chrome.mjs";

// Enough of React to draw a tree to text in one pass. As in React without an error boundary, one
// component that throws takes down everything drawn with it.
const react = `
  let slots = [], at = 0;
  export const start = () => { at = 0; };
  const slot = (make) => (at in slots || (slots[at] = make()), slots[at++]);
  export const useMemo = (make) => make();
  export const useCallback = (f) => f;
  export const useRef = (current) => ({ current });
  export const useReducer = (_, value) => [value, () => {}];
  export const useState = (value) => { const s = slot(() => ({ value })); return [s.value, (next) => { s.value = next; }]; };
  export const useSyncExternalStore = (_, read) => read();
  export const useEffect = () => {};
  export const useLayoutEffect = () => {};
  export const Fragment = ({ children }) => children;
  export const jsx = (type, props) => ({ type, props });
  export const jsxs = jsx;
  export function draw(node) {
    if (node == null || typeof node === "boolean") return "";
    if (Array.isArray(node)) return node.map(draw).join("");
    if (typeof node !== "object") return String(node);
    if (typeof node.type === "function") return draw(node.type(node.props));
    return node.type === "img" ? "[picture]" : draw(node.props.children);
  }`;
const stubs: Record<string, string> = {
  react,
  "react/jsx-runtime": `export * from "react"`,
  "@tanstack/react-query": `export const useQuery = ({ queryKey }) => ({ data: window.saved[queryKey[3]?.board], isFetchedAfterMount: true }), useQueryClient = () => ({});`,
  "@getpaseo/plugin/client": `
    export const useSubscription = () => ({ status: "ready" });
    export const useRpc = () => async (input) => window.sent.push(input.action) && { status: "ready", ticket: "t" };`,
  "@getpaseo/plugin/client/ui": `export const HtmlFrame = () => null, Icon = () => null;`,
  "./copy-path": `export const useCopyPath = () => ({});`,
};
// encodeURIComponent refuses half a surrogate pair, so making this page's still throws.
const script = `
  import { start, draw, jsx } from "react";
  import { Poster } from "./client/poster.web";
  import { useDeckExport } from "./client/slide-export.web";
  const page = (text) => ({ html: "<html><body>" + text + "</body></html>", width: 320, height: 180 });
  export function cards() {
    window.saved = { one: page("One"), bad: page("\\ud800"), two: page("Two") };
    return ["one", "bad", "two", "none"].map((board) => jsx("div", { children:
      [board, ": ", jsx(Poster, { address: { hostId: "h", board }, height: 90, children: "No preview" }), "; "] }));
  }
  export const library = () => draw(cards());
  export async function exported() {
    window.sent = [];
    const boards = [page("One"), page("\\ud800")].map((p, i) => ({ ...p, id: "s" + i }));
    const show = () => { start(); return useDeckExport({ button: {}, studio: { boards, theme: { colors: {} } } }); };
    show().item.press();
    while (!show().notice || show().item.disabled) await new Promise((done) => setTimeout(done, 5));
    return draw(show().notice) + " / " + window.sent.join();
  }`;

test("a page whose still can't be made shows as missing, beside the others, and is named by Export", async (t) => {
  const { outputFiles } = await build({
    stdin: { contents: script, resolveDir: process.cwd() },
    bundle: true, write: false, format: "iife", globalName: "screens", jsx: "automatic",
    plugins: [{
      name: "stubs",
      setup(b) {
        b.onResolve({ filter: /.*/ }, ({ path }) => (path in stubs ? { path, namespace: "stub" } : undefined));
        b.onLoad({ filter: /.*/, namespace: "stub" }, ({ path }) => ({ contents: stubs[path], resolveDir: process.cwd() }));
      },
    }],
  });
  const browser = await launchChrome().catch((error: Error) => {
    if (/is not found/.test(error.message)) return null;
    throw error;
  });
  if (!browser) return t.skip("needs Google Chrome");
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.addScriptTag({ content: outputFiles[0]!.text });
  assert.equal(
    await page.evaluate("screens.exported()"),
    "Couldn’t render slide 2. Check the slide and retry.Retry export / start,part,cancel",
  );
  assert.equal(
    await page.evaluate("screens.library()"),
    "one: [picture]; bad: No preview; two: [picture]; none: No preview; ",
  );
});
