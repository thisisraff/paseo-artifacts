import "./home";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { build } from "esbuild";
import * as plugin from "@getpaseo/plugin";
import * as server from "@getpaseo/plugin/server";
import * as zod from "zod";
// @ts-expect-error Plain JS fixture script shared with QA.
import { writeLisbonBudget } from "../scripts/spreadsheet.mjs";

// Mirrors Paseo 0.21.5's plugin compiler and evaluator: one CommonJS bundle evaluated from a
// string, so import.meta.url and __filename are undefined and require has no resolve().
test("the bundled plugin loads IronCalc and answers a spreadsheet tool call", async (t) => {
  const { outputFiles } = await build({
    entryPoints: ["index.server.ts"],
    bundle: true,
    format: "cjs",
    platform: "node",
    target: "node20",
    loader: { ".svg": "text" },
    external: ["@getpaseo/plugin", "@getpaseo/plugin/server", "zod"],
    logLevel: "silent",
    write: false,
  });
  const nodeRequire = createRequire(join(tmpdir(), "host.js"));
  const hostRequire = (name: string) =>
    name === "@getpaseo/plugin"
      ? plugin
      : name === "@getpaseo/plugin/server"
        ? server
        : name === "zod"
          ? zod
          : nodeRequire(name);
  const module = { exports: {} as { default: Function } };
  new Function("module", "exports", "require", outputFiles[0].text)(module, module.exports, hostRequire);

  const root = await mkdtemp(join(tmpdir(), "sheet-bundle-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeLisbonBudget(root, 20);
  const hooks: Record<string, Function> = {};
  module.exports.default({
    registerSettings: () => ({ read: async () => ({ status: "ready", values: { automatic: true } }) }),
    addHook: (name: string, handler: Function) => ((hooks[name] = handler), () => {}),
    handle: () => {},
  });
  const opened = await hooks["agent.open.before"](
    {
      request: {
        purpose: "interactive",
        background: false,
        workspaceId: "studio",
        cwd: root,
        metadata: {},
        tools: [],
        capabilities: { tools: true, disabledTools: [] },
      },
    },
    {},
  );
  const read = opened.tools.find((tool: { name: string }) => tool.name === "paseo_artifacts_read_spreadsheet");
  const paseo = { workspaces: { ref: () => ({ refresh: async () => ({}), directory: root, projectId: "trip" }) } };
  const result = await read.execute({ key: "lisbon-budget", fromRow: 22, toRow: 22 }, { agent: { id: "chat", workspaceId: "studio" }, paseo });
  assert.equal(result.isError, undefined, result.text);
  assert.equal(JSON.parse(result.text).rows[0].values.D, "110.30 €", "SUM evaluated by IronCalc");
});
