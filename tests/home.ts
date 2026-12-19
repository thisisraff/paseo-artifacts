import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// Each node:test worker gets its own history. Never inherit the user's profile.
export const home = mkdtempSync(join(tmpdir(), "artifacts-test-home-"));
process.env.PASEO_HOME = home;
process.once("exit", () => rmSync(home, { recursive: true, force: true }));
