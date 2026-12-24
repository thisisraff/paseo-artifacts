import { z } from "zod";
import { manifestSchema as design } from "../shared/design";
import { manifestSchema as sheet } from "../shared/spreadsheet";
import { newerMessage } from "../shared/storage";

export class NewerArtifacts extends Error {
  constructor(readonly label?: string) {
    super(newerMessage);
  }
}

// Check the envelope before interpreting any fields, even for a partial Library read.
// A migration changes only the in-memory value. Keep the original bytes for hashes,
// compare-and-swap and rollback until the next intentional write.
export function storedFile<T extends object>(
  schema: z.ZodType<T>,
  migrate: (data: Record<string, unknown>, stamped: boolean) => unknown = (data) => data,
  usesV2?: (data: T) => boolean,
) {
  function unpack(raw: string) {
    const data = JSON.parse(raw);
    if (!data || typeof data !== "object" || Array.isArray(data)) throw Error("Invalid stored object.");
    const version = data.version === undefined ? 1 : data.version;
    const stamped = data.version !== undefined;
    if (version > 1 && !(version === 2 && usesV2?.(data))) {
      // Display only a short diagnostic label. Never interpret a newer payload as v1.
      const label = z.string().trim().min(1).max(200).safeParse(data.title ?? data.name);
      throw new NewerArtifacts(label.data);
    }
    if (version !== 1 && version !== 2) throw Error("Invalid storage version.");
    delete data.version;
    return { value: migrate(data, stamped), stamped };
  }
  function write(value: T, indent?: number) {
    return JSON.stringify({ ...value, version: usesV2?.(value) ? 2 : 1 }, null, indent);
  }
  return {
    write,
    decode: (raw: string) => unpack(raw).value,
    read: (raw: string) => schema.parse(unpack(raw).value),
    // Restoring a snapshot must not reformat an already-current manifest.
    forWrite(raw: string, newline = "") {
      const { value, stamped } = unpack(raw);
      const parsed = schema.parse(value);
      return { parsed, raw: stamped ? raw : write(parsed, 2) + newline };
    },
  };
}

// Version 2 only while a design holds an App, so other designs stay readable in Artifacts 0.1.0.
export const designFile = storedFile(design, undefined, ({ boards }) =>
  Array.isArray(boards) && boards.some((board) => board?.mode === "component"),
);
export const spreadsheetFile = storedFile(sheet);

// Incomplete designs can still have a usable title while a board is being written.
export function designListing(raw: string) {
  const data = designFile.decode(raw);
  const { title } = z.object({ title: z.string().trim().min(1).max(200) }).parse(data);
  return { title, manifest: design.safeParse(data).data };
}
