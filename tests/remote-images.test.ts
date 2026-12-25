import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";

const stubs: Record<string, string> = {
  react: `
    export const useMemo = (make) => make();
    export const useRef = (current) => ({ current });
    export const useReducer = (_, value) => [value, () => {}];
    export const useState = (value) => [value, () => {}];
    export const useLayoutEffect = () => {};`,
  "react/jsx-runtime": `
    export const Fragment = ({ children }) => children;
    export const jsx = (type, props) => ({ type, props });
    export const jsxs = jsx;`,
  // One cache by key for the whole window. A failed read has no data.
  "@tanstack/react-query": `
    const cache = new Map();
    export const useQuery = ({ queryKey, queryFn, enabled = true }) => {
      const key = JSON.stringify(queryKey);
      if (enabled && !cache.has(key)) {
        cache.set(key, { isLoading: true });
        queryFn().then((data) => cache.set(key, { data }), () => cache.set(key, {}));
      }
      return cache.get(key) ?? { isLoading: false };
    };`,
  // The computer whose Library is open. It has none of these pictures.
  "@getpaseo/plugin/client": `
    export const asked = [];
    export const useRpc = () => async (input) => (asked.push(input.image), null);
    export const useSubscription = () => ({ status: "ready" });
    export const useAgents = () => {}, usePaseo = useAgents, useWorkspace = useAgents;`,
  // Needs a browser. The page itself is what these tests look at.
  "./still.web": `export const still = ({ html }) => html;`,
};
const script = `
  import { jsx } from "react/jsx-runtime";
  import { asked } from "@getpaseo/plugin/client";
  import { copies, share } from "./client/copies";
  import { RemotePoster } from "./client/remote-poster.web";
  import { StillImage } from "./client/poster.web";
  export { asked, copies, share };
  function draw(node) {
    if (node == null || typeof node === "boolean") return "";
    if (Array.isArray(node)) return node.map(draw).join("");
    if (typeof node !== "object") return String(node);
    if (typeof node.type === "function") return draw(node.type(node.props));
    return node.type === "img" ? node.props.src : draw(node.props.children);
  }
  async function settled(node) {
    for (let i = 0; i < 5; i++) { draw(node); await new Promise((resolve) => setTimeout(resolve, 5)); }
    return draw(node);
  }
  export const own = (capture) => settled(jsx(StillImage, { capture, height: 90, children: "No preview" }));
  export const card = (id) => settled(jsx(RemotePoster, { height: 90, children: "No preview", item: {
    id: "w1", key: "plan", poster: "cover", edited: 1,
    computer: { id, label: id, live: true, poster: copies().get(id).poster },
  } }));`;

type Input = { image: string; offset: number };
type Screens = {
  asked: string[];
  copies(): Map<string, unknown>;
  share(client: object, open: () => void): () => void;
  own(capture: object): Promise<string>;
  card(id: string): Promise<string>;
};
const { outputFiles } = await build({
  stdin: { contents: script, resolveDir: process.cwd() },
  bundle: true, write: false, format: "esm", platform: "node", jsx: "automatic",
  plugins: [{
    name: "stubs",
    setup(b) {
      b.onResolve({ filter: /.*/ }, ({ path }) => (path in stubs ? { path, namespace: "stub" } : undefined));
      b.onLoad({ filter: /.*/, namespace: "stub" }, ({ path }) => ({ contents: stubs[path], resolveDir: process.cwd() }));
    },
  }],
});
const screens = (await import(
  "data:text/javascript;base64," + Buffer.from(outputFiles[0]!.contents).toString("base64")
)) as Screens;

const ref = (letter: string) => "artifact-image:" + letter.repeat(64) + ".png";
const page = (image: string) => ({ html: `<html><body><img src="${image}"></body></html>`, width: 320, height: 180 });
const parts: Record<number, object> = { 0: { data: "AAAA", next: 3 }, 3: { data: "BBBB" } };

// Another computer's copy, whose server answers for its own pictures.
async function join(serverId: string, shown: string, image: (input: Input) => object | null) {
  const leave = screens.share({
    paseo: { hosts: { list: async () => ({ self: { serverId }, hosts: [] }) } },
    rpc: async ({ name }: { name: string }, input: Input) => (name === "artifacts.poster" ? page(shown) : image(input)),
  }, () => {});
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(screens.copies().has(serverId));
  return leave;
}

test("a card from another computer shows its imported picture, read from that computer", async (t) => {
  const plan = ref("a");
  // This computer has already looked for the same picture and doesn't have it.
  assert.ok((await screens.own(page(plan))).includes(`src="${plan}"`));
  screens.asked.length = 0;
  t.after(await join("srv_b", plan, ({ image, offset }) => (image === plan ? parts[offset]! : null)));
  assert.ok((await screens.card("srv_b")).includes(`src="data:image/png;artifact=${"a".repeat(64)}.png;base64,AAAABBBB"`));
  assert.deepEqual(screens.asked, [], "the open Library's computer isn't asked for another's picture");
});

test("a card still shows when its computer can't send pictures", async (t) => {
  const [failed, old] = [ref("b"), ref("c")];
  // Its server is older than its client, or the read failed.
  t.after(await join("srv_c", failed, () => { throw Error("Unknown RPC artifacts.image"); }));
  assert.ok((await screens.card("srv_c")).includes(`src="${failed}"`));
  // Its whole copy is older, so its entry has no picture reader.
  const room = (globalThis as unknown as Record<symbol, { entries: Set<unknown> }>)[Symbol.for("paseo-artifacts.library")]!;
  const older = { v1: { serverId: "srv_d", cards: async () => ({ cards: [] }), open() {}, poster: async () => page(old) } };
  room.entries.add(older);
  t.after(() => room.entries.delete(older));
  assert.ok((await screens.card("srv_d")).includes(`src="${old}"`));
  assert.deepEqual(screens.asked, [], "the open Library's computer isn't asked instead");
});
