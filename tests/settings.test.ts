import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { build } from "esbuild";
import * as plugin from "@getpaseo/plugin";
import * as zod from "zod";
import { creating } from "../shared/settings";

// Renders the settings screen for one state of Paseo's settings and returns all text it shows.
async function shown(settings: object) {
  const { outputFiles } = await build({
    entryPoints: ["client/settings.tsx"],
    bundle: true,
    write: false,
    format: "cjs",
    jsx: "automatic",
    external: ["react", "react-native", "@getpaseo/plugin/client", "@getpaseo/plugin/client/ui"],
  });
  const module = { exports: {} as { CreatingSettings: (props: object) => unknown } };
  const jsx = (_: unknown, { style: _style, ...props }: Record<string, unknown>) => props;
  runInNewContext(outputFiles[0].text, {
    module,
    require: (name: string) =>
      name === "react/jsx-runtime"
        ? { jsx, jsxs: jsx, Fragment: "Fragment" }
        : name === "@getpaseo/plugin/client" ? { useSettings: () => settings } : {},
  });
  return JSON.stringify(module.exports.CreatingSettings({ theme: { colors: { foreground: "#111" } } }));
}
const raw = "EACCES: permission denied, open '/Users/someone/.paseo/plugin-settings/creating.json'";
const ready = { status: "ready", revision: "1", values: { automatic: true, pill: false }, saving: false, saveError: null };

test("a failed save says what to do and keeps Paseo's own error out of view", async () => {
  const text = await shown({ ...ready, saveError: raw });
  assert.match(text, /"error":"Couldn’t save your choice\. Check that this host is connected and its disk is writable, then try again\."/);
  assert.doesNotMatch(text, /EACCES|\/Users/);
  assert.match(await shown(ready), /"error":null/);
});

test("a damaged or unreachable setting is explained in whole sentences, without the raw error", async () => {
  const damaged = await shown({ status: "invalid", revision: "1", error: "Expected ',' in JSON at position 9 (line 1 column 2)" });
  assert.match(damaged, /"This setting’s saved file can’t be read\. Until you reset it, agents ask before making an artifact\."/);
  assert.match(damaged, /"Reset"/);
  const unreachable = await shown({ status: "error", error: raw });
  assert.match(unreachable, /"Couldn’t load this setting\. Check that this host is connected, then reload\."/);
  for (const text of [damaged, unreachable]) assert.doesNotMatch(text, /JSON|EACCES|\/Users/);
  assert.doesNotMatch(unreachable, /"Reset"/);
});

test("the Artifact button shows in chats only when its setting is on", async () => {
  assert.deepEqual(creating.schema.parse({ automatic: false }), { automatic: false, pill: false });
  const { outputFiles } = await build({
    entryPoints: ["client/studios.tsx"],
    bundle: true, write: false, format: "cjs", jsx: "automatic", packages: "external",
    external: ["*.web", "react-native"],
  });
  const pill = (settings: object) => {
    const module = { exports: {} as { ArtifactPill: (props: object) => unknown } };
    const paseo = { useSettings: () => settings, useAgent: () => null, useRpc: () => async () => [] };
    const anything: unknown = new Proxy(() => {}, { get: (_, key) => (key === Symbol.toPrimitive ? () => "" : anything), apply: () => anything });
    runInNewContext(outputFiles[0].text, {
      module, setTimeout, clearTimeout, console, URL, TextEncoder,
      require: (name: string) =>
        name === "react/jsx-runtime" ? { jsx: (_: unknown, props: object) => props } : name === "@getpaseo/plugin/client" ? paseo : name === "zod" ? zod : name === "@getpaseo/plugin" ? plugin : anything,
    });
    return module.exports.ArtifactPill({ workspaceId: "w", agentId: "a", open: () => {} });
  };
  assert.equal(pill(ready), null);
  assert.equal(pill({ status: "loading" }), null);
  assert.equal((pill({ ...ready, values: { automatic: true, pill: true } }) as { label: string }).label, "Artifact");
});
