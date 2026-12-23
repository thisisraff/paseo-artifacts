import { execFile, spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { chromium } from "playwright-core";

const run = promisify(execFile);
const dist = process.env.ARTIFACTS_WEB_DIST ?? "/Applications/Paseo.app/Contents/Resources/app-dist";

// Disposable Paseos on loopback, each with its own HOME, and one headless client that can reach
// only them. Hosts are { name, label, agents }; the first one serves the page. `agents` is
// Paseo's own config for extra agent providers.
export async function openHosts(specs) {
  const root = await mkdtemp(join(tmpdir(), "artifacts-hosts-"));
  const running = new Set();
  let browser;

  async function host({ name, label, agents }) {
    const dir = join(root, name);
    const home = join(dir, ".paseo");
    const web = join(dir, "web");
    await mkdir(home, { recursive: true });
    await mkdir(web);
    for (const file of await readdir(dist))
      if (!file.startsWith("index.html")) await symlink(join(dist, file), join(web, file));
    await writeFile(join(web, "index.html"), "Starting");
    const self = { name, label, dir, home, web, address: undefined, serverId: undefined };
    const env = () => ({
      PATH: process.env.PATH, HOME: dir, PASEO_HOME: home, PASEO_LISTEN: self.address ?? "127.0.0.1:0",
      PASEO_RELAY_ENABLED: "false", PASEO_SERVICE_PROXY_ENABLED: "false",
      PASEO_WEB_UI_ENABLED: "true", PASEO_WEB_UI_DIST_DIR: web,
    });
    // Origins are only known once every daemon has a port, so the config is written before each start.
    self.configure = (origins) =>
      writeFile(join(home, "config.json"), JSON.stringify({
        version: 1, pluginsEnabled: true,
        agents: agents && { providers: agents },
        features: { dictation: { enabled: false }, voiceMode: { enabled: false } },
        daemon: { listen: self.address ?? "127.0.0.1:0", relay: { enabled: false }, cors: { allowedOrigins: origins } },
      }));
    self.start = async () => {
      if (running.has(self.child)) return;
      const child = spawn("paseo", ["daemon", "run", "--home", home], {
        cwd: dir, env: env(), detached: true, stdio: ["ignore", "pipe", "ignore"],
      });
      self.child = child;
      running.add(child);
      let address;
      for await (const line of createInterface({ input: child.stdout })) {
        address = line.match(/^Listening on (127\.0\.0\.1:\d+) /)?.[1];
        if (address) break;
      }
      if (!address || address.endsWith(":6767")) throw Error(`${name} has no usable address: ${address}`);
      child.stdout.resume();
      self.address = address;
      self.serverId = (await readFile(join(home, "server-id"), "utf8")).trim();
      console.log(`${name}: pid ${child.pid}, ${address}, ${home}`);
    };
    self.stop = () => stop(self.child);
    self.cli = async (...args) =>
      (await run("paseo", [...args, "--home", home], { cwd: dir, env: env(), timeout: 60000 })).stdout;
    self.install = async (path) => {
      await self.cli("plugin", "install", path);
      const plugins = JSON.parse(await self.cli("plugin", "ls", "--json"));
      const failed = plugins.find((plugin) => plugin.status !== "running");
      if (failed) throw Error(`${name}: ${failed.id} is ${failed.status}. ${failed.error ?? ""}`);
    };
    return self;
  }
  // Only processes started here, by handle.
  async function stop(child) {
    if (!running.delete(child) || child.exitCode !== null || child.signalCode) return;
    const closed = new Promise((resolve) => child.once("exit", resolve));
    child.kill("SIGTERM");
    await closed;
    console.log(`stopped pid ${child.pid}`);
  }
  async function close() {
    await browser?.close().catch(() => {});
    await Promise.all([...running].map(stop));
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }

  try {
    const hosts = await Promise.all(specs.map(host));
    const [first, ...rest] = hosts;
    await first.configure([]);
    await first.start();
    const port = first.address.split(":")[1];
    await Promise.all(rest.map(async (other) => {
      await other.configure([`http://${first.address}`, `http://localhost:${port}`]);
      await other.start();
    }));
    const reachable = hosts.flatMap(({ address }) =>
      ["ws", "http"].flatMap((scheme) => [`${scheme}://${address}`, `${scheme}://localhost:${address.split(":")[1]}`]));
    const html = await readFile(join(dist, "index.html"), "utf8");
    await writeFile(join(first.web, "index.html"), html.replace(/<head>/i,
      `<head><meta http-equiv="Content-Security-Policy" content="connect-src 'self' ${reachable.join(" ")}">`));

    browser = await chromium.launch({ channel: "chrome" });
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.setDefaultTimeout(10000);
    const url = `http://${first.address}`;
    // Which computers this app knows. Set from a page without the app, which would write its own list back.
    const know = async (known) => {
      await page.goto(url + "/manifest.json");
      const now = new Date().toISOString();
      await page.evaluate((list) => localStorage.setItem("@paseo:daemon-registry", JSON.stringify(list)),
        known.map(({ serverId, label, address }) => {
          const connection = { id: "direct:" + address, type: "directTcp", endpoint: address };
          return { serverId, label, connections: [connection], preferredConnectionId: connection.id, createdAt: now, updatedAt: now };
        }));
      await page.goto(url);
    };
    return { hosts, page, url, root, know, close };
  } catch (error) {
    await close();
    throw error;
  }
}

export async function until(what, check, timeout = 20000) {
  const end = Date.now() + timeout;
  let last;
  do {
    last = await check();
    if (last) return last;
    await new Promise((resolve) => setTimeout(resolve, 200));
  } while (Date.now() < end);
  throw Error(`Timed out after ${timeout / 1000} s: ${what}`);
}

// Paseo asks once per computer. Each question counts once, even while its dialog is closing.
export async function allow(page, prompts) {
  const button = page.getByTestId("plugin-execution-approval-allow").first();
  const question = async () =>
    (await button.isVisible()) &&
    page.getByRole("dialog").filter({ has: button }).first().innerText({ timeout: 500 }).catch(() => false);
  let last;
  for (let i = 0; i < prompts; i++) {
    last = await until("a question to allow the plugin", async () => {
      const text = await question();
      return text && text !== last && text;
    });
    console.log("allowing:", last.replace(/\s+/g, " ").slice(0, 160));
    await until("the answer to be taken", async () => {
      await button.click({ timeout: 1000 }).catch(() => {});
      return (await question()) !== last;
    });
  }
}

// Prints one line per behaviour and carries on, so one failure doesn't hide the rest.
export function checks(page) {
  const results = [];
  return {
    async check(name, run) {
      const started = Date.now();
      const { ok, text } = await run().then(
        (text) => ({ ok: true, text }),
        (error) => ({ ok: false, text: error.message.split("\n").slice(0, 6).join(" | ") }),
      );
      results.push(ok);
      console.log(`${ok ? "PASS" : "FAIL"}  ${name}: ${text} (${((Date.now() - started) / 1000).toFixed(1)} s)`);
      if (!ok) await page.screenshot({ path: `.qa/one-library/failed-${name.replace(/\W+/g, "-")}.png` }).catch(() => {});
      return ok;
    },
    finish() {
      const passed = results.filter(Boolean).length;
      console.log(`${passed} of ${results.length} passed`);
      if (passed !== results.length) process.exitCode = 1;
    },
  };
}
