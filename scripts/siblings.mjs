import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

// Synthetic 3x2 design. The infinite loop is opt-in only, for a disposable
// browser process with an independent watchdog. Smoke uses the bounded stall.
export async function seedSiblings(studio, { hang = false } = {}) {
  const dir = join(studio, "artifacts/designs/siblings");
  await mkdir(dir, { recursive: true });
  const boards = ["busy", "one", "two", "three", "click", "reference"].map((id, i) => ({
    id,
    title: id,
    file: id + ".html",
    ...(id === "reference" ? {} : { mode: "interactive" }),
    width: 1200,
    height: 800,
    x: (i % 3) * 1300,
    y: Math.floor(i / 3) * 940,
  }));
  for (const { id, file, mode } of boards) {
    const stall =
      id === "busy" ? "const end=performance.now()+8000;while(performance.now()<end){}" : "";
    const loop =
      id === "click" && hang
        ? 'document.querySelector("button").onclick=()=>{console.log("QA loop started");for(;;){}};'
        : "";
    const script = mode
      ? `<script>${stall}document.querySelector("button").onclick=e=>e.target.textContent="OK";${loop}</script>`
      : "";
    await writeFile(
      join(dir, file),
      `<html><body><h1 data-art-id="title">${id}</h1><button data-art-id="count">Count</button>${script}</body></html>`,
    );
  }
  await writeFile(join(dir, "design.json"), JSON.stringify({ title: "Siblings", boards }));
}

export async function verifySiblings(page, shot, { hang = false } = {}) {
  const button = (name) => page.getByRole("button", { name, exact: true }).first();
  const live = page.getByTestId("interactive-preview");
  const side = (id) => page.locator('[data-art-board="' + id + '"]');
  const reference = side("reference").locator("iframe").contentFrame();
  await page.evaluate(() => {
    window.failedStatic = false;
    new MutationObserver(() => {
      if (document.body.innerText.includes("Preview failed")) window.failedStatic = true;
    }).observe(document.body, { subtree: true, childList: true });
  });
  const checkStatic = async () => {
    await reference.getByText("reference").waitFor();
    assert.equal(await page.evaluate(() => window.failedStatic), false);
  };
  await side("busy").getByTestId("interactive-preview").waitFor();
  assert.equal(await live.count(), 1);
  assert.ok((await button("Stop").boundingBox()).height >= 28);
  await page.getByText(/too long to start/).waitFor();
  assert.equal(await live.count(), 0);
  await checkStatic();
  await shot("six-timeout");
  console.log("Eight-second startup stall timed out. Static reference responsive");
  const start = async (id) => {
    await button("Run " + id).click();
    const frame = side(id).getByTestId("interactive-preview");
    await frame.waitFor();
    await page.getByText("Starting preview…").waitFor({ state: "detached" });
    assert.equal(await live.count(), 1);
    return frame.contentFrame().frameLocator("iframe").locator("button");
  };
  const exercise = async (id) => {
    const el = await start(id);
    await el.evaluate((b) => b.click());
    assert.equal(await el.textContent(), "OK");
    await checkStatic();
    console.log("Responsive board", id);
  };
  await exercise("one");
  if (hang) {
    const trigger = await start("click");
    await page.waitForTimeout(600);
    const started = page.waitForEvent("console", {
      predicate: (m) => m.text() === "QA loop started",
    });
    await trigger.evaluate((b) => {
      setTimeout(() => b.click(), 50);
    });
    await started;
    await page.waitForTimeout(1000);
    console.log("Click loop started. Host still responsive", await page.evaluate(() => true));
    const t = Date.now();
    await button("Stop").click();
    await live.waitFor({ state: "detached" });
    await checkStatic();
    console.log("Stop to responsive static reference", Date.now() - t, "ms");
    await shot("six-stop");
  }
  await exercise("two");
  await exercise("three");
  await shot("six-ready");
}

// Opt in only with a disposable profile and external process watchdog.
// Neither repro should require a manual Retry or an extra page reload.
export async function seedHangCases(studio) {
  await seedSiblings(studio, { hang: true });
  const designs = join(studio, "artifacts/designs");
  const folder = join(designs, "hang");
  await mkdir(folder, { recursive: true });
  const html =
    '<html><body><button data-art-id="hang">Hang</button><script>document.querySelector("button").onclick=()=>{while(true){}}</script></body></html>';
  await writeFile(
    join(designs, "siblings/busy.html"),
    '<html><body><main data-art-id="ready">Ready</main></body></html>',
  );
  await writeFile(join(folder, "click.html"), html);
  await writeFile(
    join(folder, "design.json"),
    JSON.stringify({
      title: "Solo hang",
      boards: [{ id: "click", mode: "interactive", file: "click.html", width: 1000, height: 700 }],
    }),
  );
}

export async function verifyHangCases(page, shot, { retain = false } = {}) {
  const live = page.getByTestId("interactive-preview");
  const click = (name) => page.getByRole("button", { name, exact: true }).first().click();
  const choose = async (name) => {
    await page.getByRole("combobox", { name: "Artifact file" }).click();
    await page.getByRole("option", { name }).click();
  };
  const results = [];
  for (const name of ["siblings", "solo"]) {
    if (name === "siblings") {
      await live.contentFrame().frameLocator("iframe").locator("main").waitFor();
      assert.equal(await page.locator("[data-art-board] [role=alert]").count(), 0);
      await click("Run click");
    } else {
      await choose(/Solo hang/);
    }
    const hang = live.contentFrame().frameLocator("iframe").locator("button");
    await hang.waitFor();
    if (name === "siblings")
      await page
        .locator('[data-art-board="reference"] iframe')
        .contentFrame()
        .locator("h1")
        .waitFor();
    await page.waitForTimeout(2500);
    // Optional worst case: another host panel shares the same renderer.
    // Hold a blank sibling beyond BOTH startup deadlines, then release it.
    if (retain)
      await page.evaluate(() => {
        const other = document.createElement("iframe");
        other.id = "other-panel";
        other.hidden = true;
        other.sandbox = "allow-scripts";
        other.srcdoc = "<p>Other panel</p>";
        document.body.appendChild(other);
      });
    await page.waitForTimeout(250);
    await hang.evaluate((b) => setTimeout(() => b.click(), 50));
    await page.waitForTimeout(2000);
    const hung = await Promise.race([
      hang.evaluate(() => false).catch(() => false),
      page.waitForTimeout(1500).then(() => true),
    ]);
    assert.ok(hung, "loop did not hang");
    console.log(name, "loop confirmed");
    await page.evaluate(() => {
      window.recovery = [];
      new MutationObserver(() => {
        const t = document.body.innerText;
        for (const word of [
          "Waiting for the previous preview",
          "Preview failed",
          "too long to start",
          "still be stopping",
        ]) {
          if (t.includes(word) && !window.recovery.includes(word)) window.recovery.push(word);
        }
      }).observe(document.body, { subtree: true, childList: true, characterData: true });
    });
    const start = Date.now();
    if (retain)
      await page.evaluate(() =>
        setTimeout(() => document.getElementById("other-panel").remove(), 10500),
      );
    await click("Stop");
    if (name === "solo") {
      await choose(/Lisbon workspace/);
    }
    if (retain) {
      await page.waitForTimeout(8250);
      assert.equal(await live.count(), 0);
      assert.equal(await page.locator('[data-art-board="reference"] iframe').count(), 0);
      await shot(name + "-waiting");
    }
    const target =
      name === "solo"
        ? live.contentFrame().frameLocator("iframe").locator(".stop").first()
        : page.locator('[data-art-board="reference"] iframe').contentFrame().locator("h1");
    const success = await target.waitFor({ timeout: 24000 }).then(
      () => true,
      () => false,
    );
    const messages = await page.evaluate(() => window.recovery);
    console.log(name, "responded", success, "after", Date.now() - start, "ms", messages);
    await shot(name);
    results.push(
      success &&
        messages.includes("Waiting for the previous preview") &&
        !messages.some((m) => !m.startsWith("Waiting")),
    );
  }
  assert.deepEqual(results, [true, true]);
}
