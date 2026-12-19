// A maximized pane can hide the chat even after focus resolves. Tie the
// instruction to the actual attachment so it clears on removal or send.
export function attachedHint(key: string, url?: string) {
  if (url?.startsWith("paseo-artifacts://design/" + key + "/"))
    return "Attached in chat. Choose Restore pane if needed, then select Send.";
}

export async function focusAttached(composer: { focus(): Promise<void> }) {
  try {
    await composer.focus();
    return true;
  } catch {
    // The composer has already accepted the attachment. Only focus failed.
    return false;
  }
}

// Surface known, actionable RPC failures without leaking arbitrary server errors.
const busy = (error: unknown) => String(error).includes("Wait for this chat to finish.");
const noTools = (error: unknown) => String(error).includes("Artifacts tools are unavailable");

export function askFailure(error: unknown) {
  if (busy(error)) return { notice: "Wait for this chat to finish. Then retry Ask.", choose: false };
  if (noTools(error))
    return {
      notice: "This chat can’t use Artifacts tools. Choose another chat and try Ask again.",
      choose: true,
    };
  return { notice: "Check the file and chat connection. Retry Ask with an idle chat.", choose: true };
}

// The same causes as a title and one line, for the message under Ask in a design.
export function askProblem(error: unknown, pins: number) {
  const saved = pins ? "Your pins are saved. " : "";
  if (busy(error))
    return { title: "The chat is busy.", detail: saved + "Ask again when it’s done." };
  if (noTools(error))
    return { title: "This chat can’t use Artifacts.", detail: saved + "Choose another chat.", choose: true };
  return {
    title: "Couldn’t attach to the chat.",
    detail: saved + "Check the connection, then Ask again.",
  };
}
