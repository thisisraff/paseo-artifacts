// useBoardData, what an App imports from "artifacts". It keeps values in the saved data that
// boardData reaches. Bundled into the App runtime.
import { useCallback, useMemo, useSyncExternalStore } from "react";

const loading = { state: "loading", message: "" };
const saving = { state: "saving", message: "" };
const saved = { state: "saved", message: "" };
const refused = (error) => ({ state: "refused", message: error.message });
const late = Error("Your last change wasn’t saved, because the saved data hadn’t loaded. Make it again.");

// JSON turns a Map or Set into {} without a word, and the App would break when it next opens.
function plain(value) {
  JSON.stringify(value, (_, part) => {
    if (part instanceof Map || part instanceof Set)
      throw TypeError("useBoardData saves plain JSON. Turn this Map or Set into an array or object first.");
    return part;
  });
  return value;
}
const change = (value, next, initial) =>
  plain(typeof next === "function" ? next(value === undefined ? initial : value) : next);

// One key, shared by every component that uses it. An undefined value means that nothing is saved.
function open(key) {
  let state = { value: undefined, status: loading };
  let loaded = false;
  let reading = false;
  let writes = 0;
  // Changes made before the saved value is here. Writing them would replace it unseen.
  let early = [];
  const listeners = new Set();
  function show(value, status) {
    state = { value, status };
    for (const listener of listeners) listener();
  }
  async function read(again) {
    if (reading) return;
    reading = true;
    show(state.value, loading);
    let found;
    try {
      found = (await globalThis.boardData.get(key)) ?? undefined;
    } catch (error) {
      return show(state.value, refused(error));
    } finally {
      reading = false;
    }
    loaded = true;
    const changes = early;
    early = [];
    let value = found;
    let dropped = false;
    for (const { next, initial } of changes) {
      // A plain value was worked out without the saved one, so it can't replace it.
      if (typeof next === "function" || found === undefined) value = change(value, next, initial);
      else dropped = true;
    }
    if (value !== found) return write(value);
    show(value, dropped && again ? refused(late) : saved);
  }
  async function write(value) {
    const turn = ++writes;
    show(value, saving);
    const result = await (value === undefined ? globalThis.boardData.delete(key) : globalThis.boardData.set(key, value)).then(() => saved, refused);
    // A refused value stays on screen, and the next change saves it too.
    if (turn === writes) show(state.value, result);
  }
  return {
    get: () => state,
    subscribe(listener) {
      listeners.add(listener);
      if (!loaded && !reading && state.status === loading) void read();
      return () => listeners.delete(listener);
    },
    set(next, initial) {
      const value = change(state.value, next, initial);
      if (Object.is(value, state.value)) return;
      if (loaded) return void write(value);
      early.push({ next, initial });
      show(value, state.status);
      void read(true);
    },
  };
}
const stores = new Map();

export function useBoardData(key, initial) {
  if (!stores.has(key)) stores.set(key, open(key));
  const store = stores.get(key);
  // Like useState, only the first initial value counts.
  // oxlint-disable-next-line react-hooks/exhaustive-deps
  const first = useMemo(() => plain(typeof initial === "function" ? initial() : initial), [key]);
  const { value, status } = useSyncExternalStore(store.subscribe, store.get);
  const set = useCallback((next) => store.set(next, first), [store, first]);
  return [value === undefined ? first : value, set, status];
}
