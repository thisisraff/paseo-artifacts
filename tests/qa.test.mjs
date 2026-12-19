import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdir, mkdtemp, readFile, readdir, symlink, rm, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { claudeLogin } from "../scripts/claude-login.mjs";
import { profile } from "../scripts/profile.mjs";

test("QA passes Claude OAuth only in the daemon environment and redacts diagnostic output", async t => {
  const root = await mkdtemp(join(tmpdir(), "qa-launch-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const web = join(root, "dist");
  await mkdir(web);
  await writeFile(join(web, "index.html"), "<head></head>");
  // Exit before listening. No server, network, credentials or Claude CLI needed.
  await writeFile(join(root, "paseo"), `#!/usr/bin/env node
    const { createHash } = require("node:crypto");
    const token = process.env.CLAUDE_CODE_OAUTH_TOKEN;
    console.error("daemon", process.argv.slice(2, 4).join(" "));
    console.error("received", token ? createHash("sha256").update(token).digest("hex") : "unset");
    if (token) {
      console.log(token);
      process.stderr.write("config=" + token.slice(0, 5));
      setTimeout(() => console.error(token.slice(5) + " " + token), 10);
    }
  `, { mode: 0o700 });
  const fake = "test-token-not-real";
  for (const value of [undefined, fake]) {
    const result = spawnSync(process.execPath, ["scripts/qa.mjs", "--keep"], {
      env: {
        HOME: root, TMPDIR: root, PATH: root + ":" + process.env.PATH,
        ARTIFACTS_WEB_DIST: web, CLAUDE_CODE_OAUTH_TOKEN: value,
      },
      encoding: "utf8", timeout: 15000,
    });
    assert.ifError(result.error);
    const output = result.stdout + result.stderr;
    assert.ok(!output.includes(fake), "credential exposed in QA output");
    assert.match(output, /daemon daemon run/);
    assert.ok(output.includes("received " + (value ? createHash("sha256").update(fake).digest("hex") : "unset")));
    if (value) assert.match(output, /config=\[redacted\] \[redacted\]/);
    assert.match(output, /QA daemon exited before publishing/);
  }
  const files = await readdir(root, { recursive: true, withFileTypes: true });
  assert.equal(files.filter(file => file.name === "config.json").length, 2);
  for (const file of files.filter(file => file.isFile())) {
    assert.ok(!(await readFile(join(file.parentPath, file.name))).includes(fake), "credential written to disk");
  }
});

test("resume accepts only a stopped, marked QA profile in tmp and rejects redirected homes", async () => {
  await assert.rejects(profile(["--resume", "../live"]));
  const { root, release, token } = await profile(["--keep"]);
  try {
    await mkdir(join(root, ".paseo"));
    await assert.rejects(profile(["--resume", token]));
    await release();
    const resumed = await profile(["--resume", token]);
    assert.equal(resumed.root, root);
    await resumed.release();
    await rm(join(root, ".paseo"), { recursive: true });
    await symlink(root, join(root, ".paseo"));
    await assert.rejects(profile(["--resume", token]));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Claude login changes only that provider's HOME and USER and is removed without the flag", () => {
  const config = { version: 1, agents: { providers: { claude: { enabled: true, env: { KEEP: "1" } }, codex: { enabled: false } } } };
  const before = structuredClone(config);
  const login = { HOME: "/real", USER: "someone" };
  const on = claudeLogin(config, login);
  assert.deepEqual(on, {
    version: 1,
    agents: { providers: { claude: { enabled: true, env: { KEEP: "1", ...login } }, codex: { enabled: false } } },
  });
  assert.deepEqual(config, before);
  assert.deepEqual(claudeLogin(on), before);
  assert.deepEqual(claudeLogin({ version: 1 }, login), {
    version: 1, agents: { providers: { claude: { env: login } } },
  });
  // Nothing to remove leaves the same object, so a resume rewrites nothing.
  assert.equal(claudeLogin(config), config);
});

test("--claude-login writes the QA config, survives resume and is refused where it can't apply", async t => {
  const root = await mkdtemp(join(tmpdir(), "qa-login-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const web = join(root, "dist");
  await mkdir(web);
  await writeFile(join(web, "index.html"), "<head></head>");
  // Exit before listening. Only the daemon's own environment is reported.
  await writeFile(join(root, "paseo"), `#!/usr/bin/env node
    console.error("HOME=" + process.env.HOME, "PASEO_HOME=" + process.env.PASEO_HOME);
  `, { mode: 0o700 });
  const run = (args, token) => {
    const result = spawnSync(process.execPath, ["scripts/qa.mjs", ...args], {
      env: {
        HOME: root, TMPDIR: root, PATH: root + ":" + process.env.PATH,
        ARTIFACTS_WEB_DIST: web, CLAUDE_CODE_OAUTH_TOKEN: token,
      },
      encoding: "utf8", timeout: 15000,
    });
    assert.ifError(result.error);
    return result.stdout + result.stderr;
  };
  const profiles = async () => (await readdir(root)).filter(name => name.startsWith("artifacts-qa-"));

  for (const args of [["--upgrade-from", "abcdef1"], ["--demo", "--video"], ["--smoke"], ["--lisbon", "--smoke"]])
    assert.match(run([...args, "--claude-login"]), /--claude-login can't be combined with/);
  const both = run(["--claude-login"], "test-token-not-real");
  assert.match(both, /either --claude-login or CLAUDE_CODE_OAUTH_TOKEN/);
  assert.ok(!both.includes("test-token-not-real"));
  assert.deepEqual(await profiles(), []);

  const output = run(["--keep", "--claude-login"]);
  const [name] = await profiles();
  const qa = join(root, name);
  assert.ok(output.includes(`HOME=${qa} PASEO_HOME=${join(qa, ".paseo")}`), output);
  const path = join(qa, ".paseo", "config.json");
  const providers = async () => JSON.parse(await readFile(path, "utf8")).agents?.providers;
  assert.deepEqual(await providers(), { claude: { env: { HOME: root, USER: userInfo().username } } });

  // A kept profile must not go on using the login unless asked again.
  run(["--resume", name.slice(-6)]);
  assert.deepEqual(await providers(), { claude: { env: {} } });
  run(["--resume", name.slice(-6), "--claude-login"]);
  assert.deepEqual(await providers(), { claude: { env: { HOME: root, USER: userInfo().username } } });
});
