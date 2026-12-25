import { sample, seed } from "./sample.mjs";
import { generateDemo, playbackLabel, playbackProvider, seedDemo } from "./demo.mjs";
import { execFile, spawn } from "node:child_process";
import {
  cp,
  mkdir,
  mkdtemp,
  unlink,
  readdir,
  readFile,
  readlink,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { claudeLogin } from "./claude-login.mjs";
import { profile } from "./profile.mjs";
import { homedir, userInfo } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

// Only the disposable daemon needs this credential. Keep it out of the
// shared CLI/desktop environment and out of children that inherit process.env.
const claudeToken = process.env.CLAUDE_CODE_OAUTH_TOKEN;
delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
const redact = text => claudeToken ? text.replaceAll(claudeToken, "[redacted]") : text;

const interactive = process.argv.includes("--lisbon");
const demo = process.argv.includes("--demo");
const video = process.argv.includes("--video");
const upgrading = process.argv.includes("--upgrade-from");
// Claude Code needs both to find its login. Neither is a credential.
const claudeEnv = process.argv.includes("--claude-login")
  ? { HOME: homedir(), USER: userInfo().username }
  : undefined;
if (claudeEnv) {
  const refused = ["--upgrade-from", "--video", "--smoke"].find((flag) => process.argv.includes(flag));
  if (refused) throw Error(`--claude-login can't be combined with ${refused}, which runs without a login.`);
  if (claudeToken) throw Error("Use either --claude-login or CLAUDE_CODE_OAUTH_TOKEN. Unset the variable to use your Claude login.");
}
if (upgrading && (process.argv.length !== 4 || process.argv[2] !== "--upgrade-from" || !/^[\da-f]{7,40}$/i.test(process.argv[3])))
  throw Error("Use npm run qa -- --upgrade-from <commit hash> on its own.");
if (video && (!demo || process.argv.includes("--agent")))
  throw Error("Use --demo --video without --agent. Playback needs no login.");
if (demo && process.argv.slice(2).some((arg) => !["--demo", "--agent", "--video"].includes(arg)))
  throw Error("Use --demo alone, with --video, or with --agent to regenerate the Northwind briefs.");
const gitInstall = process.argv.includes("--git-install");
if (gitInstall && process.argv.includes("--resume"))
  throw Error("Git installation needs a fresh QA profile.");
if (
  interactive &&
  process.argv.includes("--smoke") &&
  ["--resume", "--agent", "--keep"].some((flag) => process.argv.includes(flag))
)
  throw Error("Lisbon smoke needs a disposable credential-free profile.");
const { root, resume, token, release } = await profile(process.argv);
const review = process.argv.includes("--review");
const home = join(root, ".paseo");
const studio = join(root, demo || upgrading ? "Northwind" : "Travel");
const empty = join(root, video ? "Stations" : "Workshop");
const design = join(studio, "artifacts", "designs", "planner");
const manifest = join(design, "design.json");

const dist = resolve(
  process.env.ARTIFACTS_WEB_DIST ?? "/Applications/Paseo.app/Contents/Resources/app-dist",
);
const web = join(root, "web");
const env = {
  PATH: process.env.PATH,
  HOME: root,
  PASEO_HOME: home,
  PASEO_LISTEN: "127.0.0.1:0",
  PASEO_RELAY_ENABLED: "false",
  PASEO_SERVICE_PROXY_ENABLED: "false",
  PASEO_WEB_UI_ENABLED: "true",
  PASEO_WEB_UI_DIST_DIR: web,
};

async function cli(...args) {
  if (stopping) throw new Error("Stopping QA");
  const { stdout } = await promisify(execFile)("paseo", [...args, "--home", home], {
    cwd: root,
    env,
    timeout: gitInstall && args[1] === "install" ? 180000 : 30000,
  });
  return stdout;
}

let loginLink;
let upgrade;
async function closeLogin() {
  if (loginLink && (await readlink(loginLink.path).catch(() => null)) !== loginLink.login) {
    console.warn(
      "WARNING: Codex replaced or removed the QA sign-in link. Your main Codex login may need to be renewed. Check codex login status before the next run.",
    );
  }
  if (loginLink) await unlink(loginLink.path).catch(() => {});
  loginLink = undefined;
}
let browser;
let commands;
let desktop;
let desktopClosed;
let daemon;
let closed;
let stopping = false;
function stop() {
  stopping = true;
  if (desktop && desktop.exitCode === null && !desktop.signalCode) {
    if (!desktop.killed) desktop.kill("SIGTERM");
    return;
  }
  if (daemon && !daemon.killed) daemon.kill("SIGTERM");
}
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, stop);

async function ready() {
  for await (const line of createInterface({ input: daemon.stdout })) {
    const address = line.match(/^Listening on (127\.0\.0\.1:\d+) /)?.[1];
    if (!address) continue;
    if (address === "127.0.0.1:6767") throw new Error("Reserved port");
    return address;
  }
  throw new Error("QA daemon exited before publishing its loopback address.");
}

try {
  if (upgrading) {
    const { prepareUpgrade } = await import("./upgrade.mjs");
    upgrade = await prepareUpgrade({ root, home, studio, empty, env, from: process.argv[3] });
  }
  if (process.argv.includes("--agent")) {
    // Opt in to local Codex sign-in only. Keep config, history and generated sessions disposable.
    // Turn off Codex apps (account connectors) so a QA agent can't write into the signed-in account.
    const codex = join(root, ".codex");
    await mkdir(codex, { mode: 0o700, recursive: true });
    const login = join(process.env.CODEX_HOME ?? join(process.env.HOME, ".codex"), "auth.json");
    const path = join(codex, "auth.json");
    await symlink(login, path);
    loginLink = { path, login };
    await writeFile(
      join(codex, "config.toml"),
      'model = "gpt-6-luna"\nmodel_reasoning_effort = "low"\n\n[features]\napps = false\n',
    );
    env.CODEX_HOME = codex;
  }
  // Use the installed assets read-only. Only the temporary HTML gets a connection policy.
  if (resume) await rm(web, { recursive: true, force: true });
  await mkdir(web);
  const index = join(web, "index.html");
  const source = await readFile(join(dist, "index.html"), "utf8");
  for (const name of await readdir(dist)) {
    if (!name.startsWith("index.html")) await symlink(join(dist, name), join(web, name));
  }
  await writeFile(index, "Starting QA…");
  if (!resume) {
    await mkdir(home);
    await writeFile(
      join(home, "config.json"),
      JSON.stringify(claudeLogin({
        version: 1,
        pluginsEnabled: true,
        features: { dictation: { enabled: false }, voiceMode: { enabled: false } },
        agents: video ? {
          providers: {
            [playbackProvider]: {
              extends: "acp", label: playbackLabel,
              command: [process.execPath, resolve("scripts/demo-replay.mjs"), root],
              models: [{ id: "northwind", label: "Northwind" }],
            },
          },
        } : undefined,
        daemon: {
          listen: env.PASEO_LISTEN, relay: { enabled: false },
          mcp: video ? { enabled: true, injectIntoAgents: true } : undefined,
        },
      }, claudeEnv)),
    );
    if (upgrade) {
      await seedDemo(studio);
      await mkdir(join(empty, "artifacts/documents"), { recursive: true });
      await writeFile(join(empty, "artifacts/documents/winter.md"), "# Winter service\n\nOriginal schedule.\n");
    } else if (demo) {
      await mkdir(studio);
      let campaign;
      if (loginLink) {
        campaign = await generateDemo(await mkdtemp(join(root, "briefs-")), env);
        await closeLogin();
      }
      // The recording opens finished files in a second workspace, from its chat.
      await seedDemo(video ? empty : studio, campaign, { video });
    } else {
      await mkdir(design, { recursive: true });
      await mkdir(empty);
      await writeFile(
        join(studio, "README.md"),
        "# Studio\n\nTravel planner workspace for Artifacts QA.\n",
      );
      await seed(design);
      if (interactive)
        await cp(resolve("fixtures/lisbon"), join(studio, "artifacts/designs/lisbon"), {
          recursive: true,
        });
      await writeFile(manifest, sample);
    }
    if (review) {
      const git = (...args) => promisify(execFile)("git", args, { cwd: studio, env });
      await git("init", "-b", "main");
      await git("add", "README.md", "artifacts");
      await git(
        "-c",
        "user.name=QA",
        "-c",
        "user.email=qa@example.invalid",
        "commit",
        "--no-gpg-sign",
        "-m",
        "Start travel review",
      );
    }
  }
  if (resume) {
    const path = join(home, "config.json");
    const config = JSON.parse(await readFile(path, "utf8"));
    const next = claudeLogin(config, claudeEnv);
    if (next !== config) await writeFile(path, JSON.stringify(next));
  }
  if (stopping) throw new Error("Stopping QA");
  daemon = spawn("paseo", ["daemon", "run", "--home", home], {
    cwd: root,
    env: claudeToken && !upgrade ? { ...env, CLAUDE_CODE_OAUTH_TOKEN: claudeToken } : env,
    detached: true,
    stdio: ["ignore", "pipe", claudeToken ? "pipe" : "inherit"],
  });
  // Read whole lines so a token split across writes is still redacted.
  if (daemon.stderr)
    createInterface({ input: daemon.stderr }).on("line", line => console.error(redact(line)));
  closed = new Promise((resolve) => daemon.once("close", resolve));
  daemon.once("error", (error) => console.error(redact(error.message)));
  const address = await ready();
  if (upgrade) env.PASEO_LISTEN = address;
  const url = `http://${address}/`;
  // Paseo normalizes loopback to localhost and may probe its default port on failure.
  const policy = `connect-src 'self' ws://${address} ws://localhost:${new URL(url).port}`;
  await writeFile(
    index,
    source.replace(
      /<head>/i,
      `<head><meta http-equiv="Content-Security-Policy" content="${policy}">`,
    ),
  );
  const html = await (
    await fetch(url, { redirect: "error", signal: AbortSignal.timeout(5000) })
  ).text();
  if (
    !html.includes(policy) ||
    !html.includes(`window.__PASEO_INITIAL_DAEMON_CONNECTION__={"listen":"${address}"`)
  ) {
    throw new Error("Missing local web client or connection hint. Check ARTIFACTS_WEB_DIST.");
  }
  if (!resume) {
    const workspaces = demo
      ? [[studio, "Coast Line"], ...(video ? [[empty, "Opening weekend"]] : [])]
      : [[empty, "Sandbox"], [studio, "Studio"]];
    for (const [path, title] of workspaces) {
      await cli("workspace", "create", "--isolation", "local", "--path", path, "--title", title);
    }
    if (review) {
      await cli(
        "workspace",
        "create",
        "--isolation",
        "worktree",
        "--title",
        "Review",
        "--path",
        studio,
        "--mode",
        "branch-off",
        "--base",
        "refs/heads/main",
        "--new-branch",
        "review",
        "--worktree-slug",
        "review",
      );
    }
    if (gitInstall) {
      // A file URL asks Paseo for a clean Git checkout, excluding local build products.
      const ref = (await promisify(execFile)("git", ["rev-parse", "HEAD"])).stdout.trim();
      const repo = pathToFileURL(process.cwd()).href;
      console.log("paseo plugin install", repo, "--ref", ref);
      await cli("plugin", "install", repo, "--ref", ref);
    } else {
      await cli("plugin", "install", upgrade?.path ?? process.cwd());
    }
    if (process.argv.includes("--canvas")) {
      const path = process.env.ARTIFACTS_CANVAS_DIR;
      if (path) {
        const pkg = JSON.parse(await readFile(join(path, "package.json"), "utf8"));
        if (pkg.name !== "paseo-design-canvas" || pkg.version !== "0.5.0")
          throw Error("Expected Design Canvas 0.5.0");
      }
      await cli("plugin", "install", path ? resolve(path) : "npm:paseo-design-canvas@0.5.0");
    }
  }
  const plugins = JSON.parse(await cli("plugin", "ls", "--json"));
  const plugin = plugins.find((entry) => entry.id === "paseo-artifacts");
  if (plugin?.status !== "running") throw new Error(plugin?.error ?? "Plugin failed to start");
  console.log("paseo-artifacts running");
  if (
    process.argv.includes("--canvas") &&
    !plugins.some((p) => p.id === "design-canvas" && p.status === "running")
  )
    throw Error("Design Canvas is unavailable.");
  if (review || resume) {
    const workspaces = JSON.parse(await cli("workspace", "ls", "--json"));
    const worktree = workspaces.find((w) => w.name === "Review" && w.isolation === "worktree");
    if (worktree)
      console.log(`Review fixture: ${worktree.cwd}
When ready, archive ONLY the disposable Review workspace in a second terminal:
HOME='${root}' PASEO_HOME='${home}' PASEO_LISTEN='${address}' paseo workspace archive '${worktree.workspaceId}' --home '${home}'`);
  }
  if (resume || process.argv.includes("--keep"))
    console.log(
      "Resume after Ctrl+C with npm run qa -- --resume " + token + (loginLink ? " --agent" : "") + (claudeEnv ? " --claude-login" : ""),
    );
  if (upgrade) {
    await upgrade.run(url, cli);
  } else if (video) {
    const { recordDemo } = await import("./demo-video.mjs");
    await recordDemo(url);
  } else if (demo) {
    const { captureDemo } = await import("./demo-capture.mjs");
    await captureDemo(url);
  } else if (process.argv.includes("--smoke")) {
    if (interactive) {
      const { lisbon } = await import("./lisbon.mjs");
      await lisbon(url, studio);
    } else {
      const { smoke } = await import("./smoke.mjs");
      await smoke(url, manifest, sample);
    }
  } else {
    if (process.argv.includes("--disconnect")) {
      const { chromium } = await import("playwright-core");
      const { connection } = await import("./connection.mjs");
      // The launcher owns cleanup, including the shared-login link check.
      browser = await chromium.launch({
        channel: "chrome",
        headless: false,
        handleSIGINT: false,
        handleSIGTERM: false,
        handleSIGHUP: false,
      });
      const page = await browser.newPage({ viewport: null });
      const connect = await connection(page, url);
      await page.goto(url);
      commands = createInterface({ input: process.stdin });
      commands.on("SIGINT", stop);
      commands.on("line", async (line) => {
        if (!["offline", "online"].includes(line.trim())) return;
        const online = line.trim() === "online";
        await connect(online);
        console.log(online ? "QA Chrome can reconnect." : "QA Chrome disconnected.");
      });
      console.log(
        "Use the opened QA Chrome window. Enter offline or online here to test a disconnected send.",
      );
    }
    if (process.argv.includes("--desktop")) {
      const data = await mkdtemp(join(root, "electron-"));
      const desktopApp = spawn("/Applications/Paseo.app/Contents/MacOS/Paseo", [], {
        cwd: root,
        detached: true,
        stdio: "ignore",
        env: {
          ...env,
          PASEO_LISTEN: address,
          PASEO_ELECTRON_USER_DATA_DIR: data,
          PASEO_TEST_APP_NAME: "Artifacts QA",
        },
      });
      desktop = desktopApp;
      desktopClosed = new Promise((resolve) =>
        desktopApp.once("close", () => {
          desktop = undefined;
          stop();
          resolve();
        }),
      );
      desktopApp.once("error", (error) => console.error(error.message));
      console.log("Opening a separate Paseo desktop profile for " + address);
    }
    console.log(`${browser ? "In the QA window" : "Open " + url + " in a private window"}, allow Artifacts (paseo-artifacts) and choose Artifacts.
The Travel project has the sample design in Studio. Workshop has an empty workspace, Sandbox.
Temporary workspaces: ${studio} and ${empty}
To reload Artifacts on this QA instance only, run in another terminal while the agent is idle:
HOME='${root}' PASEO_HOME='${home}' PASEO_LISTEN='${address}' paseo plugin reload paseo-artifacts --home '${home}'
To break the sample manifest, run this in another terminal and click Refresh:
printf '{' > '${manifest}'
To repair, run this and click Retry:
printf '%s' '${sample}' > '${manifest}'
Close the tab and press Ctrl+C here to ${resume || process.argv.includes("--keep") ? "stop QA and keep its files" : "discard QA"}.`);
    await closed;
    if (!stopping) throw new Error("QA daemon exited unexpectedly.");
  }
} catch (error) {
  if (!stopping && claudeToken) throw new Error(redact(String(error)));
  if (!stopping) throw error;
} finally {
  stop();
  commands?.close();
  await browser?.close().catch(() => {});
  await desktopClosed;
  await closed;
  await closeLogin();
  try {
    await upgrade?.close();
  } finally {
    await release();
  }
}
