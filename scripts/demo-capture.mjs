import { launchChrome } from "./chrome.mjs";
import { createPaseoClient } from "@getpaseo/client";
import { designFormat, pinText, privateText, reviewId } from "./demo.mjs";
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";

const wide = { width: 1440, height: 960 };
const compact = { width: 390, height: 844 };

export async function captureDemo(url) {
  assert.equal(new URL(url).hostname, "127.0.0.1");
  assert.notEqual(new URL(url).port, "6767");
  await mkdir(".qa/demo", { recursive: true });
  // Give Ask an empty synthetic composer. No prompt is sent on this connection.
  const client = createPaseoClient({ url: url.replace("http:", "ws:") + "ws" });
  await client.connect();
  try {
    const [workspace] = (await client.workspaces.list()).entries;
    assert.equal(workspace.name, "Coast Line");
    await client.workspaces.ref(workspace.id).agents.create({
      agentId: reviewId,
      config: { provider: "codex/gpt-6-luna" },
      title: "Design review",
      metadata: { "paseo-artifacts.enabled": true, "paseo-artifacts.format": designFormat },
    });
  } finally {
    await client.close();
  }
  const browser = await launchChrome();
  try {
    const page = await browser.newPage({ viewport: wide });
    page.setDefaultTimeout(12000);
    const button = (name) => page.getByRole("button", { name, exact: true }).locator("visible=true");
    const text = (name) => page.getByText(name, { exact: true }).first();
    const picker = page.getByLabel("Artifact file", { exact: true });
    const choose = async (name) => {
      const option = picker.locator("option").filter({ hasText: name });
      await option.waitFor({ state: "attached" });
      await picker.selectOption(await option.getAttribute("value"));
    };
    const pair = async (name) => {
      await page.mouse.move(0, 0);
      for (const colorScheme of ["light", "dark"]) {
        await page.emulateMedia({ colorScheme });
        await page.evaluate(() => document.fonts.ready);
        await page.waitForTimeout(650);
        const path = `.qa/demo/${name}-${page.viewportSize().width}-${colorScheme}.png`;
        // The compact host header contains the computer name. Capture the editor below it.
        const phone = name === "document" && page.viewportSize().width === compact.width;
        const y = phone ? Math.floor((await picker.boundingBox()).y) - 5 : 0;
        if (phone) assert.ok(y >= 40);
        const visible = await page.evaluate((top) => Array.from(document.body.querySelectorAll("*"))
          .filter(el => !el.children.length && el.getBoundingClientRect().bottom > top)
          .map(el => el.innerText).join("\n"), y);
        if (privateText(visible)) throw Error("Possible host name, username or path in frame. Capture stopped.");
        await page.screenshot({ path, animations: "disabled",
          clip: phone ? { x: 0, y, width: compact.width, height: compact.height - y } : undefined });
        console.log("Captured", path);
      }
    };
    await page.goto(url);
    await button("Allow").first().click();
    await button("Artifacts").first().click();
    await text("Seat booking").waitFor();
    await text("Launch plan").waitFor();
    await text("Loading artifacts…").waitFor({ state: "hidden" });
    await page.getByTestId("spreadsheet-still").first().waitFor();
    await text("Usage").waitFor();
    await pair("library");
    await page.setViewportSize(compact);
    await pair("library");
    await page.setViewportSize(wide);
    await text("Seat booking").click();
    const board = page.locator("[data-art-board=booking]");
    const headline = board.frameLocator("iframe").getByRole("heading");
    await headline.waitFor();
    await button("Maximize pane").last().click();
    await page.waitForTimeout(700);
    const box = await board.boundingBox();
    const target = await headline.evaluate((el) => el.getBoundingClientRect().toJSON());
    const scale = box.width / 1024;
    await page.mouse.click(box.x + (target.left + 36) * scale, box.y + (target.top + 38) * scale);
    await button("Pin").click();
    await page.getByLabel("Pin comment").fill(pinText);
    await button("Add pin").click();
    await button("Pin 1").click();
    await text(pinText).waitFor();
    await pair(designFormat);
    await button("Ask about 1 pin").click();
    await text("1 pin is in the chat.").waitFor();
    if (await button("Maximize pane").last().isVisible()) await button("Maximize pane").last().click();

    await choose("Crew guide");
    await text("Before the first train").waitFor();
    await pair("document");
    await page.setViewportSize(compact);
    await pair("document");
    await page.setViewportSize(wide);
    await button("Artifact actions").click();
    await page.getByRole("menuitem", { name: "Edit source", exact: true }).click();
    await page.getByLabel("Markdown source").waitFor();
    await pair("source");
    await choose("Ticket sales");
    await page.locator('[data-cell="F18"]').click();
    assert.equal(await page.getByLabel("Cell input").inputValue(), "=SUM(F2:F17)");
    await pair("spreadsheet");
    await choose("Launch plan");
    await text("Slide 1 of 5").waitFor();
    await button("Slide 3 · Demand").click();
    await text("Slide 3 of 5").waitFor();
    // The first option is the whole slide. The second is its title.
    const title = page.getByRole("listbox", { name: "Part of the slide to ask about" }).getByRole("option").nth(1);
    const part = await title.getAttribute("aria-label");
    const at = await title.boundingBox();
    await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
    await page.getByRole("status").filter({ hasText: "Ask about: " + part }).waitFor();
    assert.ok(await button("Ask").isEnabled());
    await pair("slides");
    await button("Slide 1 · Overview").click();
    await text("Slide 1 of 5").waitFor();
    await button("Present").click();
    await page.getByRole("region", { name: "Slide 1 of 5" }).waitFor();
    await pair("present");
    await page.keyboard.press("Escape");
    await button("New tab").last().click();
    await page.getByRole("menuitem", { name: "Artifacts", exact: true }).click();
    await text("Open an artifact").waitFor();
    await text("Ticket sales").waitFor();
    await pair("chooser");
  } finally {
    await browser.close();
  }
}
