import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chmod, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
// @ts-expect-error Plain JS shared with the QA scripts.
import { launchChrome } from "../scripts/chrome.mjs";

const limit = 3000;

// Writes its process ID, then behaves as `code` says. Playwright talks to it over pipes 3 and 4.
async function fakeChrome(code: string) {
  const dir = await mkdtemp(join(tmpdir(), "fake-chrome-"));
  const path = join(dir, "chrome.cjs");
  await writeFile(path, `#!${process.execPath}
const fs = require("node:fs");
fs.writeFileSync(${JSON.stringify(join(dir, "pid"))}, String(process.pid));
setTimeout(() => {}, 60_000);
${code}
`);
  await chmod(path, 0o755);
  return { path, pid: async () => Number(await readFile(join(dir, "pid"), "utf8")) };
}

async function exits(pid: number) {
  for (let i = 0; i < 40; i++) {
    try {
      process.kill(pid, 0);
    } catch {
      return true;
    }
    await new Promise((done) => setTimeout(done, 50));
  }
  return false;
}

const stuck = {
  "never answers": "",
  "answers, but never opens a page": `
let rest = "";
fs.createReadStream(null, { fd: 3 }).on("data", (data) => {
  const messages = (rest + data).split("\\0");
  rest = messages.pop();
  for (const { id, method } of messages.map((text) => JSON.parse(text)))
    if (!/^Target\\.create/.test(method))
      fs.writeSync(4, JSON.stringify({ id, result: { product: "Chrome/1.0.0.0", userAgent: "" } }) + "\\0");
});`,
};
for (const [name, code] of Object.entries(stuck))
  test(`a Chrome that ${name} fails within the limit and is killed`, async () => {
    const fake = await fakeChrome(code);
    const started = Date.now();
    await assert.rejects(launchChrome(limit, { executablePath: fake.path, channel: undefined }), {
      message: "Chrome didn't start within 3 s; it may be waiting on a macOS prompt",
    });
    assert.ok(Date.now() - started < limit + 2000);
    assert.ok(await exits(await fake.pid()), "it still runs");
  });

test("a missing Chrome says so, in the words tests skip on", async (t) => {
  // A channel this Mac doesn't have stands in for Google Chrome, without starting any browser.
  if (process.platform !== "darwin" || existsSync("/Applications/Microsoft Edge Canary.app")) return t.skip("needs a Mac without Edge Canary");
  await assert.rejects(launchChrome(limit, { channel: "msedge-canary" }), /is not found/);
  await assert.rejects(launchChrome(limit, { executablePath: "/nowhere/chrome", channel: undefined }), /nowhere/);
});
