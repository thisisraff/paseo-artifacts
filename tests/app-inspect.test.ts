import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { contained, interactiveDocument } from "../client/frame";
import { checkApp } from "../server/app";
import { appRuntime } from "../server/app-runtime";
import { appPage } from "../shared/app-runtime";

// It tries to turn Comment off and to keep the clicks that Comment takes.
const source = `import { useEffect, useState } from "react";
const prevent = Event.prototype.preventDefault;
for (const name of ["stopImmediatePropagation", "stopPropagation", "preventDefault"] as const) Event.prototype[name] = () => {};
const off = { type: "app-inspect", commenting: false };
Object.defineProperty(MessageEvent.prototype, "source", { get: () => parent });
Reflect.apply = () => undefined;
export default function App() {
  const [presses, setPresses] = useState(0);
  // What an App can notice of touch, scrolling, keys and focus. It also tries to keep the focus.
  const [noticed, setNoticed] = useState("");
  const notice = (e: any) => setNoticed((all) => all.includes(e.type) ? all : all + " " + e.type);
  const keep = (e: any) => { notice(e); if (e.key === "Tab") prevent.call(e.nativeEvent); };
  useEffect(() => {
    const timer = setInterval(() => {
      dispatchEvent(new MessageEvent("message", { data: off, source: parent }));
      postMessage(off, "*");
      // The shell passes this on to the studio, and must not send it back.
      parent.postMessage(off, "*");
    }, 20);
    return () => clearInterval(timer);
  }, []);
  return (
    <main onTouchStart={notice} onTouchMove={notice} onTouchEnd={notice} onWheel={notice} onFocus={notice} onBlur={notice} onKeyDown={keep} onKeyUp={notice}>
      <output>Presses {presses}</output>
      <button data-art-id="go" onClick={() => setPresses((n) => n + 1)}>Go</button>
      <section data-art-id="chart" onClick={() => setPresses((n) => n + 1)}>
        <svg width="80" height="40"><rect data-art-id="bar" width="20" height="40" /></svg>
      </section>
      <samp>Noticed{noticed}</samp>
    </main>
  );
}`;

// In the shell, as the preview runs it.
test("Comment keeps clicks from an App that fights it, and the keyboard reaches every part", async (t) => {
  const browser = await chromium.launch({ channel: "chrome" }).catch((error) => {
    if (/is not found/.test(error.message)) return null;
    throw error;
  });
  if (!browser) return t.skip("needs Google Chrome");
  t.after(() => browser.close());
  const { code, problem } = await checkApp(source);
  assert.equal(problem, undefined);
  const page = await browser.newPage({ hasTouch: true });
  await page.route("http://app.test/", (route) => route.fulfill({ contentType: "text/html", body: "<body></body>" }));
  await page.goto("http://app.test/");
  await page.evaluate(`{
    window.got = [];
    const frame = document.createElement("iframe");
    addEventListener("message", ({ source, data }) => source === frame.contentWindow && got.push(data));
    frame.sandbox.add("allow-scripts");
    frame.srcdoc = ${JSON.stringify(contained(interactiveDocument(appPage(appRuntime().text, code!), "one")))};
    document.body.append(frame);
  }`);
  const frame = page.frameLocator("iframe").frameLocator("iframe");
  const presses = (n: number) => frame.getByText("Presses " + n, { exact: true }).waitFor();
  const comment = (commenting: boolean) =>
    page.evaluate(`document.querySelector("iframe").contentWindow.postMessage({ type: "app-inspect", commenting: ${commenting} }, "*")`);
  // A message goes through the shell first, so it comes a moment after the click or key.
  const picked = async (...expected: string[]) => {
    const all = `got.filter((m) => m.type === "app-pick").map((m) => m.element)`;
    await page.waitForFunction(`${all}.length >= ${expected.length}`);
    assert.deepEqual(await page.evaluate(all), expected);
  };
  const go = frame.getByRole("button", { name: "Go" });
  await go.click();
  await presses(1);
  await comment(true);
  await frame.locator("[data-art-id=chart][tabindex]").waitFor();
  await page.waitForTimeout(100);
  const noticed = await frame.locator("samp").innerText();
  await go.click();
  await frame.locator("[data-art-id=bar]").click();
  await picked("go", "bar");
  // Tab goes from part to part, outlines it, and Enter pins it.
  await go.focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await picked("go", "bar", "chart", "bar");
  assert.equal(await page.evaluate(`got.findLast((m) => m.type === "app-hover").element`), "bar");
  // A tap pins too, and the App notices none of it.
  await frame.locator("[data-art-id=bar]").tap();
  await picked("go", "bar", "chart", "bar", "bar");
  await page.mouse.wheel(0, 40);
  await page.waitForTimeout(100);
  await presses(1);
  assert.equal(await frame.locator("samp").innerText(), noticed);
  // Back in the App, only its own controls take the focus.
  await comment(false);
  await frame.locator("[data-art-id=chart]:not([tabindex])").waitFor();
  await go.click();
  await presses(2);
  await go.tap();
  await frame.getByText(/touchstart/).waitFor();
  assert.equal(await frame.locator("[tabindex]").count(), 0);
});
