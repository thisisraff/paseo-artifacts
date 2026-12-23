import { useRpc } from "@getpaseo/plugin/client";
import type { PluginTheme } from "@getpaseo/plugin";
import { HtmlFrame, Markdown } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Text, View } from "react-native";
import { diagramLimit, documentParts, drawDiagrams, svgImage, type Part } from "../shared/pictures";

// Paseo's Markdown, plus SVG pictures and a reason under each diagram it can't draw.
export function DocumentMarkdown({ children, theme }: { children: string; theme: PluginTheme }) {
  const parts = useMemo(() => documentParts(children), [children]);
  const sources = [...new Set(parts.flatMap((part) => part.diagrams))].slice(0, diagramLimit);
  const draw = useRpc(drawDiagrams);
  const { data } = useQuery({
    queryKey: ["paseo-artifacts", "", "diagrams", sources],
    queryFn: () => draw({ sources }),
    enabled: sources.length > 0,
    retry: false,
    staleTime: Infinity,
  });
  if (parts.length === 1 && !parts[0].svg && !sources.length) return <Markdown>{children}</Markdown>;
  return (
    <View style={{ gap: 12 }}>
      {parts.map((part, i) =>
        part.svg !== undefined ? (
          <Picture key={i + part.svg} part={part} theme={theme} />
        ) : (
          <View key={i} style={{ gap: 6 }}>
            <Markdown>{part.text}</Markdown>
            {part.diagrams.map((source) => {
              const result = data?.[sources.indexOf(source)];
              return result && "error" in result ? (
                <Problem key={source} theme={theme} text={"Diagram not drawn. " + result.error} />
              ) : null;
            })}
          </View>
        ),
      )}
    </View>
  );
}

function Problem({ theme, text }: { theme: PluginTheme; text: string }) {
  return (
    <Text selectable style={{ color: theme.colors.statusDanger, fontSize: theme.fontSize?.sm ?? 13 }}>
      {text}
    </Text>
  );
}

function Picture({ part, theme }: { part: Part; theme: PluginTheme }) {
  const image = useMemo(() => svgImage(part.svg!), [part.svg]);
  const [broken, setBroken] = useState(false);
  if (!image || broken)
    return (
      <View style={{ gap: 6 }}>
        <Markdown>{part.text}</Markdown>
        <Problem theme={theme} text="Picture not drawn. Check that the SVG is complete and valid." />
      </View>
    );
  // White in both themes, because most pictures are drawn for a light page.
  return (
    <View style={{ borderRadius: 8, overflow: "hidden", backgroundColor: "#fff" }}>
      <HtmlFrame
        html={`<style>html{color-scheme:light}body{margin:0;background:#fff}img{display:block;margin:auto;max-width:100%;height:auto}</style><img alt="${image.title.replaceAll('"', "&quot;") || "Picture"}" src="${image.uri}" onerror="window.parent.postMessage('broken','*')">`}
        height={Math.min(image.height, 600)}
        autoHeight={{ min: 16, max: 4000 }}
        onMessage={(message) => message === "broken" && setBroken(true)}
      />
    </View>
  );
}
