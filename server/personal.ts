import { basename, join } from "node:path";
import { realpath } from "node:fs/promises";
import { z } from "zod";
import { storedFile, NewerArtifacts } from "./storage-format";
import { personalMessage } from "../shared/storage";
import { personalId } from "../shared/gallery-marks";
import { atomic, read, serialize, sourceRevision } from "./files";
import { personalDirectory, type Files } from "./revisions";

const records = z.record(
  personalId,
  z.object({
    starred: z.boolean().optional(),
    // Old shared "seen" hashes have no workspace. Baseline each live copy on its first scan.
    seenByWorkspace: z.record(z.string(), z.string()).optional(),
    openedByWorkspace: z.record(z.string(), z.number()).optional(),
    archives: z.record(z.string(), z.boolean()).optional(),
  }),
);
type Records = z.infer<typeof records>;
const name = "personal.json";
const personalFile = storedFile(z.strictObject({ records }), (data, stamped) =>
  stamped || Object.hasOwn(data, "records") ? data : { records: data },
);

// A single queue keeps a scan, star toggle and editor save from losing each other's changes.
export function personal<T>(change: (state: Records) => T, warn?: (message: string) => void) {
  return serialize("gallery", name, async () => {
    const dir = await personalDirectory();
    let state: Records = {};
    let raw: string | null;
    try {
      raw = await read(join(dir, name)).catch((error) => {
        if (error.code !== "ENOENT") throw error;
        return null;
      });
      if (raw !== null) state = personalFile.read(raw).records;
    } catch (error) {
      const reason = error instanceof NewerArtifacts ? error : Error(personalMessage);
      if (!warn) throw reason;
      warn(reason.message);
      // Listing is still possible. Never commit a fallback in place of user data.
      return change({});
    }
    const before = JSON.stringify(state);
    const result = change(state);
    if (JSON.stringify(state) !== before)
      await atomic(dir, name, personalFile.write({ records: state }), raw);
    return result;
  });
}

export function setStar(id: string, starred: boolean) {
  return personal((state) => {
    (state[personalId.parse(id)] ??= {}).starred = starred;
  });
}
export async function forgetIfLast(id: string, remaining: () => Promise<boolean>) {
  if (!(await remaining()))
    await personal((state) => {
      delete state[id];
    });
}

export async function saved(
  kind: string,
  id: string,
  root: string,
  dir: string,
  files: Files,
  revision: string,
) {
  if (["agent", "revision", "agent-feedback", "disk"].includes(kind)) return;
  const type = files["design.json"]
    ? "design"
    : files["spreadsheet.json"]
      ? "spreadsheet"
      : "document";
  const key = type === "document" ? Object.keys(files)[0] : basename(dir);
  const provisional = sourceRevision(JSON.stringify([await realpath(root), type, key]));
  await personal((state) => {
    const existing = state[id] ?? state[provisional];
    // A first document inspection or legacy design edit can assign the permanent UUID.
    if (existing) {
      (existing.seenByWorkspace ??= {})[sourceRevision(root)] = revision;
      state[id] = existing;
      delete state[provisional];
    }
  });
}
