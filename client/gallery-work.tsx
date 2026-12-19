import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useEffect, useState } from "react";
import { View, Text, Pressable, TextInput, ScrollView } from "react-native";
import type { Card } from "../shared/gallery";
import { displayFormat, formats, type StartingPoint } from "../shared/library";
import { useMatches } from "./use-gallery-search";
import { useVersion, VersionPreview } from "./quick-look";

type Picker = {
  theme: PluginTheme;
  host: string;
  cards: Card[];
  version: number;
  close: () => void;
  attach: (card: Card, mode: StartingPoint["mode"]) => void;
};

export function YourWork(props: Picker) {
  const { theme, host, cards, version, close } = props;
  const [selected, select] = useState<Card>();
  const [query, change] = useState("");
  const [term, setTerm] = useState("");
  const [count, limit] = useState(12);
  useEffect(() => {
    const timer = setTimeout(() => {
      setTerm(query.trim());
      limit(12);
    }, 150);
    return () => clearTimeout(timer);
  }, [query]);
  const { active, hit, busy, failed } = useMatches(host, cards, query, term, version, false);
  const items = cards.filter((card) => !!card.artifactId && !card.broken && (!active || hit(card)));
  const c = theme.colors;
  const text = { color: c.foreground, fontSize: 14 };
  const muted = { color: c.foregroundMuted, fontSize: 13 };
  return (
    <View style={{ gap: 14 }}>
      <Pressable
        accessibilityRole="button"
        onPress={() => (selected ? select(undefined) : close())}
        style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingVertical: 6 }}
      >
        <Icon name="ChevronLeft" size={16} color={c.foreground} />
        <Text style={text}>{selected ? "Your work" : "Back to brief"}</Text>
      </Pressable>
      {selected ? (
        <Inspect {...props} card={selected} />
      ) : (
        <>
          <TextInput
            autoFocus
            accessibilityRole="search"
            accessibilityLabel="Search your work"
            value={query}
            onChangeText={change}
            maxLength={256}
            placeholder="Search your work"
            placeholderTextColor={c.foregroundMuted}
            style={{
              ...text,
              padding: 12,
              borderColor: c.border,
              borderWidth: 1,
              borderRadius: 10,
            }}
          />
          {failed && <Text style={muted}>Some workspaces could not be searched.</Text>}
          {busy ? (
            <Text style={muted}>Searching…</Text>
          ) : !items.length ? (
            <Text style={muted}>
              {active ? "No results for “" + query + "”" : "No available sources."}
            </Text>
          ) : (
            <ScrollView keyboardShouldPersistTaps="handled" style={{ maxHeight: 360 }}>
              {items.slice(0, count).map((card) => (
                <Pressable
                  key={card.artifactId}
                  accessibilityRole="button"
                  accessibilityLabel={"Inspect " + card.title + " · " + card.label}
                  onPress={() => select(card)}
                  style={{
                    paddingVertical: 12,
                    gap: 5,
                    borderBottomWidth: 1,
                    borderColor: c.border,
                  }}
                >
                  <Text style={{ ...text, fontWeight: "600" }}>{card.title}</Text>
                  <Text style={muted}>
                    {formats[displayFormat(card)]} · {card.label}
                  </Text>
                  {hit(card) && (
                    <Text numberOfLines={2} style={muted}>
                      {hit(card)?.snippet}
                    </Text>
                  )}
                </Pressable>
              ))}
              {items.length > count && (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => limit(count + 12)}
                  style={{ padding: 12 }}
                >
                  <Text style={text}>Show more</Text>
                </Pressable>
              )}
            </ScrollView>
          )}
        </>
      )}
    </View>
  );
}

function Inspect({ host, theme, card, attach }: Picker & { card: Card }) {
  const [board, choose] = useState(0);
  const { data, isError, refetch } = useVersion(host, card, board);
  const c = theme.colors;
  const text = { color: c.foreground, fontSize: 14 };
  const muted = { color: c.foregroundMuted, fontSize: 13 };
  function button(label: string, press: () => void, selected = false, key = label) {
    return (
      <Pressable
        key={key}
        accessibilityRole="button"
        onPress={press}
        style={{
          padding: 12,
          backgroundColor: selected ? c.surface2 : c.surface1,
          borderRadius: 9,
        }}
      >
        <Text style={{ ...text, fontWeight: "500" }}>{label}</Text>
      </Pressable>
    );
  }
  return (
    <>
      <Text style={{ ...text, fontSize: 20, fontWeight: "600" }}>{card.title}</Text>
      <Text style={muted}>
        {formats[displayFormat(card)]} · {card.label}
      </Text>
      {isError ? (
        <>
          <Text style={muted}>This source is unavailable. Check its workspace or snapshot.</Text>
          {button("Retry", () => void refetch())}
        </>
      ) : !data ? (
        <Text style={muted}>Loading preview…</Text>
      ) : (
        <>
          <VersionPreview theme={theme} data={data} compact />
          {data.labels && data.labels.length > 1 && (
            <ScrollView horizontal contentContainerStyle={{ gap: 5 }}>
              {data.labels.map((label, i) =>
                button(label, () => choose(i), board === i, String(i)),
              )}
            </ScrollView>
          )}
          <Text style={muted}>
            Start with a separate copy or give the agent read-only context for a new artifact. The
            original stays unchanged.
          </Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {button("Make a copy", () => attach(card, "copy"))}
            {button("Use as reference", () => attach(card, "reference"))}
          </View>
        </>
      )}
    </>
  );
}
