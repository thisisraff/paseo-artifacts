import { execFile, spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { promisify } from "node:util";

// Draws pages with the Chrome that's already on this computer: no window, its own throwaway profile,
// no network, one job at a time, and gone when the job ends. Starting it costs less than keeping it.
export class NoBrowser extends Error {}
export type Sheet = {
  html: string; width: number; height: number; scripts: boolean;
  // An App starts after the page has loaded, scrolls instead of being cut off and runs its code with eval.
  app?: boolean;
  // CSS variables to set on the root, as the viewer does with a design's controls.
  variables?: Record<string, string>;
};
export type Drawn = { png: Buffer; findings: string[] } | { failed: string };

const pageLimit = 10_000;
const jobLimit = 40_000;
const memoryLimit = 1_500_000; // kB, for all of its processes

async function browser() {
  const chosen = process.env.CHROME_PATH;
  const programs = [process.env.PROGRAMFILES, process.env["PROGRAMFILES(X86)"], process.env.LOCALAPPDATA];
  const candidates = chosen
    ? [chosen]
    : process.platform === "darwin"
      ? ["", homedir()].flatMap((base) =>
          ["Google Chrome", "Chromium", "Microsoft Edge"].map((name) => `${base}/Applications/${name}.app/Contents/MacOS/${name}`))
      : process.platform === "win32"
        ? programs.flatMap((base) =>
            base ? [join(base, "Google/Chrome/Application/chrome.exe"), join(base, "Microsoft/Edge/Application/msedge.exe")] : [])
        : (process.env.PATH ?? "").split(delimiter).flatMap((dir) =>
            ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge"].map((name) => join(dir, name)));
  for (const path of candidates)
    if (await access(path, constants.X_OK).then(() => true, () => false)) return path;
  throw new NoBrowser("Chrome, Chromium or Edge isn’t installed on this computer");
}

// shortcut: no memory limit on Windows, which has no ps; add one if a page there ever needs it
async function memory(root: number) {
  const { stdout } = await promisify(execFile)("ps", ["-A", "-o", "pid=,ppid=,rss="], { timeout: 5000, maxBuffer: 8_000_000 });
  const rows = stdout.trim().split("\n").map((line) => line.trim().split(/\s+/).map(Number));
  const own = new Set([root]);
  for (let size = 0; size !== own.size; ) {
    size = own.size;
    for (const [pid, parent] of rows) if (own.has(parent)) own.add(pid);
  }
  const mine = rows.filter(([pid]) => own.has(pid)).map(([pid, , rss]) => ({ pid, rss }));
  // Linux counts the pages Chrome's processes share in each one's RSS, which makes a plain page look like
  // gigabytes. Its proportional share (PSS) counts them once.
  if (process.platform !== "linux") return footprint(mine);
  return footprint(
    await Promise.all(mine.map(async (one) => ({ ...one, pss: await readFile(`/proc/${one.pid}/smaps_rollup`, "utf8").then(pss, () => undefined) }))),
  );
}
// Each process counts its PSS where there is one. Otherwise its sampled RSS, which is never less.
export const footprint = (processes: { rss: number; pss?: number }[]) =>
  processes.reduce((sum, { rss, pss }) => sum + (pss ?? rss), 0);
// The proportional share in kB from /proc/<pid>/smaps_rollup, if it's there.
export function pss(rollup: string) {
  const kB = /^Pss:\s+(\d+) kB/m.exec(rollup)?.[1];
  return kB === undefined ? undefined : Number(kB);
}

type Event = { method: string; params: any; sessionId?: string };
async function open(signal?: AbortSignal) {
  const path = await browser();
  const profile = await mkdtemp(join(tmpdir(), "artifacts-check-"));
  const child = spawn(path, [
    "--headless=new", "--remote-debugging-pipe", "--user-data-dir=" + profile,
    "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-sync", "--disable-background-networking",
    "--disable-component-update", "--disable-crash-reporter", "--mute-audio", "--hide-scrollbars", "--force-color-profile=srgb",
    // Never ask for the person's keychain.
    "--use-mock-keychain", "--password-store=basic",
    // Nothing on a page can reach the network, not even by leaving it.
    "--host-resolver-rules=MAP * ~NOTFOUND", "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
    "--js-flags=--max-old-space-size=512",
  ], { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"], detached: process.platform !== "win32" });
  const input = child.stdio[3] as NodeJS.WritableStream;
  const waiting = new Map<number, { resolve(value: any): void; reject(error: Error): void }>();
  const listeners = new Set<(event: Event) => void>();
  let failure: Error | undefined;
  let report: (error: Error) => void = () => {};
  const broken = new Promise<never>((_, reject) => (report = reject));
  broken.catch(() => {});
  let gone = false;
  const fail = (error: Error) => {
    failure ??= error;
    report(failure);
    for (const { reject } of waiting.values()) reject(failure);
    waiting.clear();
  };
  const exited = new Promise<void>((resolve) => {
    const done = () => {
      gone = true;
      fail(new NoBrowser("the browser stopped"));
      resolve();
    };
    child.once("exit", done);
    child.once("error", done);
  });
  input.on("error", () => {});
  let rest = Buffer.alloc(0);
  child.stdio[4]!.on("data", (chunk: Buffer) => {
    rest = Buffer.concat([rest, chunk]);
    for (let end; (end = rest.indexOf(0)) >= 0; rest = rest.subarray(end + 1)) {
      const { id, result, error, ...event } = JSON.parse(rest.toString("utf8", 0, end));
      if (id === undefined) listeners.forEach((listen) => listen(event));
      else if (error) waiting.get(id)?.reject(Error(error.message));
      else waiting.get(id)?.resolve(result);
      waiting.delete(id);
    }
  });
  const kill = () => {
    if (gone || !child.pid) return;
    try {
      // The whole group on macOS and Linux, so no helper process stays.
      process.kill(process.platform === "win32" ? child.pid : -child.pid, "SIGKILL");
    } catch {
      child.kill("SIGKILL");
    }
  };
  const stop = (reason: string) => {
    fail(new NoBrowser(reason));
    kill();
  };
  const timer = setTimeout(stop, jobLimit, "drawing took too long");
  const cancel = () => stop("the call was cancelled");
  signal?.addEventListener("abort", cancel);
  // A peak shorter than this goes unseen. The limits in images.ts keep pictures from making one.
  const watch = process.platform !== "win32" && setInterval(() => {
    if (child.pid) memory(child.pid).then((used) => used > memoryLimit && stop("drawing needed too much memory"), () => {});
  }, 500);
  let last = 0;
  return {
    broken,
    send(method: string, params: object = {}, sessionId?: string) {
      return new Promise<any>((resolve, reject) => {
        if (failure) return reject(failure);
        const id = ++last;
        waiting.set(id, { resolve, reject });
        input.write(JSON.stringify({ id, method, params, sessionId }) + "\0");
      });
    },
    listen(listener: (event: Event) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async close() {
      clearTimeout(timer);
      if (watch) clearInterval(watch);
      signal?.removeEventListener("abort", cancel);
      kill();
      await exited;
      await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
    },
  };
}

// How much of a long App one picture shows.
const tallest = 4000;
// Runs in the page after it has loaded.
const inspect = (app: boolean) => `(async () => {
  await document.fonts.ready;
  await new Promise((done) => setTimeout(done, ${app ? 1000 : 250}));
  const { scrollWidth, scrollHeight } = document.documentElement, found = [];
  if (${!app} && scrollHeight > innerHeight + 1) found.push("Content is " + scrollHeight + "px tall on a " + innerHeight + "px screen. The rest is cut off.");
  if (scrollWidth > innerWidth + 1) found.push("Content is " + scrollWidth + "px wide on a " + innerWidth + "px screen. The rest is cut off.");
  const broken = [...document.images].filter((image) => !image.complete || !image.naturalWidth).length;
  if (broken) found.push(broken + " of its pictures can’t be shown.");
  if (!document.body.innerText.trim() && !document.querySelector("img,svg,canvas")) found.push("The page shows no text or picture.");
  return found;
})()`;

async function drawOne(chrome: Awaited<ReturnType<typeof open>>, { html, width, height, scripts, app = false, variables = {} }: Sheet): Promise<Drawn> {
  const { targetId } = await chrome.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await chrome.send("Target.attachToTarget", { targetId, flatten: true });
  const send = (method: string, params?: object) => chrome.send(method, params, sessionId);
  const address = "http://artifact.invalid/";
  const errors: string[] = [];
  let served = false;
  let left = false;
  let loaded = () => {};
  const load = new Promise<void>((resolve) => (loaded = resolve));
  const off = chrome.listen(({ method, params, sessionId: from }) => {
    if (from !== sessionId) return;
    if (method === "Page.loadEventFired" && served) loaded();
    if (method === "Runtime.exceptionThrown" && errors.length < 5) {
      const { exception, text } = params.exceptionDetails;
      errors.push("Script error: " + String(exception?.description ?? text).split("\n")[0].slice(0, 200));
    }
    if (method === "Fetch.requestPaused") {
      const { requestId, request } = params;
      const first = !served && request.url === address;
      left ||= served && params.resourceType === "Document";
      served ||= first;
      // The page itself, under the viewer's rules. Everything else is refused.
      (first
        ? send("Fetch.fulfillRequest", {
            requestId, responseCode: 200, body: Buffer.from(html).toString("base64"),
            responseHeaders: [
              { name: "Content-Type", value: "text/html; charset=utf-8" },
              {
                name: "Content-Security-Policy",
                value: `default-src 'none'; img-src data: blob:; font-src data:; style-src 'unsafe-inline'; script-src ${scripts ? "'unsafe-inline'" + (app ? " 'unsafe-eval'" : "") : "'none'"}; sandbox allow-scripts`,
              },
            ],
          })
        : send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" })
      ).catch(() => {});
    }
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<Drawn>((resolve) => {
    timer = setTimeout(resolve, pageLimit, { failed: "It didn’t finish loading in 10 seconds. Look for a script that never ends." });
  });
  const draw = async (): Promise<Drawn> => {
    await Promise.all([
      send("Page.enable"), send("Runtime.enable"), send("Fetch.enable", { patterns: [{ urlPattern: "*" }] }),
      send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false }),
    ]);
    await send("Page.navigate", { url: address });
    await load;
    const settings = Object.entries(variables).map(([name, value]) =>
      `document.documentElement.style.setProperty(${JSON.stringify(name)},${JSON.stringify(value)},"important");`).join("");
    const { result } = await send("Runtime.evaluate", { expression: settings + inspect(app), awaitPromise: true, returnByValue: true });
    if (app) {
      const { result: long } = await send("Runtime.evaluate", { expression: "document.documentElement.scrollHeight", returnByValue: true });
      if (long.value > height) {
        await send("Emulation.setDeviceMetricsOverride", { width, height: Math.min(long.value, tallest), deviceScaleFactor: 1, mobile: false });
        // Charts measure themselves again.
        await send("Runtime.evaluate", { expression: "new Promise((done) => setTimeout(done, 250))", awaitPromise: true });
      }
      if (long.value > tallest) errors.push(`It’s ${long.value}px long. The picture shows the first ${tallest}px.`);
    }
    const { data } = await send("Page.captureScreenshot", { format: "png" });
    if (left) return { failed: "It tried to open another page. A screen has to stay on its own." };
    return { png: Buffer.from(data, "base64"), findings: [...(Array.isArray(result.value) ? result.value : []), ...errors] };
  };
  const drawing = draw();
  drawing.catch(() => {});
  try {
    return await Promise.race([drawing, late, chrome.broken]);
  } finally {
    clearTimeout(timer);
    off();
    void chrome.send("Target.closeTarget", { targetId }).catch(() => {});
  }
}

let queue: Promise<unknown> = Promise.resolve();
export function draw(sheets: Sheet[], signal?: AbortSignal): Promise<Drawn[]> {
  const job = queue.then(async () => {
    if (signal?.aborted) throw new NoBrowser("the call was cancelled");
    const until = Date.now() + jobLimit - pageLimit;
    const drawn: Drawn[] = [];
    let chrome = await open(signal);
    try {
      for (const sheet of sheets) {
        if (Date.now() > until) {
          drawn.push({ failed: "There was no time left for it. Check it in another call." });
          continue;
        }
        const result = await drawOne(chrome, sheet);
        drawn.push(result);
        // A page that hangs can take the next one with it.
        if ("failed" in result && drawn.length < sheets.length) {
          await chrome.close();
          chrome = await open(signal);
        }
      }
      return drawn;
    } finally {
      await chrome.close();
    }
  });
  queue = job.catch(() => {});
  return job;
}
