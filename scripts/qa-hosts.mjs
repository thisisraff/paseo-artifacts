// Does this Paseo still let one Library list several computers? See docs/one-library.md.
import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { allow, checks, openHosts, until } from "./hosts.mjs";

// A plugin with nothing in it but the four things the Library relies on.
const probe = `
import { defineSettings } from "@getpaseo/plugin";
import { useSettings } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { z } from "zod";
const settings = defineSettings({ id: "probe", scope: "device", version: 1, schema: z.object({ from: z.string().default("") }) });
const shared = (globalThis[Symbol.for("artifacts-probe")] ??= { copies: new Set(), settings: {} });
function Row({ openScreen }) {
  return <SidebarRow icon="Layers" active={false} onPress={() => openScreen({ screenId: "probe" })} />;
}
function Screen({ host }) {
  shared.settings[host.id] = useSettings(settings);
  return null;
}
export default function contribute(client) {
  const copy = { client };
  shared.copies.add(copy);
  void client.paseo.hosts.list().then(({ self }) => { copy.serverId = self.serverId; });
  const remove = [
    client.addScreen({ id: "probe", title: "Probe", Component: Screen }),
    client.addSidebarHeaderItem({ id: "probe", title: "Probe", Component: Row }),
  ];
  return () => { shared.copies.delete(copy); for (const r of remove) r(); };
}`;

const { hosts: [a, b], page, url, root, know, close } = await openHosts([
  { name: "A", label: "Laptop A" },
  { name: "B", label: "Desktop B" },
]);
const { check, finish } = checks(page);
process.on("SIGINT", () => void close().then(() => process.exit(130)));
try {
  const path = join(root, "artifacts-probe");
  await mkdir(path);
  await Promise.all([
    writeFile(join(path, "paseo-plugin.json"), JSON.stringify({ id: "artifacts-probe", name: "Probe", description: "QA only", requirements: { paseo: ">=0.21.5" } })),
    writeFile(join(path, "package.json"), JSON.stringify({ name: "artifacts-probe", private: true, type: "module" })),
    writeFile(join(path, "index.client.tsx"), probe),
    symlink(resolve("node_modules"), join(path, "node_modules")),
  ]);
  await Promise.all([a, b].map(async (host) => {
    // Without a project, Paseo's own setup can open on top of the question about the plugin.
    const project = join(host.dir, "Project");
    await mkdir(project);
    await host.cli("workspace", "create", "--isolation", "local", "--path", project, "--title", "Desk " + host.name);
    await host.install(path);
  }));
  await page.goto(url);
  await know([a, b]);
  await allow(page, 2);

  const copies = () => page.evaluate(() =>
    [...(globalThis[Symbol.for("artifacts-probe")]?.copies ?? [])].map(({ serverId, mark }) => ({ serverId, mark })));
  const both = async () => {
    const ids = (await copies()).map((copy) => copy.serverId);
    return ids.length === 2 && ids.includes(a.serverId) && ids.includes(b.serverId);
  };
  await check("copies share one list", async () => {
    await until("both copies in one list", both);
    return "both computers are in it";
  });
  await check("a copy survives a disconnect", async () => {
    await page.evaluate(() => { for (const copy of globalThis[Symbol.for("artifacts-probe")].copies) copy.mark = "same"; });
    await b.stop();
    await page.waitForTimeout(5000);
    const off = await copies();
    if (off.filter((copy) => copy.mark === "same").length !== 2) throw Error("gone after the stop: " + JSON.stringify(off));
    await b.start();
    await until("B answering again", () => page.evaluate((id) =>
      Promise.race([
        Promise.all([...globalThis[Symbol.for("artifacts-probe")].copies].filter((c) => c.serverId === id).map((c) => c.client.paseo.hosts.list())).then((x) => x.length === 1, () => false),
        new Promise((r) => setTimeout(r, 2000, false)),
      ]), b.serverId), 30000);
    const back = await copies();
    return `kept while B was off; after B returned: ${back.map((c) => (c.mark ? "same copy" : "new copy")).join(", ")}`;
  });
  await check("device settings are shared", async () => {
    // Paseo mounts only the current computer's screen, so open each one by its address.
    await page.getByRole("button", { name: "Probe", exact: true }).click();
    const screen = await until("the probe screen", async () => /srv_[\w-]+/.test(page.url()) && page.url().includes("probe") && page.url());
    const read = async (host) => {
      await page.goto(screen.replace(/srv_[\w-]+/, host.serverId));
      return until(host.name + "'s settings", () => page.evaluate((id) => {
        const state = globalThis[Symbol.for("artifacts-probe")]?.settings[id];
        return state?.status === "ready" && state.values;
      }, host.serverId));
    };
    await read(a);
    const saved = await page.evaluate((id) => {
      const state = globalThis[Symbol.for("artifacts-probe")].settings[id];
      return state.save({ from: "A" }, state.revision);
    }, a.serverId);
    if (!saved) throw Error("A could not save");
    const seen = await read(b);
    if (seen.from !== "A") throw Error("B's copy reads " + JSON.stringify(seen));
    return "B's copy reads what A saved";
  });
  await check("no copy for a computer that's off at start", async () => {
    await b.stop();
    await page.goto(url);
    await until("A's copy", async () => (await copies()).some((copy) => copy.serverId === a.serverId));
    await page.waitForTimeout(6000);
    const off = await copies();
    if (off.length !== 1) throw Error("copies while B is off: " + JSON.stringify(off));
    await b.start();
    await until("B's copy after it came on", both, 40000);
    return "only A's; B's joined when it came on, without a reload";
  });
  finish();
} finally {
  await close();
}
