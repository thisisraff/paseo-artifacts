import { setTimeout as delay } from "node:timers/promises";
import { Worker } from "node:worker_threads";
import { gunzipSync } from "node:zlib";
import type { CheckedApp } from "./app-check";
import { BoardValidationError, sourceRevision } from "./files";
// server/app-check.ts, built by scripts/app-runtime.mjs. A worker needs a file of its own.
import bytes from "./app-runtime/check.js.gz" with { type: "bytes" };

// About what one tool call can carry, so an App can still be rewritten in one piece.
export const appLimit = 100_000;
// A full-size App takes about 0.2 s, including the first start of a worker.
const timeLimit = 2000;
const tooComplex = "This App is too complex to check; simplify the deeply nested code.";

// The stack is about a browser page's, so what passes here can also start there.
const resourceLimits = { maxOldGenerationSizeMb: 256, stackSizeMb: 1 };
let script: string | undefined;
const idle: Worker[] = [];
// Never keep the process alive for cleanup.
const unwatched = { ref: false };
function start() {
  script ??= gunzipSync(bytes).toString();
  const worker = new Worker(script, { eval: true, execArgv: [], resourceLimits });
  // Always listening, because an error nobody hears would stop the plugin.
  worker.on("error", () => {});
  worker.once("exit", () => {
    if (idle.includes(worker)) idle.splice(idle.indexOf(worker), 1);
  });
  worker.unref();
  return worker;
}

function run(source: string) {
  const worker = idle.pop() ?? start();
  return new Promise<CheckedApp & { unsure?: true }>((resolve) => {
    let finished = false;
    // A busy plugin can reach the limit before it reads an answer that is already here.
    const timer = setTimeout(() => setImmediate(() => finished || stop(tooComplex)), timeLimit);
    const failed = (error: Error & { code?: string }) =>
      stop(error.code === "ERR_WORKER_OUT_OF_MEMORY" ? tooComplex : "Artifacts couldn't check this App: " + error.message);
    function done(result: CheckedApp) {
      finished = true;
      clearTimeout(timer);
      worker.off("error", failed);
      idle.push(worker);
      void delay(10_000, undefined, unwatched).then(() => idle.splice(0).forEach((w) => void w.terminate()));
      resolve(result);
    }
    function stop(problem: string) {
      clearTimeout(timer);
      worker.off("message", done);
      worker.off("error", failed);
      void worker.terminate();
      resolve({ problem, unsure: true });
    }
    worker.once("message", done);
    worker.once("error", failed);
    worker.postMessage(source);
  });
}

let running = 0;
const waiting: (() => void)[] = [];
async function turn(source: string) {
  if (running < 4) running++;
  else await new Promise<void>((next) => waiting.push(next));
  try {
    return await run(source);
  } finally {
    // Newest first, so a design full of slow Apps can't hold up the one just opened elsewhere.
    const next = waiting.pop();
    if (next) next();
    else running--;
  }
}

const checked = new Map<string, Promise<CheckedApp>>();
// Compiles an App, or says why it can't start. The studio asks again on every refresh.
export function checkApp(source: string): Promise<CheckedApp> {
  if (source.length > appLimit)
    return Promise.resolve({
      problem: `Keep an App under ${appLimit.toLocaleString("en")} characters. Shorten its data or split it into two Apps.`,
    });
  const hash = sourceRevision(source);
  const known = checked.get(hash);
  if (known) return known;
  const result = turn(source).then(({ unsure, ...answer }) => {
    // A busy computer can cause this too, so ask again after a while.
    if (unsure) void delay(60_000, undefined, unwatched).then(() => checked.delete(hash));
    return answer;
  });
  checked.set(hash, result);
  // A worker that couldn't start says nothing about the App.
  result.catch(() => checked.delete(hash));
  if (checked.size > 100) checked.delete(checked.keys().next().value!);
  return result;
}

export async function requireApp(source: string) {
  const { problem } = await checkApp(source);
  if (problem) throw new BoardValidationError(problem);
}
