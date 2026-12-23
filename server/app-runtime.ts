import type { PluginServerContext } from "@getpaseo/plugin/server";
import { transform } from "sucrase";
import { readAppRuntime } from "../shared/app-runtime";
import { sourceRevision } from "./files";
// Built by scripts/app-runtime.mjs. Paseo inlines the bytes into the server bundle.
import bytes from "./app-runtime/runtime.js" with { type: "bytes" };

const runtime = new TextDecoder().decode(bytes);
export const runtimeHash = sourceRevision(runtime);

export function registerAppRuntime(server: PluginServerContext) {
  server.handle(readAppRuntime, ({ hash }) => {
    // A client can still hold a hash from before Artifacts was updated.
    if (hash !== runtimeHash) throw Error("Artifacts was updated. Reopen this App.");
    return runtime;
  });
}

// Checks syntax only. The frame's runtime supplies the imports.
export function compileApp(source: string) {
  return transform(source, {
    transforms: ["typescript", "jsx", "imports"],
    jsxRuntime: "automatic",
    production: true,
  }).code;
}
