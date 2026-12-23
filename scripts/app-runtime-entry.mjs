// What runs inside an App's frame before the App does. Bundled by app-runtime.mjs.
import "@tailwindcss/browser";
import * as React from "react";
import * as jsx from "react/jsx-runtime";
import { createRoot } from "react-dom/client";
import * as Recharts from "recharts";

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
const text = (error) => String(error?.message ?? error).slice(0, 2000);

class Boundary extends React.Component {
  state = { failed: false };
  static getDerivedStateFromError(error) {
    return { failed: true, message: text(error) };
  }
  componentDidCatch(error, { componentStack }) {
    send({ type: "app-error", message: text(error), componentStack: componentStack?.slice(0, 4000) }, "*");
  }
  render() {
    return this.state.failed
      ? React.createElement("p", { role: "alert" }, "This App stopped: " + this.state.message)
      : this.props.children;
  }
}

// `code` is a compiled CommonJS module whose default export is the App.
globalThis.runApp = (code) => {
  let App;
  try {
    const module = { exports: {} };
    // oxlint-disable-next-line no-new-func -- The sandboxed frame exists to run this code.
    new Function("require", "module", "exports", code)(load, module, module.exports);
    App = module.exports.default;
    if (!App) throw Error("An App needs one component as its default export.");
  } catch (error) {
    // Report a failed load through the same boundary as a failed render.
    App = () => {
      throw error;
    };
  }
  createRoot(document.getElementById("root")).render(
    React.createElement(Boundary, null, React.createElement(App)),
  );
};
