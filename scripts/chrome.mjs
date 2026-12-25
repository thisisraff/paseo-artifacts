import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright-core";

// Starts Chrome for tests and QA scripts. One that gets stuck is killed, with a clear message.
// Playwright's own launch limit isn't enough: it asks a stuck Chrome to close and waits for that.
// Chrome can also answer the launch and then never open a page, which has no limit at all.
export async function launchChrome(limit = 30_000, { args = [], ...options } = {}) {
  // Playwright doesn't say which process is the browser it launched, so mark this one.
  // Chrome ignores a switch it doesn't know.
  const mark = "--artifacts-launch=" + randomUUID();
  const kill = () => {
    const processes = execFileSync("ps", ["-axww", "-o", "pid=,args="], { encoding: "utf8", maxBuffer: 1e8 });
    for (const line of processes.split("\n"))
      if (line.includes(mark))
        try {
          // Playwright gives Chrome its own process group, which holds its helpers too.
          process.kill(-parseInt(line), "SIGKILL");
        } catch {
          // A helper, or already gone.
        }
  };
  const opened = async () => {
    const browser = await chromium.launch({ channel: "chrome", ...options, args: [...args, mark], timeout: 0 });
    await (await browser.newPage()).close();
    return Object.assign(browser, { kill });
  };
  let timer;
  const stuck = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(Error(`Chrome didn't start within ${limit / 1000} s; it may be waiting on a macOS prompt`));
      kill();
    }, limit);
  });
  try {
    return await Promise.race([opened(), stuck]);
  } finally {
    clearTimeout(timer);
  }
}
