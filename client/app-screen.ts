import type { PluginAttachmentItem } from "@getpaseo/plugin";
import type { PluginComposer } from "@getpaseo/plugin/client";
import type { AppError } from "../shared/app-error";
import { source } from "../shared/feedback";
import { ago } from "./artifact-labels";

// Why Paseo isn't running the frame. "stopped" means another preview took over.
export type Stopped = "stopped" | "timeout" | "hang" | "navigation" | "load" | "csp";
const reasons = {
  timeout: "It took too long to start.",
  hang: "It was busy for too long, as in an endless loop.",
  navigation: "It tried to open another page, so it was stopped.",
  load: "Its preview didn’t load.",
  csp: "Its preview was blocked.",
};

export type Failure = Pick<AppError, "message" | "line" | "component" | "details"> & {
  board: string;
  sourceRevision: string;
  // Rendering failed, which old saved data can cause on every open.
  crashed?: boolean;
};
type Screen = {
  // "dim" is the App as the runtime left it. "still" is the last good picture, or an empty state.
  stage: "loading" | "app" | "dim" | "still";
  banner?: { title: string; text: string; details: string };
  note?: string;
  // The line to mark in Code.
  line?: number;
  failure?: Failure;
};

// Everything the App view shows around the frame. Something is wrong only when there is a banner.
export function appScreen({
  page,
  opened,
  failure,
  stopped,
  empty,
  now,
}: {
  page: { id: string; file: string; sourceRevision?: string; error: string | null; source?: string };
  opened?: { code: string | null; savedAt?: number };
  failure?: AppError;
  stopped?: Stopped;
  // It runs, but nothing is on screen.
  empty?: boolean;
  now: number;
}): Screen {
  const quote = (line?: number) => {
    const code = line && page.source?.split("\n")[line - 1];
    return code ? `\n\nline ${line}: ${code.slice(0, 300)}` : "";
  };
  const describe = (error: Omit<Failure, "board" | "sourceRevision">) => ({
    line: error.line,
    failure: { board: page.id, sourceRevision: page.sourceRevision ?? "", ...error },
  });
  const crashed = failure?.kind === "crash";
  const stage = stopped ? "still" : crashed ? (failure.drawn ? "dim" : "still") : "app";
  const ended = stopped && stopped !== "stopped" ? reasons[stopped] : undefined;
  if (page.error) {
    const message = page.error.slice(0, 2000);
    const line = Number(/\bline (\d+)/i.exec(message)?.[1]) || undefined;
    const banner = {
      title: opened?.code === null ? "The App couldn’t start" : "The new version doesn’t compile",
      // The rest can be a long list of names.
      text: message.split(" It exports: ")[0],
      details: page.file + "\n" + message + quote(line),
    };
    if (!opened) return { stage: "loading", banner, ...describe({ message, line }) };
    if (opened.code === null) return { stage: "still", banner, ...describe({ message, line }) };
    return {
      stage,
      banner,
      note: "Showing the last working version" + (opened.savedAt ? ", saved " + ago(opened.savedAt, now) : "") + ".",
      ...describe({ message, line }),
    };
  }
  if (!opened) return { stage: "loading" };
  if (failure && (crashed || !ended)) {
    const { message, line, component, details } = failure;
    const where = [component && "in " + component, line && "line " + line].filter(Boolean).join(", ");
    return {
      stage,
      banner: {
        title: !crashed
          ? "Something in the App failed"
          : failure.drawn
            ? "The App stopped with an error"
            : "The App couldn’t start",
        text: message + (where ? ` (${where})` : ""),
        details: (details ?? message) + quote(line),
      },
      ...describe({ message, line, component, details, ...(crashed && { crashed }) }),
    };
  }
  if (stopped === "stopped")
    return { stage, note: "Paused while another preview runs. Choose Restart to run it here." };
  if (ended) {
    const title = stopped === "hang" ? "The App stopped responding" : "The App stopped";
    return { stage, banner: { title, text: ended, details: ended }, ...describe({ message: title + ". " + ended }) };
  }
  return empty ? { stage, note: "Nothing was drawn. The App runs, but its screen is empty." } : { stage };
}

type Composer = Pick<PluginComposer, "prompt" | "setPrompt" | "addAttachment">;
// Touches the chat box only once the error is ready to attach, and never replaces typed text.
export async function attachFailure(
  // A composer is a snapshot, so read it again after waiting.
  composer: () => Composer | undefined,
  prepare: () => Promise<PluginAttachmentItem>,
) {
  const item = await prepare();
  const box = composer();
  if (!box) throw Error("The chat closed.");
  box.addAttachment({ sourceId: source.id, item });
  if (!box.prompt.trim()) box.setPrompt("Fix this error.");
}
