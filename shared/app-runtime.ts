import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { posterAddress } from "./poster";

const revision = z.string().regex(/^[0-9a-f]{64}$/);
// The file every App runs on. It's over 1 MB, so ask by hash and keep the answer.
export const readAppRuntime = defineRpc({
  name: "artifacts.app.runtime",
  input: z.strictObject({ hash: revision }),
  output: z.string(),
});

const version = posterAddress.extend({ sourceRevision: revision });
// The saved App, compiled, or the last version that compiles when the saved one doesn't.
export const openApp = defineRpc({
  name: "artifacts.app.open",
  input: version,
  output: z.object({
    runtime: revision,
    code: z.string().nullable(),
    revision: revision.optional(),
    // When the older version was saved.
    savedAt: z.number().optional(),
  }),
});
export const appCrashed = defineRpc({ name: "artifacts.app.crashed", input: version, output: z.boolean() });

// `code` comes from compileApp. JSON escapes everything but the end of a script element.
export function appPage(runtime: string, code: string) {
  const app = JSON.stringify(code).replaceAll("<", "\\u003c");
  return `<!doctype html><html><head><script>${runtime}</script></head><body><div id="root"></div><script>runApp(${app})</script></body></html>`;
}
