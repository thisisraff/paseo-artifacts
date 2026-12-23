import { gunzipSync } from "node:zlib";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { readAppRuntime } from "../shared/app-runtime";
import { sourceRevision } from "./files";
// Built by scripts/app-runtime.mjs. Paseo inlines the bytes into the server bundle.
import bytes from "./app-runtime/runtime.js.gz" with { type: "bytes" };

// Most starts never open an App. Until one does, this costs only its compressed bytes.
let built: { text: string; hash: string } | undefined;
export function appRuntime() {
  if (built) return built;
  const text = gunzipSync(bytes).toString();
  return (built = { text, hash: sourceRevision(text) });
}

export function registerAppRuntime(server: PluginServerContext) {
  server.handle(readAppRuntime, ({ hash }) => {
    // A client can still hold a hash from before Artifacts was updated.
    const runtime = appRuntime();
    if (hash !== runtime.hash) throw Error("Artifacts was updated. Reopen this App.");
    return runtime.text;
  });
}
