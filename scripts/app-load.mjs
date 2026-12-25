// Runs a compiled App's module and returns the component it exports. Bundled into the App runtime.
const wrapped = ["memo", "forward_ref", "lazy"].map((name) => Symbol.for("react." + name));

export function loadApp(code, load) {
  const module = { exports: {} };
  // On one line with the code's first, so errors keep the source's line numbers.
  const source = `(function (require, module, exports) {${code}\n})\n//# sourceURL=App.tsx`;
  // oxlint-disable-next-line no-eval -- The sandboxed frame exists to run this code.
  (0, eval)(source)(load, module, module.exports);
  const App = module.exports.default;
  // React draws some other values as an unknown element or as nothing, which looks blank.
  if (typeof App !== "function" && !wrapped.includes(App?.$$typeof))
    throw Error("An App needs one component as its default export.");
  return App;
}
