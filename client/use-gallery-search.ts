import {
  useRpc,
  useActionScope,
  useActionHandler,
  type PluginClientContext,
} from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Platform, type ScrollView, type TextInput } from "react-native";
import type { Card } from "../shared/gallery";
import { searchGallery, type Hit } from "../shared/gallery-search";
import { titleHit } from "../shared/one-library";

const web: { shortcuts(focus: () => void, clear: () => boolean): () => void } | null =
  Platform.OS === "web" ? require("./gallery-search.web") : null;

const scopeName = "gallery";
const action = "gallery.search";
export function registerSearch(client: PluginClientContext) {
  const removeAction = client.addAction({
    id: action,
    title: "Search artifacts",
    context: "global",
  });
  const unbind = client.addKeybinding({ action, combo: "Mod+K", when: { scope: scopeName } });
  return () => {
    unbind();
    removeAction();
  };
}

// Session-only, scoped to this plugin registration and host. Never persist queries to settings.
type Position = {
  preview?: string;
  stars?: boolean;
  updated?: boolean;
  query: string;
  offset: number;
  limit: number;
};
const positions = new WeakMap<object, Map<string, Position>>();
function position(registration: object, host: string) {
  const hosts = positions.get(registration) ?? new Map<string, Position>();
  positions.set(registration, hosts);
  if (!hosts.has(host)) hosts.set(host, { query: "", offset: 0, limit: 24 });
  return hosts.get(host)!;
}

// Persist event changes in the registration's session cache, independently
// of the snapshot React used to initialise this screen.
function remember(registration: object, host: string, patch: Partial<Position>) {
  Object.assign(position(registration, host), patch);
}

export function useGallerySearch<T extends Card>(
  owner: object,
  host: string,
  cards: T[],
  loading: boolean,
  version: number,
  covered: boolean,
  // Match titles already here instead of asking this computer to search its files.
  titles = false,
  phone = false,
) {
  const [local] = useState(() => ({}));
  const registration = phone ? local : owner;
  const saved = position(registration, host);
  const [preview, setPreview] = useState(saved.preview);
  const show = useCallback(
    (id?: string) => {
      remember(registration, host, { preview: id });
      setPreview(id);
    },
    [registration, host],
  );
  const hidden = covered || !!preview;
  const input = useRef<TextInput>(null);
  const scope = useActionScope(scopeName, { active: !hidden });
  useActionHandler(action, () => input.current?.focus(), { scope });
  const scroll = useRef<ScrollView>(null);
  const restore = useRef(true);
  const [limit, setLimit] = useState(saved.limit);
  const [query, setQuery] = useState(saved.query);
  const [stars, setStars] = useState(!!saved.stars);
  const [updated, setUpdated] = useState(!!saved.updated);
  const [term, setTerm] = useState(query.trim());
  const change = useCallback(
    (text: string) => {
      remember(registration, host, { query: text, offset: 0, limit: 24 });
      setLimit(24);
      setQuery(text);
      if (!text.trim()) setTerm("");
      scroll.current?.scrollTo({ y: 0, animated: false });
    },
    [registration, host],
  );
  useEffect(() => {
    const timer = setTimeout(() => setTerm(query.trim()), 150);
    return () => clearTimeout(timer);
  }, [query]);
  useEffect(() => {
    if (!hidden)
      return web?.shortcuts(
        () => input.current?.focus(),
        () => {
          if (!saved.query) return false;
          change("");
          return true;
        },
      );
  }, [change, saved, hidden]);

  const found = useMatches(host, cards, titles ? "" : query, term, version, loading);
  const active = !!query.trim();
  const hit = (card: Card) => (titles ? (active ? titleHit(card, query) : undefined) : found.hit(card));
  const { busy, failed } = found;
  const filtered = (active ? cards.filter(hit) : cards).filter((card) => !stars || card.starred);
  const count = filtered.filter((card) => card.updated).length;
  const items = updated ? filtered.filter((card) => card.updated) : filtered;
  // A remount can briefly have no cards while workspace pages and search reload.
  const missing = preview && !loading && !busy && !items.some((item) => item.artifactId === preview);
  useLayoutEffect(() => {
    if (missing) show();
  }, [missing, show]);
  useLayoutEffect(() => {
    if (hidden) restore.current = true;
    else if (restore.current && !loading && !busy) {
      scroll.current?.scrollTo({ y: saved.offset, animated: false });
      restore.current = false;
    }
  }, [busy, loading, saved, hidden]);
  return {
    preview,
    show,
    stars,
    updated,
    count,
    reset: () => {
      remember(registration, host, { stars: false, updated: false });
      setStars(false);
      setUpdated(false);
      change("");
    },
    selectStars: (value: boolean) => {
      remember(registration, host, { stars: value });
      setStars(value);
      change(query);
    },
    toggleUpdated: () => {
      remember(registration, host, { updated: !updated });
      setUpdated(!updated);
      change(query);
    },
    query,
    change,
    input,
    scroll,
    hit,
    active,
    busy,
    items,
    limit,
    failed,
    more: () => {
      remember(registration, host, { limit: limit + 24 });
      setLimit(limit + 24);
    },
    remember: (offset: number) => {
      if (!restore.current) remember(registration, host, { offset });
    },
  };
}

export function useMatches(
  host: string,
  cards: Card[],
  query: string,
  term: string,
  version: number,
  loading: boolean,
) {
  const search = useRpc(searchGallery);
  const active = !!query.trim();
  const ready = active && query.trim() === term && !loading;
  const results = useQuery({
    queryKey: ["paseo-artifacts", host, "search", term, version],
    enabled: ready,
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => {
      const hits = new Map<string, Hit>();
      const workspaces = [...new Set(cards.map((card) => (card.archive ? undefined : card.id)))];
      let failed = false;
      for (let i = 0; i < workspaces.length && !signal.aborted; i += 8) {
        await Promise.all(
          workspaces.slice(i, i + 8).map(async (workspaceId) => {
            try {
              for (const hit of await search({ query: term, workspaceId }))
                hits.set(JSON.stringify([workspaceId, hit.artifactId]), hit);
            } catch {
              failed = true;
            }
          }),
        );
      }
      return { hits, failed };
    },
  });
  function hit(card: Card) {
    if (ready)
      return results.data?.hits.get(
        JSON.stringify([card.archive ? undefined : card.id, card.artifactId]),
      );
  }
  return {
    active,
    hit,
    busy: active && (!ready || results.isFetching),
    failed: ready && (results.isError || results.data?.failed),
  };
}
