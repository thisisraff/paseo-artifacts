import assert from "node:assert/strict";
import { launchChrome } from "./chrome.mjs";
import { createPaseoClient } from "@getpaseo/client";
import { screencast } from "./demo-film.mjs";
import { crewQuestion, forRecording, pinText, playbackLabel, playbackProvider } from "./demo.mjs";

// CDP doesn't include the hardware pointer. Mirror mouse events in this
// disposable page so viewers can follow the actual clicks, including on pins.
async function pointer(page) {
  await page.evaluate(({ id, label }) => {
    // Existing chats display the raw provider slug. In the recording only,
    // show our synthetic provider's display label wherever that slug appears.
    function relabel(node) {
      if (node.nodeType === Node.TEXT_NODE && node.data.includes(id))
        node.data = node.data.replaceAll(id, label);
      else for (const child of node.childNodes) relabel(child);
    }
    new MutationObserver(records => {
      for (const record of records) {
        if (record.type === "characterData") relabel(record.target);
        for (const node of record.addedNodes) relabel(node);
      }
    }).observe(document.body, { subtree: true, childList: true, characterData: true });
    relabel(document.body);
    const cursor = document.createElement("div");
    cursor.style.cssText = "position:fixed;top:0;left:0;z-index:2147483647;pointer-events:none;filter:drop-shadow(0 1px 2px #0006)";
    cursor.innerHTML = '<svg width="21" height="27" viewBox="0 0 21 27"><path d="M2 2L2 22L7 17L11 25L15 23L11 15H19Z" stroke="white" stroke-width="1.5" fill="#152023"/></svg>';
    document.body.append(cursor);
    document.addEventListener("mousemove", e => {
      cursor.style.transform = "translate(" + (e.clientX-2) + "px," + (e.clientY-2) + "px)";
    }, true);
    document.addEventListener("mousedown", () => {
      const ring = document.createElement("div");
      ring.style.cssText = "position:absolute;left:-16px;top:-16px;width:36px;height:36px;border:3px solid #29966d;border-radius:50%";
      cursor.append(ring);
      ring.animate([{ transform: "scale(.25)" }, { transform: "scale(1.2)", opacity: 0 }],
        { duration: 480 }).finished.then(() => ring.remove());
    }, true);
  }, { id: playbackProvider, label: playbackLabel });
}

export async function recordDemo(url) {
  assert.equal(new URL(url).hostname, "127.0.0.1");
  assert.notEqual(new URL(url).port, "6767");
  // This local ACP agent plays back reviewed Northwind content, without credentials.
  const client = createPaseoClient({ url: url.replace("http:", "ws:") + "ws" });
  await client.connect();
  try {
    const { entries } = await client.workspaces.list();
    const chat = (name, title, prompt) => client.workspaces
      .ref(entries.find(workspace => workspace.name === name).id)
      .agents.create({ config: { provider: playbackProvider + "/northwind" }, title, prompt });
    await chat("Coast Line", "Design studio");
    await chat("Opening weekend", "Platform crew", crewQuestion);
  } finally {
    await client.close();
  }
  const browser = await launchChrome();
  try {
    // Give the pin and composer more space at README playback widths.
    const page = await browser.newPage({
      viewport: { width: 1280, height: 800 }, colorScheme: "light",
    });
    page.setDefaultTimeout(12000);
    const button = name => page.getByRole("button", { name, exact: true }).locator("visible=true").last();
    const text = name => page.getByText(name, { exact: true }).locator("visible=true").last();
    const wait = ms => page.waitForTimeout(ms);
    const move = async (x, y) => {
      await page.mouse.move(x, y, { steps: 22 });
      await wait(180);
    };
    const click = async el => {
      await el.waitFor();
      const b = await el.boundingBox();
      await move(b.x + b.width/2, b.y + b.height/2);
      await el.click();
      await wait(440);
      forRecording(await page.locator("body").innerText());
    };
    const picker = page.getByLabel("Artifact file", { exact: true }).locator("visible=true");
    const choose = async title => {
      const option = picker.locator("option").filter({ hasText: title });
      const b = await picker.boundingBox();
      await move(b.x + b.width - 12, b.y + b.height/2);
      await picker.selectOption(await option.getAttribute("value"));
      await wait(700);
    };
    await page.goto(url);
    await button("Allow").click();
    await button("Artifacts").click();
    await text("Launch plan").waitFor();
    await text("Usage").waitFor();
    await text("Loading artifacts…").waitFor({ state: "hidden" });
    // Hovering a workspace would show the computer's name and folder.
    await page.addStyleTag({ content: "[data-testid=workspace-hover-card]{display:none!important}" });
    await pointer(page);
    await move(1090, 565);
    await screencast(page, async shortenWait => {
      await wait(2400);
      await click(button("New artifact"));
      const brief = page.getByLabel("Describe your artifact");
      await brief.evaluate(input => { input.spellcheck = false; });
      await brief.pressSequentially(forRecording("Design a summer booking page for Northwind. Port Azure to Pine Bay, 54 minutes, $28. Include a coastal illustration."), { delay: 20 });
      await wait(300);
      await click(page.getByRole("radio", { name: "Design", exact: true }));
      for (const [name, value] of [["Project", "Northwind"], ["Workspace", "Coast Line"], ["Chat", "Design studio"]]) {
        await click(page.getByRole("button", { name: new RegExp("^" + name + ", ") }));
        await click(page.getByRole("menuitemradio", { name: value, exact: true }));
      }
      await page.getByText(/Recorded agent · northwind/i).first().waitFor();
      // Time to read the three inputs.
      await wait(2000);
      await click(button("Create"));
      console.log("Brief submitted");
      const board = page.locator("[data-art-board=booking]");
      const heading = board.frameLocator("iframe").getByRole("heading");
      const headline = part => heading.filter({ hasText: part }).waitFor();
      await shortenWait(() => headline("Coast calls"));
      await click(button(/^Zoom, /));
      await click(page.getByRole("menuitem", { name: "Fit", exact: true }));
      await wait(2400);
      await click(button("Maximize pane"));
      await wait(1400);
      const b = await board.boundingBox();
      const r = await heading.evaluate(el => el.getBoundingClientRect().toJSON());
      await move(b.x + (r.x + 155) * b.width / 1024, b.y + (r.y + 40) * b.width / 1024);
      await page.mouse.down();
      await page.mouse.up();
      await wait(800);
      await click(button("Pin"));
      const pin = page.getByLabel("Pin comment");
      await pin.pressSequentially(forRecording(pinText), { delay: 58 });
      await wait(850);
      await click(button("Add pin"));
      await button("Pin 1").waitFor();
      await wait(1600);
      await click(button("Restore pane"));
      await click(button("Ask · 1"));
      await text("1 pin is in the chat.").waitFor();
      await page.waitForFunction(() => document.activeElement.matches("textarea, [contenteditable=true]"));
      console.log("Pin attached");
      await wait(900);
      await page.keyboard.type(forRecording("Apply the pin and keep the illustration."), { delay: 57 });
      await wait(700);
      await page.keyboard.press("Enter");
      // Sending closes the note, well before its own timer.
      await text("1 pin is in the chat.").waitFor({ state: "hidden", timeout: 1000 });
      await headline("54 minutes.");
      await click(button("Pin 1"));
      await page.getByText(/Agent · Added the 54-minute journey/).first().waitFor();
      await wait(2250);
      console.log("Revision applied and resolved");
      await click(button("Undo revision"));
      await headline("Coast calls");
      await wait(2000);
      await click(button("Redo revision"));
      await headline("54 minutes.");
      await wait(2700);
      console.log("Undo and redo verified");
      // This workspace shows only its chat. + opens the chooser beside it.
      await click(text("Opening weekend"));
      await text(crewQuestion).waitFor();
      await wait(2400);
      await click(button("New tab"));
      await wait(700);
      await click(page.getByRole("menuitem", { name: "Artifacts", exact: true }));
      await text("Open an artifact").waitFor();
      console.log("Artifacts opened from +");
      await wait(2400);
      await click(page.getByRole("button", { name: /^Crew guide · / }));
      await button("Artifact actions").waitFor();
      await text(crewQuestion).waitFor();
      await wait(2800);
      // Widen the side pane once, for the spreadsheet and slides.
      await move(800, 560);
      await page.mouse.down();
      await page.mouse.move(670, 560, { steps: 22 });
      await page.mouse.up();
      assert((await picker.boundingBox()).x < 720, "The divider didn't move.");
      await wait(500);
      await choose("Ticket sales");
      await click(page.locator('[data-cell="F18"]'));
      assert.equal(await page.getByLabel("Cell input").inputValue(), "=SUM(F2:F17)");
      await wait(2400);
      await choose("Launch plan");
      await click(button("Slide 3 · Demand"));
      await wait(2400);
      await click(button("Slide 1 · Overview"));
      await click(button("Present"));
      for (const slide of [1, 2, 3]) {
        if (slide > 1) await page.keyboard.press("ArrowRight");
        await page.getByRole("region", { name: "Slide " + slide + " of 5" }).waitFor();
        await wait(1050);
      }
      console.log("Presented Northwind");
    });
  } finally {
    await browser.close();
  }
}
