import type { Pin } from "../shared/feedback";
import type { Editing } from "./workspace";

type Comment = NonNullable<Editing["comment"]>;
type Board = { id: string; title?: string };

export type AskMessage =
  | { kind: "attached"; hidden: boolean }
  | { kind: "problem"; title: string; detail: string; choose?: boolean }
  | { kind: "choose" }
  | { kind: "closed" }
  | { kind: "older" };
// One value, so only one card, list or message can be open.
export type Open =
  | { kind: "write"; hint?: string; problem?: string }
  | { kind: "pin"; pin: number; problem?: string }
  | { kind: "list" }
  | { kind: "style" }
  | { kind: "ask"; message: AskMessage };

// What stays when a comment closes: words the user typed, never an empty or untouched one.
export function leave(comment: Comment | undefined, pins: readonly Pin[]) {
  if (!comment?.text.trim()) return;
  return pins.some((p) => p.pin === comment.pin && p.text === comment.text) ? undefined : comment;
}
export function close(next: Open | undefined, comment: Comment | undefined, pins: readonly Pin[]) {
  return { open: next, comment: next?.kind === "write" ? comment : leave(comment, pins) };
}

// What is open when a view starts: the pin it was opened for, or else a comment that was being written.
export function firstOpen(pin: number | undefined, comment: Comment | undefined): Open | undefined {
  if (pin && pin !== comment?.pin) return { kind: "pin", pin };
  return comment?.text ? { kind: "write" } : undefined;
}

type Status = {
  label: string;
  tone: "send" | "agent" | "check" | "danger" | "done";
  done: boolean;
  detail?: string;
  agent?: string;
};
// "hidden" is a block that an App has but isn't showing, such as on another tab.
export function pinStatus(pin: Pin, removed: boolean | "hidden" = false): Status {
  if (pin.undone)
    return {
      label: "Undone",
      tone: "done",
      done: false,
      detail: "You undid the agent’s change. Reopen to send it again.",
    };
  if (pin.noChange) return { label: "No change", tone: "done", done: true, agent: pin.noChange };
  if (pin.resolution) return { label: "Resolved", tone: "done", done: true, agent: pin.resolution };
  if (pin.sent)
    return {
      label: "With the agent",
      tone: "agent",
      done: false,
      detail: "The agent has it and is working.",
    };
  if (removed === true)
    return {
      label: "Element removed",
      tone: "danger",
      done: false,
      detail: "Its element isn’t on the board any more.",
    };
  if (pin.retry === "unverified")
    return {
      label: "Check result",
      tone: "check",
      done: false,
      detail:
        "This may have changed, but the pin isn’t marked done. Looks right? Delete the pin. If not, Ask again.",
    };
  if (pin.retry === "not-applied")
    return {
      label: "Not done",
      tone: "check",
      done: false,
      detail: "The agent finished without changing this. Ask again.",
    };
  if (pin.unconfirmed)
    return {
      label: "Check the chat",
      tone: "check",
      done: false,
      detail: "We can’t tell if the agent read this. Check the chat, then Ask again.",
    };
  if (removed)
    return {
      label: "Not showing",
      tone: "check",
      done: false,
      detail: "The App isn’t showing this right now. You can still Ask.",
    };
  return { label: "To send", tone: "send", done: false };
}

export function listPins<P extends Pin>(pins: readonly P[], boards: readonly Board[]) {
  const sorted = [...pins].sort((a, b) => a.pin - b.pin);
  const ids = [...new Set([...boards.map((b) => b.id), ...sorted.map((p) => p.board)])].filter((id) =>
    sorted.some((p) => p.board === id),
  );
  const open = sorted.filter((p) => !pinStatus(p).done);
  const title = (id: string) => boards.find((b) => b.id === id)?.title ?? id;
  return {
    groups: ids
      .map((id) => ({
        id,
        title: ids.length > 1 ? title(id) : undefined,
        pins: open.filter((p) => p.board === id),
      }))
      .filter((group) => group.pins.length),
    done: sorted.filter((p) => pinStatus(p).done),
  };
}

// Read out when it changes, so an agent's progress isn't only visible.
export function summary(pins: readonly Pin[]) {
  const done = pins.filter((p) => pinStatus(p).done).length;
  const sent = pins.filter((p) => pinStatus(p).tone === "agent").length;
  const waiting = pins.filter((p) => !p.sent).length;
  return [
    waiting && waiting + " to send",
    sent && sent + " with the agent",
    done && done + " done",
  ]
    .filter(Boolean)
    .join(", ");
}

export function askLabel({
  waiting,
  change,
  working,
  wide,
}: {
  waiting: number;
  // How the chat's attachment differs from the pins. Undefined without one.
  change: number | "update" | undefined;
  working: boolean;
  wide: boolean;
}) {
  if (change === 0) return wide ? "Attached to the chat" : "Attached";
  if (change === "update") return "Ask · update";
  if (change) return "Ask · " + change + " new";
  if (!waiting) return "Ask";
  if (working) return "Chat is working";
  return wide ? "Ask about " + waiting + (waiting === 1 ? " pin" : " pins") : "Ask · " + waiting;
}
