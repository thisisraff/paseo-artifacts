// What runs inside an App's frame before the App does. Bundled by app-runtime.mjs.
import "@tailwindcss/browser";
import * as React from "react";
import * as jsx from "react/jsx-runtime";
import { createRoot } from "react-dom/client";
import * as Recharts from "recharts";
import * as artifacts from "./app-data.mjs";
import { describeError } from "./app-error.mjs";
import { sendForms } from "./app-forms.mjs";
import { inspectApp } from "./app-inspect.mjs";
import { loadApp } from "./app-load.mjs";

// Everything an App can import. Compiled JSX adds react/jsx-runtime by itself.
const modules = new Map([
  ["react", React],
  ["react/jsx-runtime", jsx],
  ["recharts", Recharts],
  ["artifacts", artifacts],
]);
function load(name) {
  if (!modules.has(name)) throw Error(`Apps can import only react, recharts and artifacts, not "${name}".`);
  return modules.get(name);
}

// App code can replace any of these later, so keep the browser's own.
const studio = parent;
const { apply } = Reflect;
const [sender, content] = ["source", "data"].map((name) => Object.getOwnPropertyDescriptor(MessageEvent.prototype, name).get);
const send = studio.postMessage.bind(studio);
// The studio asks now and then, and stops an App that can't answer.
const inspect = inspectApp(send);
sendForms();
addEventListener("message", (event) => {
  if (!event.isTrusted || apply(sender, event, []) !== studio) return;
  const data = apply(content, event, []);
  if (!data) return;
  if (data.type === "app-ping") send({ type: "app-pong" }, "*");
  else inspect(data);
});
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

// Tells the studio that rendering ended, so a loop that never does counts as a failed start.
let started = false;
function start() {
  if (!started) send({ type: "app-started" }, "*");
  started = true;
}
// Its effect runs after the App's own.
function Started({ children }) {
  React.useEffect(start, []);
  return children;
}
// An App can finish without drawing, or wait forever, which React never commits.
function watchEmpty() {
  start();
  if (root().firstChild) return;
  send({ type: "app-empty" }, "*");
  new MutationObserver((_, observer) => {
    if (!root().firstChild) return;
    observer.disconnect();
    send({ type: "app-drawn" }, "*");
  }).observe(root(), { childList: true });
}

// `code` is a compiled CommonJS module whose default export is the App.
globalThis.runApp = (code) => {
  let App;
  try {
    App = loadApp(code, load);
  } catch (error) {
    // Report a failed load through the same boundary as a failed render.
    App = () => {
      throw error;
    };
  }
  createRoot(root()).render(
    React.createElement(Started, null, React.createElement(Boundary, null, React.createElement(App))),
  );
  setTimeout(watchEmpty, 1000);
};
send({ type: "app-ready" }, "*");
