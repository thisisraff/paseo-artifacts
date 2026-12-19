import { test } from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { build } from "esbuild";

// One open menu with 36 px rows, without a browser: just enough DOM for the highlight.
async function openMenu(labels: string[], selected: string) {
  const { outputFiles } = await build({
    entryPoints: ["client/menu.web.tsx"],
    bundle: true,
    write: false,
    format: "cjs",
    platform: "browser",
    jsx: "automatic",
    external: ["react", "react-native", "@getpaseo/plugin/client/ui"],
  });
  type Props = Record<string, any>;
  const rows: Props[] = [];
  let focused: Props | undefined;
  const focus = (el: Props) => {
    focused?.props?.onBlur?.({ currentTarget: focused });
    focused = el;
    el.props?.onFocus?.({ currentTarget: el });
  };
  let list: Props = {};
  const node = (props: Props) => {
    const el: Props = {
      props,
      id: props.id,
      ariaChecked: String(props["aria-checked"]),
      style: { ...props.style, setProperty: (name: string, value: string) => (el.style[name] = value) },
      focus: () => focus(el),
      closest: () => el,
      contains: () => true,
      querySelectorAll: () => rows,
      scrollIntoView() {},
      setAttribute() {},
      removeAttribute() {},
    };
    return el;
  };
  const jsx = (type: unknown, props: Props) => {
    if (type !== "div") return;
    const el = node(props);
    if ("data-menu-entry" in props) rows.push(el);
    if (props.role === "menu") list = el;
    if (props.ref) props.ref.current = el;
  };
  const effects: (() => void)[] = [];
  const module = { exports: {} as { Menu: (props: Props) => void } };
  runInNewContext(outputFiles[0].text, {
    module,
    document: { elementFromPoint: (_: number, y: number) => rows[Math.floor(y / 36)] },
    require: (name: string) =>
      ({
        "react/jsx-runtime": { jsx, jsxs: jsx },
        react: {
          useId: () => "menu",
          useRef: (current: unknown) => ({ current }),
          useState: (value: unknown) => [value, () => {}],
          useLayoutEffect: (run: () => void) => effects.push(run),
        },
        "react-native": { Text: "Text" },
        "@getpaseo/plugin/client/ui": { Icon: "Icon" },
      })[name],
  });
  const colors = { foreground: "#eee", foregroundMuted: "#999", border: "#333", surface0: "#111", surface1: "#1e2120", surface2: "#272a29" };
  module.exports.Menu({
    anchor: {},
    title: "Model",
    compact: true,
    theme: { colors },
    sections: [{ items: labels.map((key) => ({ key, label: key, selected: key === selected, press() {} })) }],
    close() {},
  });
  effects.forEach((run) => run());
  return {
    move(y: number) {
      const event = { clientX: 60, clientY: y, movementX: 0, movementY: 2 };
      const row = rows[Math.floor(y / 36)];
      row.props.onMouseMove?.({ ...event, currentTarget: row });
      list.props.onMouseMove?.(event);
    },
    key: (key: string) => list.props.onKeyDown({ key, preventDefault() {}, stopPropagation() {} }),
    // Another plugin can paint the menu in any of the theme's surfaces, so none of them shows.
    lit: () =>
      rows
        .filter((el) => {
          const color = el.style["background-color"] ?? el.style.background;
          return color !== "transparent" && !Object.values(colors).includes(color);
        })
        .map((el) => el.props.title),
  };
}

test("one menu row is lit at each step of the pointer, on any menu color, and arrows go on from it", async () => {
  const labels = ["Small", "Medium", "Large", "Huge"];
  const menu = await openMenu(labels, "Medium");
  assert.deepEqual(menu.lit(), ["Medium"]);
  for (let y = 1; y < 36 * labels.length; y += 2) {
    menu.move(y);
    assert.deepEqual(menu.lit(), [labels[Math.floor(y / 36)]], "pointer at " + y);
  }
  menu.move(40);
  menu.key("ArrowDown");
  assert.deepEqual(menu.lit(), ["Large"]);
  // The pointer is still there, but it did not move.
  menu.move(40);
  assert.deepEqual(menu.lit(), ["Large"]);
});
