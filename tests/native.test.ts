import { test } from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { build } from "esbuild";
import { formatSchema } from "../shared/library";

test("client bundle loads, registers and disposes on native without DOM globals", async () => {
  const { outputFiles } = await build({
    entryPoints: ["index.client.tsx"],
    bundle: true,
    write: false,
    format: "cjs",
    platform: "browser",
    jsx: "automatic",
    external: ["react-native", "@getpaseo/plugin/client", "@getpaseo/plugin/client/ui"],
    define: { "process.env.NODE_ENV": '"production"' },
  });
  for (const os of ["ios", "android"]) {
    const module = { exports: {} as { default: (host: unknown) => () => void } };
    const registered = new Set<string>();
    const host = new Proxy(
      {},
      {
        get: (_, method: string) => () => {
          registered.add(method);
          return () => registered.delete(method);
        },
      },
    );
    runInNewContext(outputFiles[0].text, {
      module,
      require(name: string) {
        if (name === "react-native") return { Platform: { OS: os } };
        if (name.startsWith("@getpaseo/plugin/client")) return {};
        throw Error("Unexpected native import: " + name);
      },
    });
    const dispose = module.exports.default(host);
    assert.ok(!registered.has("addComposerItem"));
    assert.ok(!registered.has("addComposerPillItem"));
    assert.ok(registered.has("addScreen"));
    assert.ok(registered.has("addWorkspacePanel"));
    assert.ok(registered.has("addChatFooterItem"));
    assert.ok(registered.has("addAction"));
    assert.ok(registered.has("addKeybinding"));
    assert.ok(registered.has("addSettingsScreen"));
    assert.equal(registered.size, 7);
    dispose();
    assert.equal(registered.size, 0);
  }
});

// Each call to Library evaluates the real JSX with fresh component state.
async function libraryHost(os: "android" | "ios" | "web") {
  const { outputFiles } = await build({
    stdin: {
      contents:
        'export {PhoneComments} from "./client/phone-comments"; export {BoardReader} from "./client/board-reader"; export {BoardView} from "./client/board-view"; export {Chooser} from "./client/chooser"; export {Library} from "./client/library"; export {NewArtifact} from "./client/gallery-create"; export {DocumentEditor} from "./client/document"; export {workspaceOptions} from "./client/destinations"; export {Brief} from "./client/editor"; export {ArchivePreview} from "./client/library-actions";',
      resolveDir: process.cwd(),
    },
    bundle: true,
    write: false,
    format: "cjs",
    platform: "browser",
    jsx: "automatic",
    external: [
      "react",
      "react-native",
      "@tanstack/react-query",
      "@getpaseo/plugin/client",
      "@getpaseo/plugin/client/ui",
    ],
  });
  type Component = (props: Record<string, unknown>) => unknown;
  const module = { exports: {} as Record<string, Component> };
  const actions = new Map<string, () => void>();
  const buttons: { text: string; disabled: boolean; press: () => void }[] = [];
  const frames: Record<string, unknown>[] = [];
  const layouts: ((event: { nativeEvent: { layout: { width: number } } }) => void)[] = [];
  const jsx = (element: string | Component, props: Record<string, unknown>) => {
    if (typeof element === "function") return element(props);
    if (element === "Pressable")
      buttons.push({
        text: JSON.stringify(props.children),
        disabled: !!props.disabled,
        press: props.onPress as () => void,
      });
    if (element === "HtmlFrame") frames.push(props);
    if (element === "ScrollView" && props.horizontal) pages.horizontal = props;
    if (element === "Modal") pages.androidBack = props.onRequestClose;
    if (element === "TextInput" && props.accessibilityLabel === "Comment text") pages.comment = props;
    if (element === "View" && JSON.stringify(props.children)?.includes("HtmlFrame")) {
      pages.frameStyle ??= props.style;
      pages.backing ??= (props.style as { backgroundColor?: string })?.backgroundColor;
    }
    if (props.accessibilityRole === "image") layouts.push(props.onLayout as (typeof layouts)[number]);
    if (typeof props.accessibilityLabel === "string" && typeof props.onPress === "function")
      actions.set(props.accessibilityLabel, props.onPress as () => void);
    // A menu entry.
    if (typeof props.title === "string" && typeof props.onClick === "function")
      actions.set(props.title, props.onClick as () => void);
    return [element, props.accessibilityLabel, props.children ?? props.html];
  };
  const members: { id: string; projectId?: string | null }[] = [{ id: "live" }];
  const queries = new Map<string, string>();
  const refetched: string[] = [];
  const toasts: string[] = [];
  const leaving: (void | (() => void))[] = [];
  const mutations: { onSuccess?: (result: unknown) => void }[] = [];
  const pages: Record<string, unknown> = {
    workspaces: [{ id: "live", label: "Studio" }],

    archive: [
      {
        title: "Ferry",
        type: formatSchema.enum.design,
        edited: 1,
        workspace: "a",
        artifactId: "f",
        name: "Review",
      },
    ],
    document: { key: "packing.md", markdown: "# Packing list", revision: "abc" },
  };
  runInNewContext(outputFiles[0].text, {
    module,
    setTimeout, clearTimeout,
    matchMedia: () => ({ matches: false }),
    require(name: string) {
      switch (name) {
        case "react/jsx-runtime":
          return { jsx, jsxs: jsx, Fragment: "Fragment" };
        case "react":
          return {
            useState: (v: unknown) => [
              v && typeof v === "object" && "width" in v && "height" in v
                ? { width: pages.width ?? 390, height: pages.height ?? 800 } :
              v && typeof v === "object" && "level" in v ? pages.zoom ?? v :
              v === 0 ? (pages.width ?? 390) : v === undefined ? pages.menu : typeof v === "function" ? v() : v,
              (next: unknown) => {
                if (v === 0) pages.width = next;
                if (v === false) pages.toggle = next;
                if (v && typeof v === "object" && "level" in v) pages.zoom = next;
              },
            ],
            useLayoutEffect: (run: () => void | (() => void)) => os === "web" && !pages.menu && leaving.push(run()),
            useCallback: (x: unknown) => x,
            useMemo: (make: () => unknown) => make(),
            useSyncExternalStore: () => "",
            // Tests that render twice set `refs` and reset `slot` before each render.
            useRef: (v: unknown) => {
              const refs = pages.refs as { current: unknown }[] | undefined;
              if (!refs) return { current: v };
              const slot = (pages.slot = ((pages.slot as number) ?? 0) + 1) - 1;
              return (refs[slot] ??= { current: v });
            },
            useId: () => "id",
            // Only the effect that depends on this value.
            useEffect: (run: () => void, on?: unknown[]) => void ((pages.reader || (pages.effect && on?.includes(pages.effect))) && run()),
          };
        case "react-native":
          return {
            Platform: { OS: os },
            AppState: {
              addEventListener: (_: string, change: unknown) => {
                pages.appState = change;
                return { remove() {} };
              },
            },
            View: "View",
            Modal: "Modal",
            KeyboardAvoidingView: "KeyboardAvoidingView",
            useWindowDimensions: () => ({width:390,height:800}),
            Pressable: "Pressable",
            TextInput: "TextInput",
            Text: "Text",
            ScrollView: "ScrollView",
            ActivityIndicator: "ActivityIndicator",
          };
        case "@getpaseo/plugin/client":
          return {
            useRpc: () => {},
            useHosts: () => [{ serverId: "host", status: pages.connection }],
            useSubscription: () => ({ status: "live" }),
            useAgents: ({ where, groupBy }: { where: (a: unknown) => boolean; groupBy?: (a: unknown) => unknown }) => {
              if (!groupBy) return [];
              return (pages.chats = ((pages.agents ?? []) as unknown[]).filter(where).map(groupBy));
            },
            usePaseo: () => {},
            useAgent: (id: string) => (id && pages.chat) || null,
            useWorkspace: (id: string, pick = (w: unknown) => w) => (id && pages.workspace ? pick(pages.workspace) : null),
            useWorkspaces: ({ where }: { where: (w: unknown) => boolean }) => members.filter(where),
            useSettings: () => ({ status: "ready", values: pages.settings ?? {}, save: async () => {} }),
            useActionScope: () => {},
            useActionHandler: () => {},
          };
        case "@getpaseo/plugin/client/ui":
          return {
            Select: "Select", ScrollView: "ScrollView", HtmlFrame: "HtmlFrame", Markdown: "Markdown", Icon: "Icon", Modal: Object.assign(() => {}, { Content: "Content" }),
            useToast: () => ({ show: (text: string) => toasts.push(text) }),
          };
        case "@tanstack/react-query":
          return {
            useQueryClient: () => ({ getMutationCache: () => ({ findAll: () => pages.unfinished ?? [] }), isMutating: () => pages.sending ?? 0 }),
            useMutationState: () => (pages.mutation ? [pages.mutation] : []),
            useMutation: (options: { onSuccess?: (result: unknown) => void }) => {
              mutations.push(options);
              return pages.mutation ?? {};
            },
            useInfiniteQuery: () => ({
              refetch: () => {},
              data: pages.empty ? undefined : {
                pages: [
                  [
                    {
                      id: "live",
                      label: "Studio",
                      items: [
                        {
                          key: "trip",
                          artifactId: "t",
                          edited: 2,
                          type: formatSchema.enum.design,
                          title: "Island",
                        },
                      ],
                    },
                    ...((pages.gone ?? []) as object[]),
                  ],
                ],
              },
            }),
            useQuery: ({ queryKey, enabled }: { queryKey: string[]; enabled?: boolean }) => {
              if (queryKey[2] === "read-only") pages.enabled = enabled;
              queries.set(queryKey[2], JSON.stringify(queryKey));
              return {
                isFetching: !!pages.loading,
                isError: (queryKey[2] === "chooser" && !pages.chooser) || queryKey[2] === pages.failed,
                refetch: () => refetched.push(queryKey[2]),
                error: new Error("Check artifacts/designs for unreadable files, links or invalid design.json files. requestType=plugin.rpc.invoke.request code=handler_error"),
                data: pages[queryKey[2] === "studio" ? "document" : queryKey[2]],
              };
            },
          };
        default:
          throw Error(name);
      }
    },
  });
  const props = {
    host: { id: "host" },
    theme: { colors: {} },
    layout: { compact: true, platform: os },
    workspaceId: "studio",
  };
  return { module, props, members, queries, pages, actions, buttons, refetched, toasts, mutations, leaving, frames, layouts };
}

test("archived sheet cards show cached cells or a placeholder without requesting workbook rows", async () => {
  const { module, props, pages, queries } = await libraryHost("web");
  pages.empty = true;
  const sheet = {
    title: "Forecast", type: formatSchema.enum.spreadsheet, edited: 1,
    workspace: "old", artifactId: "sheet", name: "Studio",
  };
  function render(still?: string[][]) {
    pages.archive = [{ ...sheet, still }];
    const tree = JSON.stringify(module.exports.Library({ ...props, drafts: { sync() {} } }));
    assert.equal(queries.has("archived"), false, "card requested a full archive preview");
    return tree;
  }
  const cached = render([["Pier", "Tickets"], ["North", "72"]]);
  assert.match(cached, /North.*72/);
  assert.doesNotMatch(cached, /No preview/);
  assert.match(render(), /No preview/);
});

test("a failed model refresh keeps Create usable, and missing models offer a retry beside it", async () => {
  const { module, props, pages, buttons, refetched } = await libraryHost("web");
  const registration = {};
  const button = (text: string) => buttons.find((b) => b.text.includes(`"${text}"`));
  function render() {
    buttons.length = 0;
    return JSON.stringify(
      module.exports.NewArtifact({
        ...props, host: "host", compact: true, cards: [], members: [], from: "live",
        draft: "Harbour note", registration,
      }),
    );
  }
  const model = { provider: "claude", id: "small" };
  pages.settings = { model };
  pages.destinations = [{ id: "p", label: "Travel", workspaces: [{ id: "live", label: "Studio" }] }];
  pages.models = [
    { ...model, label: "Small", providerLabel: "Claude", modes: [], thinkingOptions: [], isDefault: true },
  ];
  // Nothing is chosen at first, and Create waits for it.
  assert.match(render(), /Choose a type to create\./);
  assert.equal(button("Create")!.disabled, true);
  button("Document")!.press();
  // The reply was lost, and so was the refresh that followed it.
  pages.mutation = { status: "error", error: new Error("Connection lost") };
  pages.failed = "models";
  render();
  assert.equal(button("Retry")!.disabled, false);
  assert.equal(button("Retry models"), undefined);

  for (const [models, failed, reason] of [
    [undefined, "models", /Couldn’t load models/],
    [[], undefined, /Enable a provider/],
  ] as const) {
    Object.assign(pages, { models, failed, mutation: { status: "error", error: new Error("Connection lost") } });
    render();
    assert.equal(button("Retry")!.disabled, true);
    assert.ok(button("Retry models"), "the failed Create hides the way out");
    pages.mutation = undefined;
    assert.match(render(), reason);
    assert.equal(button("Create")!.disabled, true);
    button("Retry models")!.press();
    assert.equal(refetched.pop(), "models");
  }
});

test("New artifact lists a chat Paseo hasn't loaded since a restart, and hides ones it can't use", async () => {
  const { module, props, pages } = await libraryHost("web");
  const chat = { workspaceId: "live", background: false, status: "idle" };
  pages.agents = [
    { ...chat, id: "loaded" },
    { ...chat, id: "unloaded", status: "closed" },
    { ...chat, id: "busy", status: "running" },
    { ...chat, id: "errored", status: "error" },
    { ...chat, id: "helper", background: true },
    { ...chat, id: "elsewhere", workspaceId: "other" },
  ];
  module.exports.NewArtifact({
    ...props, host: "host", compact: true, cards: [], members: [], from: "live",
    draft: "Harbour note", registration: {},
  });
  assert.deepEqual(Array.from(pages.chats as { key: string }[], (c) => c.key), ["loaded", "unloaded", "busy"]);
});

test("Create keeps its focus while it works and ignores another press", async () => {
  const { module, props, pages, buttons } = await libraryHost("web");
  const registration = {};
  let sent = 0;
  const mutate = () => sent++;
  const model = { provider: "claude", id: "small" };
  Object.assign(pages, {
    settings: { model },
    models: [
      { ...model, label: "Small", providerLabel: "Claude", modes: [], thinkingOptions: [], isDefault: true },
    ],
  });
  function press(text: string) {
    buttons.length = 0;
    module.exports.NewArtifact({
      ...props, host: "host", compact: true, cards: [], members: [], from: "live",
      draft: "Harbour note", registration,
    });
    const button = buttons.find((b) => b.text.includes(`"${text}"`))!;
    assert.equal(button.disabled, false);
    button.press();
    return sent;
  }
  press("Document");
  pages.mutation = { status: "pending", mutate };
  assert.equal(press("Creating…"), 0);
  pages.mutation = { status: "error", error: new Error("Connection lost"), mutate };
  assert.equal(press("Retry"), 1);
  // Two presses can come before the form shows the first.
  pages.sending = 1;
  assert.equal(press("Retry"), 1);
});

test("a created artifact opens its chat, or stays put when it can't or the person left", async () => {
  const { module, props, pages, toasts, mutations, leaving } = await libraryHost("web");
  const went: string[] = [];
  const go = (name: string) => () => went.push(name);
  const created = { workspaceId: "new", agentId: "chat", key: "poster", format: formatSchema.enum.design, brief: "" };
  function finish(known: boolean, left = false) {
    went.length = mutations.length = leaving.length = 0;
    // An empty Library shows the form as its page.
    Object.assign(pages, { empty: true, archive: [] });
    module.exports.Library({
      ...props,
      params: {},
      navigation: { openWorkspace: go("workspace"), openAgent: go("chat") },
      beforeChat: () => {},
      open: go("artifact"),
      drafts: { sync() {}, subscribe() {}, get: () => "", complete: go("draft done") },
    });
    const create = mutations.filter((m) => m.onSuccess && "mutationFn" in m && "onError" in m);
    assert.equal(create.length, 1);
    if (left) for (const leave of leaving) leave?.();
    create[0].onSuccess!({ ...created, known });
    return went.join();
  }
  assert.equal(finish(true), "draft done,workspace,chat,artifact");
  assert.deepEqual(toasts, []);
  assert.equal(finish(false), "draft done");
  assert.match(toasts[0], /Open it from the Library/);
  // Left after Paseo heard of the chat, but before it opened.
  assert.equal(finish(true, true), "draft done");
  assert.equal(toasts.length, 1);
});

test("a Create still working or failed keeps its own draft from any route, until the next one", async () => {
  const { module, props, pages, mutations, buttons } = await libraryHost("web");
  const done: string[] = [];
  function finish(createIn?: string) {
    mutations.length = buttons.length = 0;
    Object.assign(pages, { empty: true, archive: [] });
    module.exports.Library({
      ...props,
      params: { createIn },
      drafts: { sync() {}, subscribe() {}, get: () => "", complete: (_host: string, owner: string) => done.push(owner) },
    });
    mutations.find((m) => "onError" in m)!.onSuccess!({
      workspaceId: "live", agentId: "chat", key: "poster", format: formatSchema.enum.design, brief: "", known: false,
    });
    return done.pop();
  }
  for (const status of ["pending", "error"]) {
    pages.unfinished = [{ state: { status, variables: "studio" } }];
    pages.mutation = { status, error: new Error("offline") };
    for (const route of [undefined, "other"]) {
      assert.equal(finish(route), "studio", `${status} from ${route}`);
      const label = status === "pending" ? "Creating…" : "Retry";
      assert.ok(buttons.some((b) => b.text.includes(`"${label}"`)));
    }
  }
  pages.unfinished = [{ state: { status: "success", variables: "studio" } }];
  pages.mutation = undefined;
  assert.equal(finish("other"), "other");
});

test("this computer reports the workspaces it read, and names the unreadable ones", async () => {
  const { module, props, pages } = await libraryHost("web");
  const reports: { cards: string[]; missing: string[] }[] = [];
  const others = {
    mine: { id: "host", label: "Laptop", live: true }, cards: [], titles: true, quiet: false, refresh() {}, open() {},
    report: (cards: { title: string }[], _seen: number, missing: string[]) =>
      reports.push({ cards: Array.from(cards, (c) => c.title), missing: Array.from(missing) }),
  };
  pages.effect = others.report;
  pages.gone = [{ id: "gone", label: "Gone", items: [], unavailable: true }];
  module.exports.Library({ ...props, others, drafts: { sync() {} } });
  assert.deepEqual(reports, [{ cards: ["Island"], missing: ["gone"] }]);
  reports.length = 0;
  pages.loading = true;
  module.exports.Library({ ...props, others, drafts: { sync() {} } });
  assert.deepEqual(reports, [], "a read that hasn't finished isn't one to remember");
});

test("an empty Starred list says so on every computer, and offers a star only where one can be set", async () => {
  const { module, props, pages, buttons } = await libraryHost("web");
  Object.assign(pages, { empty: true, archive: [] });
  const drafts = { sync() {} };
  const other = { cards: [], titles: true, quiet: false, report() {}, refresh() {}, open() {} };
  const mine = { ...other, mine: { id: "host", label: "Laptop", live: true } };
  const render = (others: object) => {
    buttons.length = 0;
    return JSON.stringify(module.exports.Library({ ...props, others, drafts }));
  };
  assert.match(render(other), /No artifacts here yet/);
  buttons.find((b) => b.text.includes('"Starred"'))!.press();
  assert.match(render(other), /No starred artifacts yet\./);
  assert.doesNotMatch(render(other), /No artifacts here yet|Select a star/);
  assert.match(render(mine), /Select a star in Recent/);
});

test("Quick look survives Library remounts until dismissed or absent from loaded results", async () => {
  const { module, props, pages, actions } = await libraryHost("web");
  const drafts = { sync() {} };
  function mount(host = "host") {
    actions.clear();
    module.exports.Library({ ...props, host: { id: host }, drafts });
    return actions.has("Close quick look");
  }
  assert.equal(mount(), false);
  actions.get("Quick look Island Studio")!();
  assert.equal(mount("other"), false);
  assert.equal(mount(), true);
  actions.get("Next artifact")!();
  const archive = pages.archive;
  pages.loading = true;
  pages.archive = [];
  assert.equal(mount(), false);
  pages.loading = false;
  pages.archive = archive;
  assert.equal(mount(), true);
  actions.get("Close quick look")!();
  assert.equal(mount(), false);
  actions.get("Quick look Ferry Archived · last in Review")!();
  pages.archive = [];
  assert.equal(mount(), false);
  pages.archive = archive;
  assert.equal(mount(), false);

  // No gallery layout event is guaranteed when the last item goes away.
  actions.get("Quick look Island Studio")!();
  Object.assign(pages, { empty: true, width: 0, archive: [], workspaces: [] });
  assert.equal(mount(), false);
  Object.assign(pages, { empty: false, width: 390 });
  assert.equal(mount(), false);
});

test("phone cards and documents expose navigation, never creation or mutation actions", async () => {
  const { module, props, members, queries } = await libraryHost("android");
  const failed = JSON.stringify(module.exports.Chooser(props));
  assert.match(failed, /Couldn’t load.*Check artifacts\/designs for unreadable files.*Retry/);
  assert.doesNotMatch(failed, /requestType|handler_error/);
  const library = JSON.stringify(module.exports.Library({ ...props, drafts: {} }));
  assert.match(library, /Island/);
  assert.match(library, /Ferry/);
  // Archiving from the sidebar leaves the Library mounted. Refetch both
  // lists so a stale editable card cannot mask the read-only snapshot.
  const before = new Map(queries);
  members.pop();
  module.exports.Library({ ...props, drafts: {} });
  for (const list of ["workspaces", "archive"])
    assert.notEqual(queries.get(list), before.get(list), list);
  assert.doesNotMatch(
    library,
    /HtmlFrame|Delete|Continue in|Restore|Create|New artifact|Manage |Quick look|Star Island|Star Ferry/,
  );
  const doc = JSON.stringify(
    module.exports.DocumentEditor({ ...props, name: "packing.md", view: { mode: "preview" } }),
  );
  assert.match(doc, /Packing list/);
  assert.doesNotMatch(doc, /Ask|Save|Edit|Export|Undo|Redo/);
  // Restored tab state must never expose web-only conflict write actions.
  const restored = JSON.stringify(
    module.exports.DocumentEditor({
      ...props,
      name: "packing.md",
      view: { mode: "source", draft: { text: "Local draft", base: "old" } },
    }),
  );
  assert.doesNotMatch(restored, /Keep mine|Take theirs|Local draft|Save|Export/);
  assert.match(restored, /Packing list/);
});

test("a document shows diagrams and SVG as images, or says why not, on the phone", async () => {
  const { module, props, pages, buttons, refetched } = await libraryHost("android");
  const show = (markdown: string) => {
    pages.document = { key: "flow.md", markdown, revision: "abc" };
    return JSON.stringify(module.exports.DocumentEditor({ ...props, name: "flow.md", view: { mode: "preview" } }));
  };
  const diagram = "```mermaid\nflowchart LR\n A --> [\n```";
  pages.picture = { reason: "Artifacts can’t draw this diagram. Error at line 2" };
  assert.match(show("# Flow\n\n" + diagram), /A --> \[.*can’t draw this diagram. Error at line 2/);
  pages.picture = { png: "UE5H", width: 90, height: 40, minWidth: 54, title: "Flow" };
  assert.match(show("Before\n\n" + diagram + "\n\nAfter"), /Before.*Flow.*HtmlFrame.*data:image\/png;base64,UE5H.*After/);
  assert.doesNotMatch(show(diagram), /A -->|can’t draw/);
  // A diagram's labels stay readable, so a wide one scrolls.
  pages.picture = { png: "UE5H", width: 1200, height: 220, minWidth: 960, title: "Plan" };
  assert.match(show(diagram), /min-width:960px/);
  pages.picture = { reason: "Word will show this as code. The pictures before it took too long.", again: true };
  assert.match(show(diagram), /took too long.*Try again/);
  pages.picture = undefined;
  assert.match(show(diagram), /Drawing diagram/);
  // The computer can't be asked. Paseo's own renderer gets the block.
  pages.failed = "picture";
  buttons.length = 0;
  assert.match(show(diagram), /Markdown.*A --> \[.*Couldn’t reach the drawing service\..*Try again/);
  buttons.find((b) => b.text.includes("Try again"))!.press();
  assert.equal(refetched.pop(), "picture");
  pages.loading = true;
  assert.match(show(diagram), /Drawing diagram/);
});

test("a diagram wider than its frame scrolls sideways on the phone, and nothing else does", async () => {
  const { module, props, pages, frames, layouts } = await libraryHost("ios");
  pages.document = { key: "flow.md", markdown: "```mermaid\ngantt\n```", revision: "abc" };
  const show = () => {
    module.exports.DocumentEditor({ ...props, name: "flow.md", view: { mode: "preview" } });
    return frames.at(-1)!.scrollEnabled;
  };
  const picture = { png: "UE5H", width: 1200, height: 220, minWidth: 960, title: "Plan" };
  pages.picture = picture;
  assert.equal(show(), true);
  for (const [width, minWidth, scrolls] of [
    [366, 960, true],
    [959, 960, true],
    // Left to HtmlFrame, which scrolls only a picture taller than its limit.
    [960, 960, undefined],
    [366, 54, undefined],
    // An SVG shrinks to any width.
    [366, 0, undefined],
  ] as const) {
    pages.picture = { ...picture, minWidth };
    layouts.at(-1)!({ nativeEvent: { layout: { width } } });
    assert.equal(show(), scrolls, `${minWidth} in ${width}`);
  }
});

// Paseo 0.22 reports these with a null project and hides them from the plugin's server side.
const loose = { id: "loose", name: "Loose ideas", projectId: null, projectDisplayName: null };

test("the Library lists and counts only workspaces that belong to a project", async () => {
  const { module, props, members, queries } = await libraryHost("web");
  const entries = [loose, { id: "live", name: "Studio", projectId: "ferry", projectDisplayName: "Ferry" }];
  const list = async () => ({ entries, pageInfo: { hasMore: false } });
  const options = (await module.exports.workspaceOptions({ workspaces: { list } })) as { label: string }[];
  assert.deepEqual(Array.from(options, (o) => o.label), ["Ferry / Studio"]);
  members.push(loose);
  module.exports.Library({ ...props, drafts: { sync: () => {} } });
  assert.match(queries.get("workspaces")!, /\["live"\]/);
});

test("the chooser says Last open only of an artifact that was opened", async () => {
  const { module, props, pages } = await libraryHost("web");
  const row = (title: string, openedAt?: number) =>
    ({ type: formatSchema.enum.document, key: title + ".md", title, edited: 1, openedAt });
  const render = (...rows: object[]) => {
    pages.chooser = rows;
    return JSON.stringify(module.exports.Chooser(props));
  };
  const fresh = render(row("Map"), row("Menu"));
  assert.match(fresh, /Map/);
  assert.doesNotMatch(fresh, /Last open/);
  assert.match(render(row("Map", 5), row("Menu", 4)), /"Map · Last open · (?!.*Last open[^"]*"[^"]*Menu)/);
  assert.doesNotMatch(render(row("Map", 5), row("Menu", 4)), /Menu · Last open/);
});

test("Create in a chat never counts its own request as a busy chat", async () => {
  const { module, props, pages, buttons, actions } = await libraryHost("web");
  const busy = /Wait for this chat to finish or choose another\./;
  const registration = {};
  pages.destinations = [{ id: "p", label: "Travel", workspaces: [{ id: "live", label: "Studio" }] }];
  pages.agents = [{ id: "chat", title: "Harbour", workspaceId: "live", background: false, status: "idle" }];
  const render = () => {
    buttons.length = 0;
    return JSON.stringify(
      module.exports.NewArtifact({
        ...props, host: "host", compact: true, cards: [], members: [], from: "live",
        draft: "Harbour note", registration,
      }),
    );
  };
  pages.menu = "chat";
  render();
  actions.get("Harbour")!();
  pages.menu = undefined;
  pages.chat = { id: "chat", status: "idle", provider: "claude" };
  assert.doesNotMatch(render(), busy);
  // Something else started it.
  pages.chat = { id: "chat", status: "running", provider: "claude" };
  assert.match(render(), busy);
  assert.equal(buttons.find((b) => b.text.includes('"Create"'))!.disabled, true);
  pages.mutation = { status: "pending" };
  assert.doesNotMatch(render(), busy);
});

test("a workspace without a project says so once and offers New artifact with nothing chosen", async () => {
  const { module, props, pages, actions, buttons } = await libraryHost("web");
  const registration = {};
  pages.workspace = loose;
  let created = 0;
  const line = /Artifacts needs a project\. Open this in a workspace that belongs to one\./g;
  const chooser = JSON.stringify(module.exports.Chooser({ ...props, create: () => created++ }));
  assert.equal(chooser.match(line)?.length, 1);
  assert.doesNotMatch(chooser, /Couldn’t load|unavailable|Retry/);
  actions.get("New artifact")!();
  assert.equal(created, 1);

  buttons.length = 0;
  const brief = JSON.stringify(
    module.exports.Brief({ ...props, format: "document", draft: "A packing list", agentId: "chat" }),
  );
  assert.equal(brief.match(line)?.length, 1);
  assert.equal(buttons.find((b) => b.text.includes("Create document"))!.disabled, true);

  pages.destinations = [{ id: "ferry", label: "Ferry", workspaces: [{ id: "live", label: "Studio" }] }];
  const draw = () => JSON.stringify(
    module.exports.NewArtifact({ ...props, host: "host", inline: true, registration, cards: [], members: [], from: "loose", draft: "A packing list" }),
  );
  buttons.length = 0;
  draw();
  buttons.find((b) => b.text.includes('"Document"'))!.press();
  const form = draw();
  assert.match(form, /Project, Choose/);
  assert.match(form, /Choose a project and a workspace to create\./);
  assert.match(form, /Workspace, Choose/);
  assert.doesNotMatch(form, /Loose|no longer open/);
});

test("an archived App that never worked says it has no preview on the phone, not a blank page", async () => {
  const { module, props, pages, frames } = await libraryHost("ios");
  const draw = (html: string) => {
    pages.archived = { labels: ["Sales"], capture: { html, width: 1, height: 1, needsFix: true } };
    return JSON.stringify(module.exports.ArchivePreview({ ...props, host: "host", item: { type: formatSchema.enum.design } }));
  };
  assert.match(draw(""), /No saved preview for this archived board/);
  assert.equal(frames.length, 0);
  assert.doesNotMatch(draw("<p>Sales</p>"), /No saved preview/);
  assert.equal(frames.length, 1);
});

test("native board viewing, Quick look, archives and slide export accept the entire deck", async () => {
  const { viewBoard } = await import("../shared/board-view");
  const { inspectVersion } = await import("../shared/quick-look");
  const { inspectArchive } = await import("../shared/library");
  const { exportDeck } = await import("../shared/slide-export");
  const { slideLimit } = await import("../shared/slides");
  assert.ok(viewBoard.input.safeParse({ workspaceId: "w", key: "deck-1", index: 30 }).success);
  for (const schema of [
    viewBoard.input.shape.index,
    inspectVersion.input.shape.board,
    inspectArchive.input.shape.board,
    exportDeck.input.options[1].shape.index,
  ]) {
    assert.ok(schema.safeParse(slideLimit - 1).success);
    assert.ok(!schema.safeParse(slideLimit).success);
  }
});

test("the native reader lets the page scroll inside its own frame", async () => {
  const { module, props, frames } = await libraryHost("android");
  const tree = module.exports.BoardView({
    ...props, boards: ["Coast"], index: 0, page: { deviceWidth: true },
    capture: { width: 817, height: 860, html: "<main>Coast</main>" },
  });
  const frame = frames.at(-1) as Record<string, unknown>;
  assert.equal(frame.scrollEnabled, true);
  assert.equal(frame.fill, true);
  assert.equal(frame.autoHeight, undefined);
  assert.equal(JSON.stringify(frame.csp), '{"resourceDomains":[],"connectDomains":[]}');
  assert.doesNotMatch(String(frame.html), /transform:scale|height:860px|overflow:hidden/);
  assert.doesNotMatch(JSON.stringify(tree), /ScrollView/);
});

test("a new still of the board being read keeps the reading place, and other boards start at the top", async () => {
  const { module, props, pages, frames } = await libraryHost("android");
  pages.refs = [];
  const read = (index: number, html: string) => {
    pages.slot = 0;
    module.exports.BoardView({
      ...props, boards: ["Log", "Map"], index, page: { deviceWidth: true },
      capture: { width: 817, height: 860, html },
    });
    const frame = frames.at(-1) as { html: string; onMessage: (message: unknown) => void };
    return { ...frame, id: Number(/frame:(\d+)/.exec(frame.html)?.[1]) };
  };
  let frame = read(0, "<main>One</main>");
  assert.match(frame.html, /top=0,inner=\[\],/);
  const place = { type: "artifacts-place", frame: frame.id, top: 1500, inner: [[1, 0, 300]] };
  frame.onMessage(place);
  // Only a finite place from the current frame counts.
  for (const bad of [
    { ...place, frame: frame.id + 1, top: 10 }, { ...place, top: "9" }, { ...place, top: -1 },
    { ...place, top: Infinity }, { ...place, type: "other", top: 20 }, null, "1500", 7,
  ]) frame.onMessage(bad);
  frame = read(0, "<main>Two</main>");
  assert.match(frame.html, /top=1500,inner=\[\[1,0,300\]\],/, "an update keeps the place");
  assert.match(frame.html, /<main>Two<\/main>/);
  frame.onMessage({ ...place, frame: frame.id, top: 2400 });
  frame = read(1, "<main>Map</main>");
  assert.match(frame.html, /top=0,inner=\[\],/, "another board opens at the top");
  frame = read(0, "<main>Three</main>");
  assert.match(frame.html, /top=0,inner=\[\],/, "returning to a board opens it at the top");
});

test("only an older phone preview carries its save time and a source-change warning", async () => {
  const { module, props } = await libraryHost("android");
  const saved = new Date("2026-04-01T10:00:00Z");
  const render = (staleSavedAt?: number) => JSON.stringify(module.exports.BoardView({
    ...props, boards: ["Coast"], index: 0, staleSavedAt,
    capture: { width: 817, height: 860, html: "<main>Coast</main>" },
  }));
  assert.doesNotMatch(render(), /page has changed/i);
  const older = render(saved.getTime());
  assert.match(older, /page has changed/i);
  assert.ok(older.includes(saved.toLocaleString()));
});

test("the reader keeps its last page while offline and refreshes on reconnect and foreground", async () => {
  const { module, props, pages, refetched } = await libraryHost("android");
  pages.reader = true;
  pages["read-only"] = {
    labels: ["Coast"], board: "log", interactive: true,
    capture: { width: 817, height: 860, html: "<main>Last capture</main>" },
  };
  const render = () => JSON.stringify(module.exports.BoardReader({
    ...props, hostId: "host", file: "coast",
  }));
  pages.connection = "offline";
  assert.match(render(), /offline/i);
  assert.equal(pages.enabled, false);
  pages.connection = "online";
  pages.failed = "read-only";
  const failed = render();
  assert.equal(pages.enabled, true, "enabling a stale query fetches the latest capture");
  assert.match(failed, /HtmlFrame/);
  assert.match(failed, /couldn.t refresh/i);
  pages.failed = undefined;
  pages.loading = true;
  assert.doesNotMatch(render(), /offline|couldn.t refresh|Checking for updates/i);
  const change = pages.appState as (state: string) => void;
  change("background");
  change("active");
  assert.deepEqual(refetched, ["read-only"]);
});

test("a fixed board retains its own height and the host scrolls it in a short pane", async () => {
  const { module, props, frames } = await libraryHost("android");
  for (const [width, height] of [[1920, 1080], [1000, 1500]]) {
    const tree = module.exports.BoardView({
      ...props, boards: ["Corner"], index: 0,
      capture: { width, height, html: '<p style="position:absolute;bottom:0">Corner</p>' },
    });
    const frame = frames.at(-1) as Record<string, unknown>;
    assert.equal(frame.height, Math.ceil(390 * height / width));
    assert.equal(!!frame.fill, false);
    assert.equal(frame.scrollEnabled, true);
    assert.match(JSON.stringify(tree), /ScrollView/);
  }
});

test("an interactive still without the device-width tag keeps its width, scaled to the pane", async () => {
  for (const [os, scaled] of [["android", /width:1200px!important;zoom:0\.325!important/], ["ios", /content="width=device-width,initial-scale=0\.325,/]] as const) {
    const { module, props, pages, frames } = await libraryHost(os);
    for (const reader of [
      () => module.exports.BoardView({
        ...props, boards: ["Walk"], index: 0, page: { deviceWidth: false },
        capture: { width: 1200, height: 900, html: '<main style="height:3000px">Finish</main>' },
      }),
      () => {
        pages.archived = {
          labels: ["Log"], reader: { page: { deviceWidth: false }, width: 1200, height: 900 },
          capture: { width: 1200, height: 900, html: "<main>Log</main>" },
        };
        module.exports.ArchivePreview({ ...props, item: {} });
      },
    ]) {
      reader();
      const frame = frames.at(-1) as Record<string, unknown>;
      assert.equal(frame.fill, true);
      assert.equal(frame.height, undefined);
      assert.match(String(frame.html), scaled);
    }
  }
});

test("labels, inputs and focusable elements in a phone still ignore taps", async () => {
  const { module, props, frames } = await libraryHost("android");
  module.exports.BoardView({
    ...props, boards: ["Walk"], index: 0, page: { deviceWidth: true },
    capture: { width: 817, height: 860, html: '<div tabindex="0"><label><input></label></div>' },
  });
  assert.match(String((frames.at(-1) as { html: string }).html),
    /a,button,input,select,textarea,summary,label,\[tabindex\],\[contenteditable\],audio,video\{interactivity:inert!important;pointer-events:none!important\}/);
});

test("the phone paints white behind transparent stills in dark mode", async () => {
  const { module, props, pages } = await libraryHost("android");
  module.exports.BoardView({
    ...props, boards: ["Coast"], index: 0, page: { deviceWidth: true },
    capture: { width: 817, height: 860, html: "<main>Transparent</main>" },
  });
  assert.equal(pages.backing, "#fff");
});

test("the screen title replaces a lone board picker and only one notice is shown", async () => {
  const { module, props, pages, frames } = await libraryHost("android");
  pages.width = 800;
  pages.height = 300;
  const render = (boards: string[]) => JSON.stringify(module.exports.BoardView({
    ...props, boards, index: 0, deck: true, refreshNotice: "Offline", staleSavedAt: 800,
    capture: { width: 1600, height: 900, html: "<main>Ferry timings</main>" },
  }));
  const one = render(["Map"]);
  assert.match(one, /Offline/);
  assert.doesNotMatch(one, /"Select"|Next board|changed since/i);
  assert.equal(frames.at(-1)?.height, 300);
  assert.match(render(["Map", "List"]), /Next board/);
});

test("only Comment mode accepts picks, with the same closed frame policy as Preview", async () => {
  for (const os of ["android", "ios"] as const) {
    const { module, props, pages, frames } = await libraryHost(os);
    pages.refs = [];
    const picks: unknown[] = [];
    function render(commenting: boolean) {
      pages.slot = 0;
      module.exports.BoardView({
        ...props, boards: ["Ferry"], index: 0, zoom: true,
        capture: { width: 780, height: 960, html: '<main data-art-id="bay">Coast</main>' },
        comments: commenting ? { board: "map", revision: "v1", pins: [], app: false } : undefined,
        pick: (target: unknown) => picks.push(target),
      });
      const frame = frames.at(-1) as { html: string; csp: unknown; onMessage: (m: unknown) => void };
      assert.equal(JSON.stringify(frame.csp), '{"resourceDomains":[],"connectDomains":[]}');
      return { ...frame, id: Number(/frame:(\d+)/.exec(frame.html)?.[1]) };
    }
    const target = { board: "map", element: "bay", u: 0.5, v: 0.5 };
    const preview = render(false);
    assert.doesNotMatch(preview.html, /type:"pick"/);
    preview.onMessage({ type: "pick", frame: preview.id, target });
    const comment = render(true);
    assert.match(comment.html, /type:"pick"/);
    comment.onMessage({ type: "pick", frame: preview.id, target });
    comment.onMessage({ type: "send", frame: comment.id, target });
    comment.onMessage({ type: "pick", frame: comment.id, target });
    render(false);
    comment.onMessage({ type: "pick", frame: comment.id, target });
    assert.equal(JSON.stringify(picks), JSON.stringify([target]));
  }
});

test("phone slides use a bounded frame and start in landscape without controls", async () => {
  const { module, props, pages, actions, frames } = await libraryHost("ios");
  pages.width = 800;
  pages.height = 300;
  const render = () => module.exports.BoardView({
    ...props, zoom: true, deck: true, boards: ["Map", "Bay"], index: 0,
    capture: { width: 1600, height: 900, html: "<main>Bay</main>" },
    comment: () => {},
  });
  const landscape = JSON.stringify(render());
  assert.doesNotMatch(landscape, /Next board|Comment/);
  assert.match(String(frames.at(-1)?.html), /reader-tap/);
  pages.width = 400;
  pages.height = 800;
  render();
  assert.ok(actions.has("Comment"));
  assert.equal(frames.at(-1)?.height, 225);
});

test("Android Back dismisses the comment sheet and Draft restores the text and target", async () => {
  const { module, props, pages, actions } = await libraryHost("android");
  const initial = { revision: "old", target: { board: "map", element: "bay", u: 0.4, v: 0.6 } };
  let selection: unknown = initial;
  let drafts: unknown[] = [];
  const render = () => module.exports.PhoneComments({
    ...props, selection, drafts, file: "trip",
    select: (next: unknown) => { selection = next; },
    remember: (next: unknown[]) => { drafts = next; },
  });
  render();
  (pages.comment as { onChangeText: (text: string) => void }).onChangeText("New landing");
  (pages.androidBack as () => void)();
  assert.equal(selection, undefined);
  render();
  actions.get("Draft")!();
  render();
  assert.deepEqual(selection, initial);
  assert.equal((pages.comment as { value: string }).value, "New landing");
});

test("cancelled phone drafts stay with their own element and never replace a pin", async () => {
  const { module, props, pages, actions } = await libraryHost("ios");
  const row = (element: string) => ({ revision: "old", target: { board: "map", element, u: 0.4, v: 0.6 } });
  const pin = { pin: 1, board: "map", element: "third", text: "Saved words", generation: 0 };
  let drafts: unknown[] = [];
  function open(selection: unknown) {
    module.exports.PhoneComments({
      ...props, selection, drafts, file: "trip", data: { pins: [pin], board: "map" },
      select: () => {}, remember: (next: unknown[]) => { drafts = next; },
    });
    return pages.comment as { value: string; onChangeText: (text: string) => void };
  }
  open(row("third")).onChangeText("Third row");
  actions.get("Cancel")!();
  const other = open(row("eighth"));
  assert.equal(other.value, "");
  other.onChangeText("Eighth row");
  actions.get("Cancel")!();
  assert.equal(open({ pin: 1, revision: "new" }).value, "Saved words");
  assert.equal(open(row("third")).value, "Third row");
  assert.equal(open(row("eighth")).value, "Eighth row");
});

test("a zoomable Android reader isolates horizontal pans from panel navigation", async () => {
  const { module, props, pages, frames } = await libraryHost("android");
  pages.zoom = { frame: 1, level: 2, left: 190 };
  module.exports.BoardView({
    ...props, boards: ["Map"], index: 0, zoom: true, comment: () => {},
    capture: { width: 780, height: 3600, html: "<main>Ferry map</main>" },
  });
  const pan = pages.horizontal as {
    ref: { current: { scrollTo: (position: { x: number }) => void } };
    children: unknown;
    scrollEnabled: boolean;
    onScrollBeginDrag: () => void;
    onScroll: (event: { nativeEvent: { contentOffset: { x: number } } }) => void;
    onContentSizeChange: (width: number, height: number) => void;
  };
  assert.equal(pan.scrollEnabled, true);
  assert.ok(JSON.stringify(pan.children)?.includes("HtmlFrame"));
  const moves: number[] = [];
  pan.ref.current = { scrollTo: ({ x }) => { moves.push(x); } };
  pan.onContentSizeChange(780, 600);
  const messages: unknown[] = [];
  const frame = frames.at(-1)!;
  (frame.ref as { current: unknown }).current = { postMessage: (value: unknown) => messages.push(value) };
  pan.onScrollBeginDrag();
  pan.onScroll({ nativeEvent: { contentOffset: { x: 105 } } });
  assert.equal(JSON.stringify(messages), JSON.stringify([{ type: "reader-pan", frame: 1, left: 105 }]));
  const scroll = frame.onMessage as (data: unknown) => void;
  scroll({ type: "artifacts-place", frame: 1, top: 0 });
  assert.equal(pages.toggle, undefined, "a horizontal pan must not resize the viewport");
  scroll({ type: "artifacts-place", frame: 1, top: 20, zooming: true });
  assert.equal(pages.toggle, undefined, "anchor corrections must not hide the toolbar");
  scroll({ type: "artifacts-place", frame: 1, top: 30 });
  assert.equal(pages.toggle, true);
  // After a pan the toolbar hiding must not restore the earlier pinch anchor.
  pan.onContentSizeChange(780, 648);
  assert.deepEqual(moves, [190, 105]);
  // A long return swipe still belongs to the same native horizontal track.
  for (const x of [370, 270, 170, 70, 0]) pan.onScroll({ nativeEvent: { contentOffset: { x } } });
  assert.deepEqual(messages.slice(-5).map((m) => (m as { left: number }).left), [370, 270, 170, 70, 0]);
});

test("a landscape page reports taps to restore its toolbar only outside Comment", async () => {
  const { module, props, pages, frames } = await libraryHost("ios");
  pages.width = 780;
  pages.height = 240;
  const render = (comments?: unknown) => module.exports.BoardView({
    ...props, boards: ["Ferry"], index: 0, zoom: true, comments, comment: () => {},
    capture: { width: 780, height: 3600, html: "<main>Ferry</main>" },
  });
  render();
  assert.ok(String(frames.at(-1)?.html).includes("reader-tap"));
  render({ board: "map", pins: [], revision: "first" });
  assert.ok(!String(frames.at(-1)?.html).includes("reader-tap"));
});

test("an Android pinch keeps a full-height cover, portrait layout and the same card", async (t) => {
  // @ts-expect-error Plain JS shared with the QA scripts.
  const { launchChrome } = await import("../scripts/chrome.mjs");
  const browser = await launchChrome().catch((error: Error) => {
    if (/is not found/.test(error.message)) return null;
    throw error;
  });
  if (!browser) return t.skip("needs Google Chrome");
  t.after(() => browser.close());
  const { module, props, pages, frames } = await libraryHost("android");
  const page = await browser.newPage({ viewport: { width: 390, height: 800 }, hasTouch: true });
  const html = `<style>body{margin:0;display:grid}
    @media(min-width:600px){body{grid-template-columns:repeat(3,1fr)}}
    header{height:100vh} @media(orientation:landscape){header{background:red}}
    article{height:120px}body::after{content:"";height:1200px}</style><body><header>Cover</header><article>A</article><article>B</article><article>C</article></body>`;
  function render() {
    pages.frameStyle = undefined;
    module.exports.BoardView({
      ...props, boards: ["Map"], index: 0, zoom: true, page: { deviceWidth: true },
      capture: { width: 817, height: 860, html },
    });
    return pages.frameStyle as { width: number; height: number; transform?: { scale?: number; translateX?: number }[] };
  }
  render();
  const frame = frames.at(-1)!;
  await page.setContent(`<script>
    addEventListener("message",e=>{
      if(e.data.type==="reader-zoom")window.pinch=e.data;
      if(e.data.type==="artifacts-place")window.place=e.data;
    });
  </script>` + frame.html);
  const column = () => page.evaluate("document.querySelectorAll('article')[1].offsetLeft");
  await page.evaluate("scrollTo(0,800)");
  assert.equal(await column(), 0);
  const client = await page.context().newCDPSession(page);
  const touch = (type: "touchStart" | "touchMove" | "touchEnd", r?: number) =>
    client.send("Input.dispatchTouchEvent", { type, touchPoints: r ? [{ x: 195-r, y: 180 }, { x: 195+r, y: 180 }] : [] });
  await touch("touchStart", 50);
  await touch("touchMove", 110);
  await touch("touchEnd");
  await page.waitForFunction("!!window.pinch", null, { timeout: 2000 });
  (frame.onMessage as (message: unknown) => void)(await page.evaluate("window.pinch"));
  await page.waitForFunction("window.place?.top>800", null, { timeout: 2000 });
  assert.equal(await page.evaluate("window.place.zooming"), true);
  const style = render();
  await page.setViewportSize({ width: Math.round(style.width), height: Math.round(style.height) });
  assert.equal(await column(), 0, "the second card must still be below the first");
  // The second card's center started under the fingers at (195, 180).
  const rect = await page.evaluate("document.querySelectorAll('article')[1].getBoundingClientRect().toJSON()");
  const scale = style.transform?.find((t) => t.scale !== undefined)?.scale ?? 1;
  assert.equal(await page.evaluate("matchMedia('(orientation:portrait)').matches"), true);
  assert.equal(await page.evaluate("innerHeight"), 800);
  assert.equal(await page.evaluate("innerWidth"), 390);
  assert.equal(scale, 1, "text must be scaled by the browser, not stretched by the native view");
  const { left } = pages.zoom as { left: number };
  assert.equal(Math.round(rect.width), 858);
  assert.equal(Math.round(rect.left + rect.width / 2), 195);
  assert.equal(Math.round(left), -rect.left);
  assert.equal(Math.round(rect.top + rect.height / 2), 180);
});

test("entering Comment after a sideways pan keeps the Android scroll track at the last swipe", async () => {
  const { module, props, pages, frames } = await libraryHost("android");
  pages.refs = [];
  pages.zoom = { frame: 1, level: 2, left: 190 };
  function render(commenting: boolean) {
    pages.slot = 0;
    module.exports.BoardView({
      ...props, boards: ["Map"], index: 0, zoom: true,
      capture: { width: 780, height: 3600, html: "<main>Ferry map</main>" },
      comments: commenting ? { board: "map", revision: "v1", pins: [], app: false } : undefined,
    });
    return pages.horizontal as {
      scrollEnabled: boolean;
      onContentSizeChange: (width: number, height: number) => void;
      onScrollBeginDrag: () => void;
      onMomentumScrollEnd: () => void;
      onScroll: (event: { nativeEvent: { contentOffset: { x: number } } }) => void;
      ref: { current: { scrollTo: (position: { x: number }) => void } };
    };
  }
  const preview = render(false);
  const moves: number[] = [];
  preview.ref.current = { scrollTo: ({ x }) => moves.push(x) };
  preview.onContentSizeChange(780, 600);
  const messages: unknown[] = [];
  (frames.at(-1)!.ref as { current: unknown }).current = { postMessage: (value: unknown) => messages.push(value) };
  preview.onScrollBeginDrag();
  preview.onScroll({ nativeEvent: { contentOffset: { x: 295 } } });
  preview.onMomentumScrollEnd();
  const report = frames.at(-1)!.onMessage as (data: unknown) => void;
  report({ type: "artifacts-place", frame: 1, top: 1400, zoom: { level: 2, left: 295 } });
  // Releasing focus when the sheet closes can report zero without a drag.
  preview.onScroll({ nativeEvent: { contentOffset: { x: 0 } } });
  assert.deepEqual(messages.map(m => (m as { left: number }).left), [295]);
  const comment = render(true);
  assert.equal(comment.scrollEnabled, true, "do not collapse the track while the comment frame loads");
  comment.onContentSizeChange(780, 550);
  assert.deepEqual(moves, [190, 295]);
});
