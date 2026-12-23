import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

// The file every App runs on. It's over 1 MB, so ask by hash and keep the answer.
export const readAppRuntime = defineRpc({
  name: "artifacts.app.runtime",
  input: z.strictObject({ hash: z.string().regex(/^[0-9a-f]{64}$/) }),
  output: z.string(),
});

// `code` comes from compileApp. JSON escapes everything but the end of a script element.
export function appPage(runtime: string, code: string) {
  const app = JSON.stringify(code).replaceAll("<", "\\u003c");
  return `<!doctype html><html><head><script>${runtime}</script></head><body><div id="root"></div><script>runApp(${app})</script></body></html>`;
}
