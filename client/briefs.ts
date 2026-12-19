import { defineSettings } from "@getpaseo/plugin";
import type { SettingsState } from "@getpaseo/plugin/client";
import { z } from "zod";

export const briefSettings = defineSettings({
  id: "library-briefs",
  scope: "device",
  version: 1,
  schema: z.object({ drafts: z.record(z.string(), z.string().max(8000)).default({}) }),
});

// Paseo refuses to save settings that hold an undefined value.
export const defined = <T>(values: T): T => JSON.parse(JSON.stringify(values));

type Device = SettingsState<typeof briefSettings.schema>;

// Owned by one plugin registration. Keep edits made during a device save or
// screen remount until the SDK reports them at the new settings revision.
export function libraryDrafts() {
  let device: Device | undefined;
  const pending: Record<string, string> = {};
  let saved: Record<string, string> = {};
  let writing: string | undefined;
  const listeners = new Set<() => void>();
  const key = (host: string, workspace: string) => JSON.stringify([host, workspace]);
  const get = (host: string, workspace: string) => {
    const id = key(host, workspace);
    return pending[id] ?? saved[id] ?? "";
  };
  function sync(next: Device) {
    device = next;
    if (next.status !== "ready") return;
    saved = next.values.drafts;
    for (const [id, text] of Object.entries(pending)) {
      if (writing !== next.revision && (saved[id] ?? "") === text) delete pending[id];
    }
    for (const notify of listeners) notify();
    flush();
  }
  function flush() {
    if (
      device?.status !== "ready" ||
      device.saving ||
      device.saveError ||
      writing === device.revision ||
      !Object.keys(pending).length
    )
      return;
    const drafts = { ...saved };
    for (const [id, text] of Object.entries(pending)) {
      if (text) drafts[id] = text;
      else delete drafts[id];
    }
    const revision = device.revision;
    writing = revision;
    void device.save({ drafts }, revision).then((ok) => {
      if (!ok && writing === revision) writing = undefined;
    });
  }
  function set(host: string, workspace: string, text: string) {
    if (get(host, workspace) === text) return;
    pending[key(host, workspace)] = text;
    for (const notify of listeners) notify();
    flush();
  }
  return {
    get,
    set,
    sync,
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
      };
    },
    complete(host: string, workspace: string, submitted: string) {
      if (get(host, workspace) === submitted) set(host, workspace, "");
    },
  };
}
