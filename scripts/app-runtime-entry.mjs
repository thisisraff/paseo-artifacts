// What runs inside an App's frame before the App does. Bundled by app-runtime.mjs.
import "@tailwindcss/browser";
import * as React from "react";
import * as jsx from "react/jsx-runtime";
import { createRoot } from "react-dom/client";
import * as Recharts from "recharts";
import { describeError } from "./app-error.mjs";

// Everything an App can import. Compiled JSX adds react/jsx-runtime by itself.
const modules = new Map([
  ["react", React],
  ["react/jsx-runtime", jsx],
  ["recharts", Recharts],
]);
function load(name) {
  if (!modules.has(name)) throw Error(`Apps can import only react and recharts, not "${name}".`);
  return modules.get(name);
}

const send = parent.postMessage.bind(parent);
const root = () => document.getElementById("root");
const report = (kind, error, drawn, componentStack) =>
  send({ type: "app-error", kind, drawn, ...describeError(error, componentStack) }, "*");

// Errors outside rendering, such as in a click handler. The App keeps running.
addEventListener("error", ({ error, message }) => {
  if (!message.includes("ResizeObserver loop")) report("error", error ?? message, true);
});
addEventListener("unhandledrejection", ({ reason }) => report("error", reason, true));

class Boundary extends React.Component {
  state = {};
  // React removes a crashed App's elements after this, so keep what was on screen.
  static getDerivedStateFromError() {
    return { screen: root().innerHTML };
  }
  componentDidCatch(error, { componentStack }) {
    report("crash", error, !!this.state.screen, componentStack ?? "");
  }
  render() {
    const { screen } = this.state;
    return screen === undefined
      ? this.props.children
      : React.createElement("div", {
          inert: true,
          style: { display: "contents" },
          dangerouslySetInnerHTML: { __html: screen },
        });
  }
}

// `code` is a compiled CommonJS module whose default export is the App.
globalThis.runApp = (code) => {
  let App;
  try {
    const module = { exports: {} };
    // On one line with the code's first, so errors keep the source's line numbers.
    const source = `(function (require, module, exports) {${code}\n})\n//# sourceURL=App.tsx`;
    // oxlint-disable-next-line no-eval -- The sandboxed frame exists to run this code.
    (0, eval)(source)(load, module, module.exports);
    App = module.exports.default;
    // React would draw text as an unknown element, which looks blank. It explains objects itself.
    if (typeof App !== "function" && !App?.$$typeof)
      throw Error("An App needs one component as its default export.");
  } catch (error) {
    // Report a failed load through the same boundary as a failed render.
    App = () => {
      throw error;
    };
  }
  createRoot(root()).render(React.createElement(Boundary, null, React.createElement(App)));
};
send({ type: "app-ready" }, "*");
