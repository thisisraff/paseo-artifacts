import { chmod, readFile, mkdir, readdir, rename, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { strict as assert } from "node:assert";
import { connection } from "./connection.mjs";
import { launchChrome } from "./chrome.mjs";

export async function smoke(url, manifest, sample) {
  const browser = await launchChrome();
  try {
    const page = await browser.newPage({ colorScheme: "light" });
    page.setDefaultTimeout(15000);
    const button = (name) => page.getByRole("button", { name, exact: true });
    // The rarely used actions sit in a menu.
    const act = async (name, menu = "Artifact actions") => {
      await button(menu).click();
      await page.getByRole("menuitem", { name, exact: true }).click();
    };
    const zoom = async (name) => {
      await button(/^Zoom, /).click();
      await page.getByRole("menuitem", { name, exact: true }).click();
      if (name.startsWith("Zoom")) await page.keyboard.press("Escape");
    };
    const visible = (text) => page.getByText(text, { exact: true }).first().waitFor();
    const capture = async (name) => {
      await page.screenshot({ path: `.qa/chrome-${name}.png` });
      console.log(`Captured ${name}`);
    };
    const connect = await connection(page, url);
    await page.goto(url);
    await visible("Artifacts (paseo-artifacts)");
    await button("Allow").click();
    await button("Artifacts").first().click();
    await visible("Travel planner");
    await page.getByRole("button", { name: /Design Travel planner Travel \/ Studio/ }).waitFor();
    await button("Manage Travel planner Travel / Studio").click();
    await button("Continue in…").click();
    await button("Workshop / Sandbox").waitFor();
    assert.equal(await button("Travel / Studio").count(), 0);
    assert.ok((await button("Cancel").boundingBox()).y > (await button("Workshop / Sandbox").boundingBox()).y);
    await button("Cancel").click();
    await button("Back to gallery").click();
    const search = page.getByRole("searchbox", { name: "Search artifacts" });
    await page.keyboard.press("/");
    assert.ok(await search.evaluate((input) => input === document.activeElement));
    await search.fill("trável planner");
    await page.getByRole("button", { name: /Design Travel planner .*Title Travel planner/ }).waitFor();
    await visible("1 result");
    await search.fill("missing itinerary");
    await visible("No results for “missing itinerary”");
    await page.keyboard.press("Escape");
    await visible("Recent");
    assert.equal(await search.inputValue(), "");
    await button("New artifact").click();
    const item = (name) => page.getByRole("menuitemradio", { name, exact: true });
    const choose = async (project, workspace) => {
      await page.getByRole("button", { name: /^Project, / }).click();
      await item(project).click();
      await page.getByRole("button", { name: /^Workspace, / }).click();
      await item(workspace).click();
    };
    await button("Project, Choose a project").waitFor();
    assert.ok(await button("Create").isDisabled());
    // Other plugins repaint menus. The highlight must still show, and follow the pointer.
    const restyle = await page.addStyleTag({ content: "[role=menu] { background: #272a29 !important }" });
    await page.getByRole("button", { name: /^Project, / }).click();
    await item("Workshop").waitFor();
    const area = await page.getByRole("menu").boundingBox();
    for (let y = area.y + 8; y < area.y + area.height - 8; y += 2) {
      await page.mouse.move(area.x + 60, y);
      const { under, lit } = await page.evaluate(([x, y]) => {
        const name = (el) => el?.innerText;
        const rows = [...document.querySelectorAll("[data-menu-entry]")];
        const alpha = (el) => getComputedStyle(el).backgroundColor.match(/[/,] *([\d.]+)\)$/)?.[1];
        return {
          under: name(document.elementFromPoint(x, y).closest("[data-menu-entry]")),
          // See-through but not invisible, so it differs from any menu color.
          lit: rows.filter((el) => alpha(el) > 0 && alpha(el) < 1).map(name),
        };
      }, [area.x + 60, y]);
      if (under) assert.deepEqual(lit, [under]);
    }
    await page.keyboard.press("Escape");
    await restyle.evaluate((el) => el.remove());
    await choose("Travel", "Studio");
    const designs = dirname(dirname(manifest));
    const brief = page.getByRole("textbox", { name: "Describe your artifact" });
    await brief.fill("dessine moi un mouton");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: "dark" });
    await button("Workspace, Studio").waitFor();
    await capture("brief-compact");
    assert.equal(await brief.inputValue(), "dessine moi un mouton");
    const amended = "dessine moi un mouton\navec une écharpe";
    await brief.fill(amended);
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.emulateMedia({ colorScheme: "light" });
    await brief.waitFor();
    assert.equal(await brief.inputValue(), amended);
    const format = (name) => page.getByRole("radio", { name, exact: true });
    assert.equal(await page.getByRole("radio", { checked: true }).count(), 0);
    await page.getByText("Choose a type to create.").waitFor();
    await format("Document").click();
    assert.ok(await format("Document").isChecked());
    assert.ok(!(await format("Design").isChecked()));
    assert.equal(await brief.inputValue(), amended);
    await button("Create").waitFor();
    await format("Design").click();
    assert.equal(await brief.inputValue(), amended);
    // A fresh disposable host has no previous new-chat selection. Discovery
    // depends on the installed CLIs, so exercise the empty catalog as well.
    const settings = button("Agent settings");
    const setting = (name) => page.getByRole("menuitem", { name: new RegExp("^" + name) });
    await settings.click();
    await setting("Provider").or(setting("Retry models")).first().waitFor();
    if (await setting("Provider").isVisible()) {
      await setting("Provider").click();
      const options = page.getByRole("menuitemradio");
      await options.first().waitFor();
      const provider = (await item("Codex").isVisible()) ? item("Codex") : options.first();
      const label = await provider.innerText();
      await provider.click();
      await setting("Provider").filter({ hasText: label }).waitFor();
      if (label === "Codex") {
        const mode = setting("Permission mode");
        const initial = await mode.innerText();
        await mode.click();
        await options.first().waitFor();
        assert.ok(
          initial.includes(
            (await item("Auto-review").isVisible()) ? "Auto-review" : "Default Permissions",
          ),
        );
        await item("Default Permissions").click();
      }
      if (await setting("Effort").isVisible()) {
        await setting("Effort").click();
        await options.first().waitFor();
        const alternative = page.locator('[role=menuitemradio][aria-checked="false"]').first();
        if (await alternative.isVisible()) await alternative.click();
        else await page.getByRole("menuitem", { name: "Agent settings" }).click();
      }
      await setting("Provider").waitFor();
      const choices = () => page.getByRole("menuitem").allInnerTexts();
      const before = await choices();
      await capture("model-picker");
      // Escape closes the menu and leaves the page open.
      await page.keyboard.press("Escape");
      await page.getByRole("menu").waitFor({ state: "detached" });
      assert.equal(await brief.inputValue(), amended);
      assert.ok(await button("Create").isEnabled());
      await page.reload();
      await button("New artifact").click();
      await button("Workspace, Studio").waitFor();
      await settings.click();
      await setting("Provider").filter({ hasText: label }).waitFor();
      assert.deepEqual(await choices(), before);
      await page.keyboard.press("Escape");
    } else {
      assert.ok(await button("Create").isDisabled());
      await page.keyboard.press("Escape");
    }
    assert.deepEqual(await readdir(designs), ["planner"]);
    assert.equal(await brief.inputValue(), amended);
    await capture("fixture");
    await choose("Workshop", "Sandbox");
    assert.equal(await brief.inputValue(), amended);
    await brief.fill("A different workspace");
    await capture("empty");
    await page.reload();
    await button("New artifact").click();
    await button("Workspace, Sandbox").waitFor();
    assert.equal(await brief.inputValue(), "A different workspace");
    await choose("Travel", "Studio");
    assert.equal(await brief.inputValue(), "A different workspace");
    await page.keyboard.press("Escape");
    await brief.waitFor({ state: "hidden" });
    await mkdir(join(designs, "weekend"));
    await writeFile(
      join(designs, "weekend", "design.json"),
      JSON.stringify({ title: "Weekend plans" }),
    );
    await writeFile(manifest, "{");
    await button("Refresh").click();
    await button("Retry").waitFor();
    await page.getByText(/Broken design.*planner/).waitFor();
    await visible("Weekend plans");
    await button("Refresh").waitFor();
    await capture("error");
    await writeFile(manifest, sample);
    await button("Retry").click();
    await visible("Travel planner");
    await capture("recovered");
    await rename(designs, designs + ".hold");
    await writeFile(designs, "invalid root");
    await button("Refresh").click();
    await page.getByText(/Couldn’t load artifacts/).waitFor();
    await capture("root-error");
    await rename(designs, designs + ".invalid");
    await rename(designs + ".hold", designs);
    await button("Retry").click();
    await visible("Travel planner");
    const longNames = JSON.parse(sample);
    // Exercise the same controls when an agent forgot to declare them.
    delete longNames.controls;
    for (const b of longNames.boards) {
      if (b.group) b.title = "Kyoto day itinerary · " + b.title;
    }
    await writeFile(manifest, JSON.stringify(longNames));
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: "dark" });
    await visible("Travel planner");
    await capture("compact");
    await page.getByText("Travel planner", { exact: true }).click();
    const board = (id) => page.locator('[data-art-board="' + id + '"]');
    // Playwright locators inside a transformed iframe report unscaled coordinates.
    async function hit(id, role, twice = false) {
      const inside = board(id).frameLocator("iframe").getByRole(role);
      await inside.waitFor();
      await board(id).waitFor();
      await board(id).evaluate(
        () =>
          new Promise((done) =>
            requestAnimationFrame(() =>
              requestAnimationFrame(() => requestAnimationFrame(() => done())),
            ),
          ),
      );
      const target = await inside.evaluate((el) => el.getBoundingClientRect().toJSON());
      const box = await board(id).boundingBox();
      const scale = box.width / 960;
      const x = box.x + (target.left + target.width / 2) * scale;
      const y = box.y + (target.top + target.height / 2) * scale;
      if (twice) await page.mouse.dblclick(x, y);
      else await page.mouse.click(x, y);
    }
    const follow = (id) => hit(id, "button");
    await board("map").waitFor();
    await board("map").frameLocator("iframe").getByRole("button").waitFor();
    for (const [id, label] of [
      ["timeline", "Timeline"],
      ["map", "Map"],
    ]) {
      const grip = board(id).getByRole("button").first();
      assert.match(await grip.getAttribute("title"), /Kyoto day itinerary/);
      const word = grip.getByText(label, { exact: true });
      assert.ok(
        await word.evaluate((el) => el.clientWidth > 0 && el.scrollWidth <= el.clientWidth),
      );
      await grip.focus();
      await board(id)
        .getByText("Itinerary · Kyoto day itinerary · " + label, { exact: true })
        .waitFor();
    }
    await button(/^Zoom, /).focus();
    await capture("compact-studio");
    await button("Preview").click();
    await follow("trips");
    await button("Back").waitFor();
    const row = await Promise.all(
      ["Canvas", "Back", /^Zoom, /].map(async (name) => (await button(name).boundingBox()).y),
    );
    assert.ok(Math.max(...row) - Math.min(...row) < 3);
    await capture("compact-preview");
    await button("Canvas").click();
    await page.setViewportSize({ width: 1440, height: 960 });
    await zoom("Fit");
    await hit("trips", "heading", true);
    const inline = page.getByLabel("Edit text in place");
    await inline.fill("Autumn in Kyoto");
    assert.ok(await button("Ask").isDisabled());
    assert.equal(
      await button("Ask").getAttribute("title"),
      "Save or discard your edit before using Ask.",
    );
    await inline.press("Enter");
    await board("trips").frameLocator("iframe").getByText("Autumn in Kyoto").waitFor();
    await page.keyboard.press("Control+z");
    await board("trips")
      .frameLocator("iframe")
      .getByText("Kyoto in spring")
      .waitFor({ timeout: 3500 });
    await page.keyboard.press("Control+Shift+z");
    await board("trips")
      .frameLocator("iframe")
      .getByText("Autumn in Kyoto")
      .waitFor({ timeout: 3500 });
    await page.keyboard.press("Escape");
    await button("Preview").click();
    await follow("trips");
    await board("timeline").waitFor();
    await follow("timeline");
    await board("map").waitFor();
    await capture("linked");
    await button("Back").click();
    await page.keyboard.press("Escape");
    await button("Preview").waitFor({ timeout: 2500 });
    await button("Preview").click();
    await page
      .locator('[data-testid^="workspace-tab-"][data-testid*="artifacts-studio"]:visible')
      .first()
      .focus();
    await page.keyboard.press("Escape");
    await button("Preview").waitFor({ timeout: 2500 });
    const grip = board("place").getByRole("button").first();
    const box = await grip.boundingBox();
    assert.ok(box);
    await page.mouse.move(box.x + 8, box.y + 12);
    await page.mouse.down();
    await page.mouse.move(box.x + 58, box.y + 24, { steps: 8 });
    await page.mouse.up();
    let saved;
    for (let attempt = 0; attempt < 30; attempt++) {
      saved = JSON.parse(await readFile(manifest, "utf8")).boards[1];
      if (saved.x !== undefined) break;
      await page.waitForTimeout(100);
    }
    assert.ok(saved.x > 1056);
    await page.reload();
    await board("place").waitFor();
    assert.equal(await board("place").evaluate((el) => el.style.left), saved.x + "px");
    await zoom("Zoom in");
    const transform = () => board("place").evaluate((el) => el.parentElement.style.transform);
    const before = await transform();
    const file = join(dirname(manifest), "map.html");
    await rename(file, file + ".hold");
    await page.getByText(/Check map.html/).waitFor();
    assert.equal(await transform(), before);
    await capture("broken-board");
    await button("Preview").click();
    await board("place").waitFor();
    await follow("place");
    await follow("trips");
    await follow("timeline");
    await page.getByText(/missing or broken/).waitFor();
    await capture("broken-link");
    await rename(file + ".hold", file);
    await page.getByText(/Check map.html/).waitFor({ state: "detached" });
    await follow("timeline");
    await board("map").waitFor();
    await capture("link-recovered");
    const renamed = JSON.parse(await readFile(manifest, "utf8"));
    renamed.title = "My holiday";
    await writeFile(manifest, JSON.stringify(renamed));
    const picker = page.getByRole("combobox", { name: "Artifact file" });
    await picker.locator("option", { hasText: "My holiday" }).waitFor({ state: "attached" });
    const other = join(designs, "weekend");
    await writeFile(
      join(other, "design.json"),
      JSON.stringify({ title: "Weekend plans", boards: [JSON.parse(sample).boards[0]] }),
    );
    await writeFile(
      join(other, "trips.html"),
      await readFile(join(dirname(manifest), "trips.html")),
    );
    await button("Artifacts").first().click();
    const documents = join(dirname(designs), "documents");
    await mkdir(documents, { recursive: true });
    const packing =
      "# Packing list\n\n## Essentials\n\n- [ ] Passport\n\n" +
      Array.from({ length: 60 }, (_, n) => "Travel item " + n).join("\n\n") +
      "\n\nLunch[^1]\n\n[^1]: At the market.";
    await writeFile(join(documents, "packing-list.md"), packing);
    await button("Refresh").click();
    const card = page.getByRole("button", { name: /Document Packing list Travel \/ Studio/ });
    await card.waitFor();
    await page.getByRole("button", { name: /Design Weekend plans/ }).waitFor();
    await capture("mixed-library");
    await card.click();
    await visible("Essentials");
    await capture("document");
    await act("Edit source");
    {
      const source = page.getByRole("textbox", { name: "Markdown source" });
      const path = join(documents, "packing-list.md");
      const edited = packing
        .replace("Essentials", "Travel essentials")
        .replace("[ ] Passport", "[x] Passport");
      const word = join(documents, "packing-list.docx");
      assert.equal(await source.inputValue(), packing);
      await source.fill(edited);
      await button("Artifact actions").click();
      const exporting = page.getByRole("menuitem", { name: "Export to Word", exact: true });
      assert.equal(await exporting.getAttribute("aria-disabled"), "true");
      await page.keyboard.press("Escape");
      await visible("Unsaved");
      await source.pressSequentially("raincoat");
      await source.press("ControlOrMeta+z");
      assert.equal(await source.inputValue(), edited);
      await source.press("ControlOrMeta+Shift+z");
      assert.equal(await source.inputValue(), edited + "raincoat");
      await source.press("ControlOrMeta+z");
      await source.evaluate((el) => {
        el.setSelectionRange(451, 458);
        el.scrollTop = 362;
      });
      const scrolled = async () =>
        page.waitForFunction(
          () => document.querySelector("textarea[aria-label='Markdown source']")?.scrollTop > 340,
        );
      await scrolled();
      await capture("document-source");
      await picker.selectOption("planner");
      await board("map").waitFor();
      assert.match(await picker.locator('option[value="packing-list.md"]').innerText(), /●/);
      await picker.selectOption("packing-list.md");
      assert.equal(await source.inputValue(), edited);
      await scrolled();
      assert.deepEqual(
        await source.evaluate((el) => [el.selectionStart, el.selectionEnd]),
        [451, 458],
      );
      await page.setViewportSize({ width: 390, height: 844 });
      await page.emulateMedia({ colorScheme: "light" });
      await capture("document-compact");
      assert.equal(await source.inputValue(), edited);
      await page.setViewportSize({ width: 1440, height: 960 });
      await page.emulateMedia({ colorScheme: "dark" });
      await button("Preview").click();
      await visible("Travel essentials");
      assert.equal(await readFile(path, "utf8"), packing);
      await button("Save").click();
      await visible("Saved");
      assert.equal(await readFile(path, "utf8"), edited);
      await assert.rejects(readFile(word), { code: "ENOENT" });
      await writeFile(word, "Not an export");
      const { mode } = await stat(documents);
      await chmod(documents, 0o555);
      try {
        await act("Export to Word");
        await button("Retry export").waitFor();
        await visible("Couldn’t export Word. Check the Markdown file, folder permissions and available space, then retry.");
        assert.deepEqual((await readdir(documents)).sort(), ["packing-list.docx", "packing-list.md"]);
      } finally {
        await chmod(documents, mode);
      }
      await button("Retry export").click();
      // Export takes the next free name and leaves the file that holds the first one alone.
      await visible("Exported artifacts/documents/packing-list-2.docx. Footnotes aren't exported yet.");
      assert.equal((await readFile(join(documents, "packing-list-2.docx"))).subarray(0, 2).toString(), "PK");
      assert.equal(await readFile(word, "utf8"), "Not an export");
      assert.equal(await readFile(path, "utf8"), edited);
      await page.reload();
      await visible("Travel essentials");
      await button("Artifacts").first().click();
      await card.click();
      await button("Artifact actions").waitFor();
      await visible("Travel essentials");
      await page
        .getByText("Travel essentials", { exact: true })
        .first()
        .evaluate((el) => {
          const range = document.createRange();
          range.selectNodeContents(el);
          window.getSelection().removeAllRanges();
          window.getSelection().addRange(range);
        });
      await visible("Line 3");
      await act("Edit source");
      const manual = "# Draft retained";
      const expectSource = async (value) =>
        page.waitForFunction(
          (expected) =>
            document.querySelector("textarea[aria-label='Markdown source']")?.value === expected,
          value,
        );
      await writeFile(path, "# New on disk");
      await visible("Updated from disk");
      await expectSource("# New on disk");
      await source.evaluate((el) => el.setSelectionRange(2, 5));
      await visible("Line 1");
      await button("Ask").click();
      await visible("Choose a chat in this workspace");
      await capture("document-ask");
      await button("Cancel").click();
      await source.fill(manual);
      await page
        .locator('[data-testid^="workspace-tab-"][data-testid*="artifacts-studio"]')
        .last()
        .hover();
      let prompt;
      page.once("dialog", async (dialog) => {
        prompt = dialog.message();
        await dialog.dismiss();
      });
      await button("Close").last().click();
      assert.match(prompt, /unsaved changes/i);
      assert.equal(await source.inputValue(), manual);
      await writeFile(path, "# External");
      await button("Compare").waitFor();
      await source.press("Control+s");
      await button("Keep editing").waitFor();
      assert.equal(await source.inputValue(), manual);
      assert.equal(await readFile(path, "utf8"), "# External");
      await button("Compare").click();
      await visible("Your draft");
      await visible("On disk");
      await capture("document-conflict");
      await button("Keep editing").click();
      await visible("Conflicted");
      await source.press("Control+s");
      await button("Take theirs").click();
      await expectSource("# External");
      await button("Undo").click();
      await expectSource(manual);
      await button("Redo").click();
      await expectSource("# External");
      await source.fill(manual);
      await writeFile(path, "# Another update");
      await button("Keep mine").click();
      assert.equal(await readFile(path, "utf8"), "# Another update");
      await writeFile(path, "# Even newer");
      await button("Confirm overwrite").waitFor({ state: "detached" });
      assert.equal(await readFile(path, "utf8"), "# Even newer");
      await button("Keep mine").click();
      await button("Confirm overwrite").click();
      await visible("Saved");
      assert.equal(await readFile(path, "utf8"), manual);
      await button("Undo").click();
      await expectSource("# Even newer");
      await source.fill("# Saved again");
      await source.press("Meta+s");
      await visible("Saved");
      assert.equal(await readFile(path, "utf8"), "# Saved again");
      await source.fill("# Offline draft");
      await connect(false);
      await visible("Couldn’t refresh file list");
      await button("Save").click();
      await button("Retry").first().waitFor();
      assert.equal(await source.inputValue(), "# Offline draft");
      assert.equal(await readFile(path, "utf8"), "# Saved again");
      await capture("document-offline");
      await connect(true);
      await page.getByText("Couldn’t refresh file list").waitFor({ state: "detached" });
      await button("Retry").click();
      await visible("Saved");
      assert.equal(await readFile(path, "utf8"), "# Offline draft");
    }
    await button("Artifacts").first().click();
    await page.getByRole("button", { name: /Design Weekend plans/ }).click();
    await page.locator('[aria-label="Design canvas"][aria-description="1 artboard"]').waitFor();
    await page.reload();
    await page.locator('[aria-label="Design canvas"][aria-description="1 artboard"]').waitFor();
    assert.equal(await picker.inputValue(), "weekend");
    await picker.selectOption("planner");
    await board("map").waitFor();
    await button("Canvas").click();
    assert.equal(await transform(), before);
    assert.equal(
      await page
        .locator('[data-testid^="workspace-tab-"][data-testid*="artifacts-studio"]:visible')
        .count(),
      1,
    );
    await capture("file-restored");

    // Change the manifest during a drag. An unsaved position must stay with
    // this file, even when the next one contains a board with the same id.
    await zoom("Fit");
    const handle = await board("trips").getByRole("button").first().boundingBox();
    assert.ok(handle);
    await page.mouse.move(handle.x + 6, handle.y + 12);
    await page.mouse.down();
    await page.mouse.move(handle.x + 46, handle.y + 32, { steps: 6 });
    await writeFile(manifest, JSON.stringify(renamed, null, 2));
    await page.mouse.up();
    await button("Retry move").waitFor();
    const left = () => board("trips").evaluate((el) => el.style.left);
    const pending = await left();
    assert.notEqual(pending, "0px");
    await picker.selectOption("weekend");
    await page.locator('[aria-label="Design canvas"][aria-description="1 artboard"]').waitFor();
    assert.equal(await left(), "0px");
    await picker.selectOption("planner");
    await button("Retry move").waitFor();
    assert.equal(await left(), pending);
    await capture("move-restored");
    await button("Retry move").click();
    await button("Retry move").waitFor({ state: "detached" });
    await page.waitForFunction(
      () =>
        document.querySelector('[aria-description="4 artboards"]') &&
        !document.body.innerText.includes("Saving…"),
    );
    assert.equal(JSON.parse(await readFile(manifest, "utf8")).boards[0].x + "px", pending);
    await zoom("Fit");
    await hit("trips", "heading", true);
    await inline.fill("Local heading");
    await picker.selectOption("weekend");
    await page.locator('[aria-label="Design canvas"][aria-description="1 artboard"]').waitFor();
    assert.equal(await inline.count(), 0);
    await picker.selectOption("planner");
    assert.equal(await inline.inputValue(), "Local heading");
    const source = join(dirname(manifest), "trips.html");
    const replace = async (from, to) =>
      writeFile(source, (await readFile(source, "utf8")).replace(from, to));
    await replace("Autumn in Kyoto", "Other heading");
    await button("Save").click();
    await visible("On disk · Other heading");
    await visible("heading → Local heading");
    await capture("text-conflict");
    await button("Apply my edit").click();
    await board("trips").frameLocator("iframe").getByText("Local heading").waitFor();
    await replace("Local heading", "Newer heading");
    await button("Undo").click();
    await page.getByText(/History stopped at/).waitFor();
    assert.equal(await page.getByText("Unsaved", { exact: true }).count(), 0);
    assert.match(await readFile(source, "utf8"), /Newer heading/);
    await button("Use disk").click();
    await capture("undo-refused");
    assert.ok(await button("Undo").isDisabled());
    await button("Accent and spacing").click();
    await page.getByLabel("Spacing", { exact: true }).fill("36");
    await page.keyboard.press("Escape");
    await visible("Saved");
    assert.equal(JSON.parse(await readFile(manifest, "utf8")).controls.spacing, 36);
    // Escape also closed the popover and gave the focus back.
    assert.equal(await page.getByLabel("Spacing", { exact: true }).count(), 0);
    await page.waitForFunction(
      () => document.activeElement?.getAttribute("aria-label") === "Accent and spacing",
    );
    await page.keyboard.press("Enter");
    // Transfer focus immediately after changing the accent. The very next input must stick.
    await page.getByLabel("Accent", { exact: true }).focus();
    await page.getByLabel("Accent", { exact: true }).fill("#ae3511");
    await page.getByLabel("Spacing", { exact: true }).evaluate((el) => {
      el.focus();
      if (el.disabled) throw Error("Spacing was disabled during the accent commit");
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, "28");
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await page.waitForTimeout(950);
    await page.waitForFunction(
      () =>
        !document.body.innerText.includes("Unsaved") &&
        !document.body.innerText.includes("Saving…"),
    );
    assert.deepEqual(JSON.parse(await readFile(manifest, "utf8")).controls, {
      accent: "#ae3511",
      spacing: 28,
    });
    // Also type during an in-flight write, independently of the debounce period.
    await page.getByLabel("Spacing", { exact: true }).evaluate((input) => {
      const observer = new MutationObserver(() => {
        if (!document.body.innerText.includes("Saving…")) return;
        observer.disconnect();
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "24");
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      observer.observe(document.body, { childList: true, characterData: true, subtree: true });
    });
    await page.getByLabel("Accent", { exact: true }).fill("#ac3511");
    await page.waitForFunction(
      () =>
        document.querySelector('[aria-label="Spacing"]').value === "24" &&
        !document.body.innerText.includes("Unsaved") &&
        !document.body.innerText.includes("Saving…"),
    );
    assert.deepEqual(JSON.parse(await readFile(manifest, "utf8")).controls, {
      accent: "#ac3511",
      spacing: 24,
    });
    await hit("trips", "heading");
    await button("Pin").click();
    await page.getByLabel("Pin comment").fill("Show the new date");
    const comment = page.getByLabel("Pin comment");
    const pinCard = page.getByRole("dialog", { name: /^Pin \d/ });
    const pinHint = page.getByText("Add or cancel this pin, then Ask.");
    assert.equal(await pinHint.count(), 0);
    await button("Ask").click();
    await pinHint.waitFor();
    assert.equal(await comment.inputValue(), "Show the new date");
    // Closing the card keeps what was typed, behind its marker.
    await page.keyboard.press("Escape");
    await comment.waitFor({ state: "detached" });
    assert.equal(await page.getByRole("dialog").count(), 0);
    await button("Unsaved pin").click();
    assert.equal(await comment.inputValue(), "Show the new date");
    await page.locator('[aria-label="Design canvas"]').click({ position: { x: 12, y: 300 } });
    await comment.waitFor({ state: "detached" });
    await button("Unsaved pin").click();
    await capture("pin-writing");
    await button("Add pin").click();
    await comment.waitFor({ state: "detached" });
    await button("Pin 1").focus();
    await page.keyboard.press("Enter");
    await pinCard.getByText("Show the new date").waitFor();
    assert.ok(await pinCard.evaluate((el) => el.contains(document.activeElement)));
    await capture("pin-card");
    await page.keyboard.press("Escape");
    await pinCard.waitFor({ state: "detached" });
    assert.equal(
      await page.evaluate(() => document.activeElement.getAttribute("aria-label")),
      "Pin 1",
    );
    await button("Pin 1").click();
    await button("Edit pin").click();
    await comment.fill("Move the date");
    await comment.press("Enter");
    await pinCard.getByText("Move the date").waitFor();
    await button("Delete pin").click();
    await button("Pin 1").waitFor({ state: "detached" });
    await hit("trips", "heading");
    await button("Pin").click();
    await comment.fill("Show the new date");
    await button("Add pin").click();
    await button("Pins, 1").click();
    // Pointing at a filled button keeps it filled and its label readable.
    const ask = button("Ask about 1 pin");
    const look = () =>
      ask.evaluate((el) => [getComputedStyle(el).backgroundColor, getComputedStyle(el).color]);
    for (const colorScheme of ["light", "dark"]) {
      await page.emulateMedia({ colorScheme });
      await page.mouse.move(2, 2);
      await page.waitForTimeout(300);
      const rest = await look();
      await ask.hover();
      assert.deepEqual(await look(), rest, "Ask lost its colors on hover in " + colorScheme);
    }
    const list = page.getByRole("dialog", { name: "Pins list" });
    await list.getByText("Show the new date").waitFor();
    await capture("pin-list");
    // Only one thing is open at a time.
    await button("Ask about 1 pin").click();
    await visible("No chat is open here.");
    assert.equal(await list.count(), 0);
    await capture("replacement");
    await button("Pins, 1").click();
    await replace('data-art-id="heading"', 'data-art-id="new-heading"');
    await visible("Element removed");
    assert.equal(await button("Pin 2").count(), 0);
    await list.getByText("Show the new date").click();
    await pinCard.waitFor();
    await capture("missing-pin");
    await connect(false);
    await page.getByText(/Couldn’t list files/).waitFor();
    await button("Pins, 1").waitFor();
    await connect(true);
    await page.getByText(/Couldn’t list files/).waitFor({ state: "detached" });
    await button("Pins, 1").waitFor();
    // A saved explanation is distinct from a verified edit, even after reload.
    const explained = JSON.parse(await readFile(manifest, "utf8"));
    const pin = explained.pins[0];
    pin.sent = "fixture";
    pin.noChange = "The date is already current.";
    await writeFile(manifest, JSON.stringify(explained));
    await pinCard.getByText("Agent · The date is already current.").waitFor();
    await pinCard.getByText("No change", { exact: true }).waitFor();
    assert.equal(await page.getByText("Resolved", { exact: true }).count(), 0);
    await capture("no-change");
    await button("Reopen").click();
    await pinCard.getByRole("button", { name: "Edit pin" }).waitFor();
    assert.ok(await pinCard.evaluate((el) => el.contains(document.activeElement)));
    await button("Ask about 1 pin").waitFor();
    await button("Pins, 1").waitFor();
    // Syntax Paseo's own Mermaid can't draw, and an SVG that repeats itself a million times.
    const repeats = Array.from({ length: 10 }, (_, i) => `<g id="a${i + 1}">${`<use href="#a${i}"/>`.repeat(4)}</g>`);
    const folder = join(dirname(dirname(dirname(manifest))), "documents");
    await mkdir(folder, { recursive: true });
    await writeFile(
      join(folder, "pictures.md"),
      "# Pictures\n\n```mermaid\nflowchart TD\n A@{ shape: cyl, label: \"Store\" } --> B\n```\n\n```svg\n" +
        `<svg viewBox="0 0 90 40"><g id="a0"><rect width="9" height="9"/></g>${repeats.join("")}</svg>` +
        "\n```\n",
    );
    await button("Artifacts").first().click();
    await page.getByRole("button", { name: /^Document Pictures/ }).first().click();
    await page.getByTestId("document-scroll").getByRole("img").first().waitFor();
    await page.getByText(/takes too long to draw/).waitFor();
    await act("Export to Word");
    await page.getByText(/Exported artifacts.*couldn’t be drawn/).waitFor();
    await capture("pictures");
    // A page with a fixed width can't adapt to the pane, so it's scaled instead of cut.
    const fixed = join(dirname(dirname(manifest)), "fixed");
    await mkdir(fixed);
    await writeFile(join(fixed, "one.html"), '<!doctype html><html><body style="margin:0"><main data-art-id="art" style="width:1600px;height:800px;background:#cde">Fixed</main></body></html>');
    await writeFile(join(fixed, "design.json"), JSON.stringify({ version: 1, title: "Fixed poster", boards: [{ id: "one", title: "One", width: 1600, height: 800, file: "one.html", links: [] }] }));
    await button("Artifacts").first().click();
    await page.getByRole("button", { name: /Design Fixed poster/ }).first().click();
    await page.waitForFunction(() => {
      const board = document.querySelector('[data-art-board="one"]');
      const pane = board?.closest('[aria-label="Design canvas"]')?.getBoundingClientRect();
      const box = board?.getBoundingClientRect();
      return box && board.style.width === "1600px" && box.left >= pane.left && box.right <= pane.right;
    });
    await page.getByTestId(/^workspace-tab-/).filter({ hasText: "Fixed poster" }).waitFor();
    await capture("fixed-width");
  } finally {
    await browser.close();
  }
}
