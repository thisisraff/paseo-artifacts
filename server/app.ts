import { Script } from "node:vm";
import { transform } from "sucrase";
import { parse } from "sucrase/dist/parser/index.js";

// About what one tool call can carry, so an App can still be rewritten in one piece.
export const appLimit = 100_000;

// Checks syntax only, not types. The frame's runtime supplies the imports.
export function compileApp(source: string) {
  return transform(source, {
    transforms: ["typescript", "jsx", "imports"],
    jsxRuntime: "automatic",
    production: true,
  }).code;
}

// What would stop an App from starting, in words an agent can act on. Never runs the App.
export function appProblem(source: string): string | undefined {
  if (source.length > appLimit)
    return `Keep an App under ${appLimit.toLocaleString("en")} characters. Shorten its data or split it into two Apps.`;
  let code;
  try {
    code = compileApp(source);
  } catch (error) {
    const { message, loc } = error as Error & { loc?: { line: number; column: number } };
    if (!loc) throw error;
    return `Syntax error at line ${loc.line}, column ${loc.column}: ${message.replace(/ \(\d+:\d+\)$/, "")}.`;
  }
  // Compiled code keeps the source's lines, and every import that will run is a require call.
  // Reading tokens instead of text skips strings and comments that only look like one.
  const tokens = parse(code, false, false, false).tokens;
  const text = (i: number) => (tokens[i] ? code.slice(tokens[i].start, tokens[i].end) : "");
  let exported = false;
  for (let i = 0; i < tokens.length; i++) {
    if (text(i) === "exports" && text(i + 1) === "." && text(i + 2) === "default" && text(i + 3) === "=")
      exported = true;
    if (text(i) !== "require" || text(i + 1) !== "(" || text(i - 1) === ".") continue;
    const name = /^(["'])(.*)\1$/.exec(text(i + 2))?.[2];
    if (name && ["react", "react/jsx-runtime", "recharts"].includes(name)) continue;
    const line = code.slice(0, tokens[i].start).split("\n").length;
    return `Line ${line} imports ${name ? JSON.stringify(name) : "a computed name"}. An App can import only react and recharts. Style it with Tailwind classes and keep its data in the file.`;
  }
  try {
    // Compiles without running. Sucrase lets some errors through, such as a name declared twice.
    new Script(`(function (require, module, exports) {${code}\n})`, { filename: "App.tsx" });
  } catch (error) {
    const { message, stack } = error as Error;
    return `Syntax error at line ${/^App\.tsx:(\d+)/.exec(stack ?? "")?.[1] ?? "?"}: ${message}.`;
  }
  if (!exported) return "Give the App one component as its default export: export default function App() { ... }.";
}
