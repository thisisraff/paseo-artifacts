import { tmpdir } from "node:os";
import { join } from "node:path";
import { lstat, mkdir, mkdtemp, readFile, rm, rmdir, writeFile } from "node:fs/promises";

export async function profile(args) {
  const resume = args.includes("--resume");
  const keep = args.includes("--keep");
  const prefix = join(tmpdir(), "artifacts-qa-");
  const token = resume ? args[args.indexOf("--resume") + 1] : undefined;
  if (resume && !/^[a-zA-Z0-9]{6}$/.test(token ?? ""))
    throw Error("Use the six-character token from --keep.");
  const root = resume ? prefix + token : await mkdtemp(prefix);
  const marker = join(root, ".artifacts-review");
  if (resume) {
    for (const path of [root, join(root, ".paseo")]) {
      const info = await lstat(path);
      if (!info.isDirectory() || info.uid !== process.getuid()) throw Error("Unsafe QA home");
    }
    if ((await readFile(marker, "utf8")) !== process.cwd())
      throw Error("Not a QA home for this checkout");
    for (const name of [".codex", "web", "electron"]) {
      if ((await lstat(join(root, name)).catch(() => null))?.isSymbolicLink())
        throw Error("Redirected QA directory");
    }
  } else await writeFile(marker, process.cwd(), { flag: "wx" });
  const lock = join(root, ".active");
  await mkdir(lock);
  return {
    root,
    resume,
    token: root.slice(-6),
    release: async () => {
      if (keep || resume) await rmdir(lock);
      else await rm(root, { recursive: true, force: true });
    },
  };
}
