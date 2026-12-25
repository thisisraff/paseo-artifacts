import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { checkApp } from "../server/app";
import { appRuntime } from "../server/app-runtime";
import { appPage } from "../shared/app-runtime";

const source = `import { useRef, useState } from "react";
export default function App() {
  const [log, setLog] = useState<string[]>([]);
  const form = useRef<HTMLFormElement>(null);
  const say = (text: string) => setLog((all) => [...all, text]);
  return (
    <main>
      <form ref={form} onSubmit={(e) => { e.preventDefault(); say("full " + new FormData(e.currentTarget).get("name")); }}>
        <input name="name" aria-label="Name" required /><input aria-label="Other" />
        <button>Add</button><button type="button">Plain</button>
        <button onClick={(e) => { e.preventDefault(); say("stopped"); }}>Stopped</button>
        <button onClick={(e) => e.stopPropagation()}>Quiet</button>
      </form>
      <button onClick={() => form.current!.requestSubmit()}>Outside</button>
      <form onSubmit={(e) => { e.preventDefault(); say("single"); }}><input aria-label="Single" /></form>
      <form action={(data) => say("action " + data.get("city"))}><input name="city" aria-label="City" /><button>Go</button></form>
      <output>{log.join(", ")}</output>
    </main>
  );
}`;

test("a form reaches the App, although the sandbox blocks submitting", async (t) => {
  const browser = await chromium.launch({ channel: "chrome" }).catch((error) => {
    if (/is not found/.test(error.message)) return null;
    throw error;
  });
  if (!browser) return t.skip("needs Google Chrome");
  t.after(() => browser.close());
  const { code, problem } = await checkApp(source);
  assert.equal(problem, undefined);
  const page = await browser.newPage();
  await page.route("http://app.test/", (route) => route.fulfill({ contentType: "text/html", body: "<body></body>" }));
  await page.goto("http://app.test/");
  await page.evaluate(`{
    const frame = document.createElement("iframe");
    frame.sandbox.add("allow-scripts");
    frame.srcdoc = ${JSON.stringify(appPage(appRuntime().text, code!))};
    document.body.append(frame);
  }`);
  const frame = page.frameLocator("iframe");
  const press = (name: string) => frame.getByRole("button", { name, exact: true }).click();
  const log = (text: string) => frame.locator("output").getByText(text, { exact: true }).waitFor();
  // Required and empty, so this one doesn't arrive.
  await press("Add");
  await frame.getByLabel("Name").fill("Ada");
  await press("Add");
  await log("full Ada");
  await frame.getByLabel("Name").press("Enter");
  await log("full Ada, full Ada");
  await press("Plain");
  await press("Stopped");
  await press("Quiet");
  await press("Outside");
  await log("full Ada, full Ada, stopped, full Ada, full Ada");
  await frame.getByLabel("Single").press("Enter");
  await frame.getByLabel("City").fill("Oslo");
  await press("Go");
  await log("full Ada, full Ada, stopped, full Ada, full Ada, single, action Oslo");
});
