import { defineSettings } from "@getpaseo/plugin";
import { useHosts, useSettings } from "@getpaseo/plugin/client";
import { useQueries } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState, type ComponentProps } from "react";
import { Pressable, Text, View } from "react-native";
import { z } from "zod";
import type { Card } from "../shared/gallery";
import {
  cached, cacheSchema, computerState, merged, readCards, remember, within, type Shown,
} from "../shared/one-library";
import { ago } from "./artifact-labels";
import { defined } from "./briefs";
import { copies, watch } from "./copies";
import { Library, type Others } from "./library";

const choiceSettings = defineSettings({
  id: "library-computer",
  scope: "device",
  version: 1,
  // A computer's ID, or nothing for all of them.
  schema: z.object({ show: z.string().optional() }),
});
const cacheSettings = defineSettings({
  id: "library-last-seen",
  scope: "device",
  version: 1,
  schema: cacheSchema,
});
// Paseo ends a plugin request after 30 seconds. One slow computer holds up only its own cards.
const readLimit = 30000;
// A copy joins a moment after its computer connects. Don't call that unavailable.
const settling = 5000;

type Host = ReturnType<typeof useHosts>[number];
type Turn = { online: boolean; at: number; left?: number };

// When each computer last came on or went off while this Library was open.
function useTurns(hosts: readonly Host[]) {
  const [turns, setTurns] = useState<Record<string, Turn>>({});
  const [now, setNow] = useState(Date.now);
  const state = JSON.stringify(hosts.map((host) => [host.serverId, host.status === "online"]));
  useEffect(() => {
    const at = Date.now();
    setTurns((before) =>
      Object.fromEntries((JSON.parse(state) as [string, boolean][]).map(([id, online]) => {
        const last = before[id];
        if (last?.online === online) return [id, last];
        return [id, { online, at, left: last?.online ? at : last?.left }];
      })),
    );
    const timer = setTimeout(() => setNow(Date.now()), settling + 50);
    return () => clearTimeout(timer);
  }, [state]);
  return (id: string) => ({ left: turns[id]?.left, waited: !!turns[id] && now - turns[id].at >= settling });
}

// The Library of one computer, joined by the cards of every other computer in this app.
export function OneLibrary(props: ComponentProps<typeof Library>) {
  const { host, theme, navigation } = props;
  const hosts = useHosts();
  const turn = useTurns(hosts);
  const choice = useSettings(choiceSettings);
  const cache = useSettings(cacheSettings);
  const [entries, setEntries] = useState(copies);
  useEffect(() => {
    const update = () => setEntries(copies());
    update();
    return watch(update);
  }, []);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(timer);
  }, []);

  const others = hosts.filter((other) => other.serverId !== host.id);
  const reads = useQueries({
    queries: others.map(({ serverId, status }) => {
      const entry = entries.get(serverId);
      return {
        queryKey: ["paseo-artifacts", "computer", serverId, "cards"],
        enabled: !!entry && status === "online",
        queryFn: async () => readCards(await within(entry!.cards(), readLimit)),
        retry: false,
        refetchOnWindowFocus: false,
        // Its plugin can start a little after its connection returns.
        refetchInterval: (query: { state: { status: string } }) => (query.state.status === "error" ? 5000 : false),
      };
    }),
  });

  // The Library reads its own computer, and reports each finished read here to be remembered.
  const [own, setOwn] = useState<{ cards: Card[]; seen: number; missing: string[] }>();
  const report = useCallback(
    (cards: Card[], seen: number, missing: string[]) =>
      setOwn((last) => (last && last.seen >= seen ? last : { cards, seen, missing })),
    [],
  );
  // An unreadable cache, or one from a newer Artifacts, is left alone: live cards only.
  const known = cache.status === "ready" ? cache.values.computers : undefined;
  const named = hosts.map(({ serverId, label }) => ({ id: serverId, label }));
  const next = known && remember(known, named.some(({ id }) => id === host.id) ? named : [], [
    ...(own ? [{ id: host.id, ...own }] : []),
    ...others.map(({ serverId }, i) => ({
      id: serverId,
      seen: Math.max(reads[i].dataUpdatedAt, turn(serverId).left ?? 0),
      cards: reads[i].data?.cards,
      missing: reads[i].data?.missing.map((workspace) => workspace.id),
    })),
  ]);
  const { save, saving } = cache;
  const revision = cache.status === "ready" ? cache.revision : undefined;
  const tried = useRef<string>(undefined);
  useEffect(() => {
    // One try per revision. Another window's save brings a new one.
    if (!next || next === known || saving || !revision || tried.current === revision) return;
    tried.current = revision;
    void save({ computers: next }, revision);
  }, [next, known, saving, revision, save]);

  const [picked, pick] = useState<{ show?: string }>();
  const wanted = (picked ?? (choice.status === "ready" ? choice.values : undefined))?.show;
  const show = named.some(({ id }) => id === wanted) ? wanted : undefined;

  const rows = others.map((other, i) => {
    const read = reads[i];
    const { serverId: id, label } = other;
    const entry = entries.get(id);
    const state = computerState({
      status: other.status,
      listed: !!entry,
      waited: turn(id).waited,
      answered: !!read.data,
      // The next try has no error of its own yet.
      failed: read.isError || (read.isPending && read.errorUpdateCount > 0),
    });
    const last = cached(next ?? {}, id);
    const live = state === "live";
    return {
      id,
      label,
      state,
      missing: live ? read.data!.missing : [],
      seen: last.seen,
      computer: { id, label, live, seen: live || state === "loading" ? undefined : last.seen, poster: live ? entry!.poster : undefined },
      cards: live ? read.data!.cards : last.cards,
    };
  }).filter((row) => !show || row.id === show);

  // This page outlives its own computer's connection, so its cards can go grey too.
  const self = hosts.find(({ serverId }) => serverId === host.id);
  const here = {
    id: host.id,
    label: host.label,
    state: computerState({ status: self?.status ?? "online", listed: true, waited: turn(host.id).waited, answered: true, failed: false }),
    missing: [],
    seen: turn(host.id).left,
  };
  const mine = !show || show === host.id;

  const c = theme.colors;
  const muted = { color: c.foregroundMuted, fontSize: theme.fontSize?.sm ?? 13 };
  const notes = [...(mine ? [here] : []), ...rows].flatMap(({ id, label, state, missing, seen }) => {
    const text =
      state === "offline" ? `${label} is offline${seen ? ` · last seen ${ago(seen, now)}` : ""}`
      : state === "unavailable" ? `Artifacts isn’t available on ${label} from this app. Allow or update it in Settings, under ${label}’s plugins.`
      : state === "failed" ? `Couldn’t load artifacts from ${label}. Trying again.`
      : state === "loading" ? (id === host.id ? undefined : `Loading artifacts from ${label}…`)
      : missing.length ? `Couldn’t load from ${label}: ${missing.map((workspace) => workspace.label).join(", ")}. Refresh to retry.`
      : undefined;
    return text ? [<Text key={id} role="status" style={muted}>{text}</Text>] : [];
  });

  const computers: Others | undefined = hosts.length < 2 ? undefined : {
    mine: mine ? { id: host.id, label: host.label, live: here.state === "live", seen: here.state === "offline" ? here.seen : undefined } : undefined,
    cards: merged(rows.map(({ computer, cards }) => ({ ...computer, cards }))),
    // This computer alone keeps its full search. Across computers only titles are searched.
    titles: show !== host.id,
    quiet: notes.length > 0 || rows.some((row) => row.state === "loading"),
    report,
    refresh: () => {
      for (const read of reads) if (read.isEnabled) void read.refetch();
      setNow(Date.now());
    },
    open: ({ computer, id, type, key }: Shown) => {
      navigation?.openWorkspace({ workspaceId: id, serverId: computer.id });
      entries.get(computer.id)?.open(id, type, key);
    },
    header: (
      <View style={{ gap: 8 }}>
        <View role="radiogroup" accessibilityLabel="Computers" style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {[{ id: undefined, label: "All computers" }, ...named].map(({ id, label }) => {
            const selected = show === id;
            return (
              <Pressable
                key={id ?? "all"}
                accessibilityRole="radio"
                aria-checked={selected}
                accessibilityState={{ checked: selected }}
                onPress={() => {
                  pick({ show: id });
                  if (choice.status === "ready") void choice.save(defined({ show: id }), choice.revision);
                }}
                style={{
                  paddingVertical: 6,
                  paddingHorizontal: 10,
                  borderRadius: 7,
                  backgroundColor: selected ? c.surface2 : c.surface1,
                }}
              >
                <Text style={{ ...muted, color: selected ? c.foreground : c.foregroundMuted, fontWeight: selected ? "600" : "400" }}>
                  {label}
                </Text>
              </Pressable>
            );
          })}
        </View>
        {notes}
      </View>
    ),
  };
  return <Library {...props} others={computers} />;
}
