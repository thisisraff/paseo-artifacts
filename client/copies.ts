import type { PluginClientContext } from "@getpaseo/plugin/client";
import { galleryBatch, listGallery, recent } from "../shared/gallery";
import { readImage } from "../shared/images";
import { fromEntry, type Entry } from "../shared/one-library";
import { readPoster } from "../shared/poster";
import { workspaceOptions } from "./destinations";
import { fileTarget, type OpenStudio } from "./workspace";

// The only place that relies on Paseo running every computer's copy of a plugin in one window.
// Its docs don't promise that, and `npm run qa:hosts` checks it. Where it isn't so, each copy
// finds only itself here, and the Library shows its own computer as it always has.
type Room = { entries: Set<unknown>; listeners: Set<() => void> };
const name = Symbol.for("paseo-artifacts.library");
const alone: Room = { entries: new Set(), listeners: new Set() };
function room(): Room {
  const shared = globalThis as { [name]?: Partial<Room> };
  const found = (shared[name] ??= { entries: new Set(), listeners: new Set() });
  return found.entries instanceof Set && found.listeners instanceof Set ? (found as Room) : alone;
}

function changed() {
  for (const listener of room().listeners)
    try {
      listener();
    } catch {
      /* Another copy's listener. Its own window code reports it. */
    }
}
export function watch(listener: () => void) {
  room().listeners.add(listener);
  return () => void room().listeners.delete(listener);
}

// Every readable copy by its computer. A reinstalled copy replaces the one before it.
export function copies(): Map<string, Entry> {
  return new Map([...room().entries].flatMap((value) => {
    const entry = fromEntry(value);
    return entry ? [[entry.serverId, entry] as const] : [];
  }));
}

// Offers this computer's cards to the copies for the others, until the plugin stops.
export function share(client: PluginClientContext, open: OpenStudio) {
  let entry: { v1: Entry } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  async function enter() {
    try {
      // Nothing in a plugin's client says which computer it is for, so ask that computer.
      const { self } = await client.paseo.hosts.list();
      if (stopped) return;
      entry = {
        v1: {
          serverId: self.serverId,
          cards: () => cards(client),
          open: (workspaceId, type, key) => open(workspaceId, fileTarget(type, key)),
          poster: (address) => client.rpc(readPoster, address),
          image: (input) => client.rpc(readImage, input),
        },
      };
      room().entries.add(entry);
      changed();
    } catch {
      if (!stopped) timer = setTimeout(() => void enter(), 3000);
    }
  }
  void enter();
  return () => {
    stopped = true;
    clearTimeout(timer);
    if (room().entries.delete(entry)) changed();
  };
}

async function cards(client: PluginClientContext) {
  const workspaces = await workspaceOptions(client.paseo);
  const rows = [];
  for (let i = 0; i < workspaces.length; i += 4)
    rows.push(...(await galleryBatch(workspaces.slice(i, i + 4), (input) => client.rpc(listGallery, input))));
  const missing = rows.filter((row) => row.unavailable).map(({ id, label }) => ({ id, label }));
  if (rows.length && missing.length === rows.length) throw Error("No workspace could be read.");
  return { cards: recent(rows), missing };
}
