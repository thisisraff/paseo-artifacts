export const presentationKeys = [
  "ArrowRight",
  "ArrowLeft",
  " ",
  "PageDown",
  "PageUp",
  "Home",
  "End",
  "Escape",
];

export function begin(count: number, selected: number) {
  return { count, index: selected, selected, active: true };
}

export function step(state: ReturnType<typeof begin>, key: string) {
  if (!state.active) return state;
  const last = state.count - 1;
  switch (key) {
    case "ArrowRight":
    case " ":
    case "PageDown":
    case "click":
      return { ...state, index: Math.min(last, state.index + 1) };
    case "ArrowLeft":
    case "PageUp":
      return { ...state, index: Math.max(0, state.index - 1) };
    case "Home":
      return { ...state, index: 0 };
    case "End":
      return { ...state, index: last };
    case "Escape":
      return { ...state, index: state.selected, active: false };
    default:
      return state;
  }
}

// One short-lived set per sandbox instance. Never treat arbitrary frame messages
// as keyboard events, even if they name a valid navigation key.
export function navigationTokens() {
  const tokens = Object.fromEntries(
    [...presentationKeys, "click"].map((key) => [key, crypto.randomUUID()]),
  );
  const keys = new Map<string, string>(Object.entries(tokens).map(([key, token]) => [token, key]));
  return {
    tokens,
    receive(message: unknown) {
      return typeof message === "string" ? keys.get(message) : undefined;
    },
  };
}
