// Node has no `with { type: "bytes" }` imports yet. Paseo's esbuild inlines them, so tests
// load the same file as a Uint8Array module.
export async function resolve(specifier, context, next) {
  if (context.importAttributes?.type !== "bytes") return next(specifier, context);
  const { url } = await next(specifier, { ...context, importAttributes: {} });
  return { url: url + "?bytes", importAttributes: {}, shortCircuit: true };
}
export async function load(url, context, next) {
  if (!url.endsWith("?bytes")) return next(url, context);
  const file = JSON.stringify(url.slice(0, -"?bytes".length));
  return {
    format: "module",
    shortCircuit: true,
    source: `import { readFileSync } from "node:fs"; export default new Uint8Array(readFileSync(new URL(${file})));`,
  };
}
