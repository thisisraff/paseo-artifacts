import { runs } from "../shared/design";
import { opensApp } from "../shared/library";
import { artifactsFolder } from "./files";
import { designListing, NewerArtifacts } from "./storage-format";
import { read } from "./store";
import { lstat, readdir, realpath } from "node:fs/promises";
import { join } from "node:path";

async function inspect(path: string) {
  try {
    const stat = await lstat(path);
    if (stat.isSymbolicLink()) throw new Error("Unexpected link");
    return stat;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function listDesigns(workspace: string) {
  try {
    const artifacts = join(await realpath(workspace), artifactsFolder);
    const root = join(artifacts, "designs");
    if (!(await inspect(artifacts)) || !(await inspect(root))) return [];

    const items = [];
    for (const key of (await readdir(root)).sort()) {
      const folder = join(root, key);
      try {
        if (!(await inspect(folder))?.isDirectory()) continue;
        const path = join(folder, "design.json");
        if (!(await inspect(path))) continue;
        const { title, manifest } = designListing(await read(path));
        const poster = manifest?.boards.find((b) => runs(b.mode))?.id;
        items.push({
          key, type: "design" as const, title,
          ...(manifest?.kind ? { kind: manifest.kind } : {}),
          ...opensApp(manifest?.boards),
          ...(poster ? { poster } : {}),
        });
      } catch (error) {
        items.push({
          key, type: "design" as const, title: key, broken: true as const,
          ...(error instanceof NewerArtifacts ? { newer: true as const } : {}),
        });
      }
    }
    return items;
  } catch {
    throw new Error(
      "Check artifacts/designs for unreadable files, links or invalid design.json files.",
    );
  }
}
