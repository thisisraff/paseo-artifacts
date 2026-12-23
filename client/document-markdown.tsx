import { useRpc } from "@getpaseo/plugin/client";
import type { PluginTheme } from "@getpaseo/plugin";
import { HtmlFrame, Markdown } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Text, View } from "react-native";
import {
  documentParts, drawDiagrams, drawingCost, drawingLimit, svgImage,
} from "../shared/pictures";

// A few at a time, from the top, so a document full of diagrams never floods its computer.
let free = 4;
const waiting: (() => void)[] = [];
async function inTurn<T>(job: () => Promise<T>) {
  if (free) free--;
  else await new Promise<void>((resolve) => waiting.push(resolve));
  try {
    return await job();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else free++;
  }
}

// Paseo's Markdown, with Mermaid and SVG blocks as the same pictures Export puts in Word.
export function DocumentMarkdown({ children, theme }: { children: string; theme: PluginTheme }) {
  const parts = useMemo(() => documentParts(children), [children]);
  if (parts.length === 1 && !parts[0].picture) return <Markdown>{children}</Markdown>;
  return (
    <View style={{ gap: 12 }}>
      {parts.map((part, i) => {
        if (!part.picture) return <Markdown key={i}>{part.text}</Markdown>;
        const { kind, source } = part.picture;
        const Block = kind === "svg" ? Picture : Diagram;
        return <Block key={i + source} source={source} text={part.text} theme={theme} />;
      })}
    </View>
  );
}

type Props = { source: string; text: string; theme: PluginTheme };

function Diagram(props: Props) {
  const draw = useRpc(drawDiagrams);
  const { source, theme } = props;
  const { data, isError } = useQuery({
    queryKey: ["paseo-artifacts", "", "diagram", source],
    queryFn: () => inTurn(() => draw({ sources: [source] })),
    retry: false,
    staleTime: Infinity,
  });
  const result = data?.[0];
  if (result && "svg" in result) return <Picture {...props} source={result.svg} />;
  // Paseo's own renderer may still draw it.
  if (result) return <Undrawn {...props} reason={"Artifacts can’t draw this diagram. " + result.error} />;
  if (isError) return <Markdown>{props.text}</Markdown>;
  return (
    <Text style={{ color: theme.colors.foregroundMuted, fontSize: theme.fontSize?.sm ?? 13 }}>
      Drawing diagram…
    </Text>
  );
}

function Undrawn({ text, theme, reason }: Props & { reason: string }) {
  return (
    <View style={{ gap: 6 }}>
      <Markdown>{text}</Markdown>
      <Text selectable style={{ color: theme.colors.statusDanger, fontSize: theme.fontSize?.sm ?? 13 }}>
        {reason}
      </Text>
    </View>
  );
}

function Picture(props: Props) {
  const { source } = props;
  const image = useMemo(() => svgImage(source), [source]);
  const heavy = useMemo(() => drawingCost(source) > drawingLimit, [source]);
  const [broken, setBroken] = useState(false);
  if (heavy)
    return <Undrawn {...props} reason="Picture not drawn. It repeats too many shapes. Simplify it." />;
  if (!image || broken)
    return <Undrawn {...props} reason="Picture not drawn. Check that the SVG is complete and valid." />;
  // White in both themes, because most pictures are drawn for a light page.
  return (
    <View
      style={{
        width: "100%", maxWidth: image.width + 24, alignSelf: "center",
        borderRadius: 8, overflow: "hidden", backgroundColor: "#fff",
      }}
    >
      <HtmlFrame
        html={`<style>html{color-scheme:light}body{margin:0;padding:12px;background:#fff}img{display:block;margin:auto;max-width:100%;height:auto}</style><img alt="${image.title.replaceAll('"', "&quot;") || "Picture"}" src="${image.uri}" onerror="window.parent.postMessage('broken','*')">`}
        height={Math.min(image.height + 24, 600)}
        autoHeight={{ min: 16, max: 4000 }}
        onMessage={(message) => message === "broken" && setBroken(true)}
      />
    </View>
  );
}
