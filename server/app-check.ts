// Runs in a worker thread, because deeply nested code can keep Sucrase busy for hours.
// Bundled by scripts/app-runtime.mjs. server/app.ts starts it.
import { Script } from "node:vm";
import { parentPort } from "node:worker_threads";
import { transform } from "sucrase";
import { parse } from "sucrase/dist/parser/index.js";
import { IdentifierRole, isBlockScopedDeclaration, isDeclaration } from "sucrase/dist/parser/tokenizer/index.js";
// Built by scripts/app-runtime.mjs.
import names from "./app-runtime/exports.json" with { type: "json" };

// Checks syntax only, not types. The frame's runtime supplies the imports.
function compileApp(source: string) {
  return transform(source, {
    transforms: ["typescript", "jsx", "imports"],
    jsxRuntime: "automatic",
    production: true,
  }).code;
}

export type CheckedApp = { code: string; problem?: undefined } | { problem: string; code?: undefined };

type Block = { parent?: Block; end: number; whole: boolean; hoists?: boolean; names: Set<string> };
const globals = new Set(names.globals);
// Names the code uses but never defines, each with its lines. Prefers missing one to refusing a good App.
function undefinedNames({ tokens, scopes }: ReturnType<typeof parse>, text: (i: number) => string, lineOf: (i: number) => number) {
  const starts = scopes.toSorted((a, b) => a.startTokenIndex - b.startTokenIndex || b.endTokenIndex - a.endTokenIndex);
  const root: Block = { end: Infinity, whole: true, names: new Set() };
  const uses: { i: number; block: Block }[] = [];
  let block = root;
  let next = 0;
  for (const [i, { identifierRole: role }] of tokens.entries()) {
    while (block.end <= i) block = block.parent!;
    for (; starts[next]?.startTokenIndex === i; next++)
      block = {
        parent: block,
        end: starts[next].endTokenIndex,
        whole: starts[next].isFunctionScope,
        // Sucrase gives the names in for (var ...) to the loop.
        hoists: text(i) === "for" && text(i + 2) === "var",
        names: new Set(),
      };
    // A label looks like a name.
    const label = text(i + 1) === ":" && /^[{};)]?$/.test(text(i - 1));
    if ((role === IdentifierRole.Access || role === IdentifierRole.ObjectShorthand) && !label && text(i - 1) !== "typeof")
      uses.push({ i, block });
    if (!isDeclaration(tokens[i])) continue;
    let owner = block;
    // `var` belongs to the whole function.
    if (block.hoists || !isBlockScopedDeclaration(tokens[i])) while (!owner.whole) owner = owner.parent!;
    owner.names.add(text(i));
  }
  const missing = new Map<string, Set<number>>();
  for (const { i, block } of uses) {
    const name = text(i);
    let at: Block | undefined = block;
    while (at && !at.names.has(name)) at = at.parent;
    if (!at && !globals.has(name)) missing.set(name, (missing.get(name) ?? new Set()).add(lineOf(i)));
  }
  return missing;
}

// The compiled App, or what would stop it from starting in words an agent can act on. Never runs it.
function check(source: string): CheckedApp {
  let code;
  try {
    code = compileApp(source);
  } catch (error) {
    const { message, loc } = error as Error & { loc?: { line: number; column: number } };
    if (!loc) throw error;
    return { problem: `Syntax error at line ${loc.line}, column ${loc.column}: ${message.replace(/ \(\d+:\d+\)$/, "")}.` };
  }
  // Compiled code keeps the source's lines, and every import that will run is a require call.
  // Reading tokens instead of text skips strings and comments that only look like one.
  const file = parse(code, false, false, false);
  const { tokens } = file;
  const text = (i: number) => (tokens[i] ? code.slice(tokens[i].start, tokens[i].end) : "");
  const lineOf = (i: number) => code.slice(0, tokens[i].start).split("\n").length;
  let exported = false;
  // Compiled code reads a named import from the variable its module was assigned to.
  const modules = new Map<string, "react" | "recharts">();
  for (let i = 0; i < tokens.length; i++) {
    if (text(i) === "exports" && text(i + 1) === "." && text(i + 2) === "default" && text(i + 3) === "=")
      exported = true;
    const from = text(i + 1) === "." && text(i - 1) !== "." && modules.get(text(i));
    if (from && !names[from].includes(text(i + 2)))
      return { problem: `Line ${lineOf(i)} uses ${text(i + 2)}, which ${from} doesn't export. It exports: ${names[from].join(", ")}.` };
    if (text(i) !== "require" || text(i + 1) !== "(" || text(i - 1) === ".") continue;
    const name = /^(["'])(.*)\1$/.exec(text(i + 2))?.[2];
    if (name === "react" || name === "recharts") modules.set(text(i - 2), name);
    if (name && ["react", "react/jsx-runtime", "recharts"].includes(name)) continue;
    return {
      problem: `Line ${lineOf(i)} imports ${name ? JSON.stringify(name) : "a computed name"}. An App can import only react and recharts. Style it with Tailwind classes and keep its data in the file.`,
    };
  }
  try {
    // Compiles without running. Sucrase lets some errors through, such as a name declared twice.
    new Script(`(function (require, module, exports) {${code}\n})`, { filename: "App.tsx" });
  } catch (error) {
    if (error instanceof RangeError) throw error;
    const { message, stack } = error as Error;
    return { problem: `Syntax error at line ${/^App\.tsx:(\d+)/.exec(stack ?? "")?.[1] ?? "?"}: ${message}.` };
  }
  if (!exported)
    return { problem: "Give the App one component as its default export: export default function App() { ... }." };
  const missing = undefinedNames(file, text, lineOf);
  if (missing.size) {
    const list = [...missing].map(([name, lines]) => `${name} (${[...lines].slice(0, 10).map((line) => "line " + line).join(", ")})`);
    return { problem: `Not defined: ${list.slice(0, 40).join(", ")}. Define or import each one, or correct its name.` };
  }
  return { code };
}

parentPort!.on("message", (source: string) => {
  let result: CheckedApp;
  try {
    result = check(source);
  } catch (error) {
    // The parsers call themselves for each level and run out of stack.
    if (!(error instanceof RangeError)) throw error;
    result = { problem: "This App is nested too deep to check. Move the inner elements and functions into separate components." };
  }
  parentPort!.postMessage(result);
});
