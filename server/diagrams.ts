import { sourceRevision } from "./files";
import type { Mermaid } from "mermaid";
import build from "mermaid/dist/mermaid.min.js" with { type: "bytes" };

// Paseo compiles the server to one file, where even import() is parsed at every start. As
// bytes, Mermaid costs a start little until the first diagram.
let loaded: Mermaid | undefined;
function load() {
  if (loaded) return loaded;
  // The build publishes itself on globalThis. Give it one of its own.
  const scope: { mermaid?: Mermaid } = Object.create(globalThis);
  new Function("globalThis", new TextDecoder().decode(build))(scope);
  return (loaded = scope.mermaid!);
}

// Mermaid draws here without a DOM. Its text never sets the security level or adds a stylesheet.
type Drawing = { svg: string } | { error: string };
const recent = new Map<string, Promise<Drawing>>();
export function drawDiagram(text: string) {
  const key = sourceRevision(text);
  const drawing = recent.get(key) ?? draw(text);
  // Last used last, so the oldest goes first.
  recent.delete(key);
  recent.set(key, drawing);
  if (recent.size > 200) recent.delete(recent.keys().next().value!);
  return drawing;
}

async function draw(text: string): Promise<Drawing> {
  if (text.length > 50_000) return { error: "This diagram is too large. Split it into smaller ones." };
  try {
    return { svg: (await load().render("diagram", text)).svg };
  } catch (error) {
    const [reason] = (error instanceof Error ? error.message : "").trim().split("\n");
    return { error: reason.slice(0, 240) || "Check its syntax." };
  }
}
