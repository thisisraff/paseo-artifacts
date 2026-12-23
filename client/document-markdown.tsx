import { useRpc } from "@getpaseo/plugin/client";
import type { PluginTheme } from "@getpaseo/plugin";
import { HtmlFrame, Markdown } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState, type ComponentType } from "react";
import { Platform, Text, View } from "react-native";
import { documentParts, drawDiagrams, svgImage } from "../shared/pictures";

type Drawn = { png: string } | { reason: string };
type Web = {
  startDrawing: (markdown: string) => object;
  useDrawn: (drawing: object, image: ReturnType<typeof svgImage>) => Drawn | undefined;
  Png: ComponentType<{ png: string; title: string }>;
};
// On the phone each picture's frame is a web view, already apart from the app.
const web: Web | null = Platform.OS === "web" ? require("./pictures.web") : null;
const useDrawn: Web["useDrawn"] = web?.useDrawn ?? (() => undefined);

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
  const [parts, drawing] = useMemo(() => {
    const found = documentParts(children);
    return [found, (found.some((p) => p.picture) && web?.startDrawing(children)) || {}] as const;
  }, [children]);
  if (parts.length === 1 && !parts[0].picture) return <Markdown>{children}</Markdown>;
  return (
    <View style={{ gap: 12 }}>
      {parts.map((part, i) => {
        if (!part.picture) return <Markdown key={i}>{part.text}</Markdown>;
        const { kind, source } = part.picture;
        const Block = kind === "svg" ? Picture : Diagram;
        return <Block key={i + source} source={source} text={part.text} theme={theme} drawing={drawing} />;
      })}
    </View>
  );
}

type Props = { source: string; text: string; theme: PluginTheme; drawing: object };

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
  return <Waiting theme={theme}>Drawing diagram…</Waiting>;
}

function Waiting({ theme, children }: { theme: PluginTheme; children: string }) {
  return (
    <Text style={{ color: theme.colors.foregroundMuted, fontSize: theme.fontSize?.sm ?? 13 }}>
      {children}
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
  const { source, theme, drawing } = props;
  const image = useMemo(() => svgImage(source), [source]);
  const drawn = useDrawn(drawing, image);
  const [broken, setBroken] = useState(false);
  if (!image || broken)
    return <Undrawn {...props} reason="Picture not drawn. Check that the SVG is complete and valid." />;
  if (drawn && "reason" in drawn) return <Undrawn {...props} reason={drawn.reason} />;
  if (web && !drawn) return <Waiting theme={theme}>Drawing picture…</Waiting>;
  // White in both themes, because most pictures are drawn for a light page.
  return (
    <View
      style={{
        width: "100%", maxWidth: image.width + 24, alignSelf: "center",
        borderRadius: 8, overflow: "hidden", backgroundColor: "#fff",
      }}
    >
      {web && drawn ? (
        <View style={{ padding: 12 }}>
          <web.Png png={drawn.png} title={image.title} />
        </View>
      ) : (
        <HtmlFrame
          html={`<style>html{color-scheme:light}body{margin:0;padding:12px;background:#fff}img{display:block;margin:auto;max-width:100%;height:auto}</style><img alt="${image.title.replaceAll('"', "&quot;") || "Picture"}" src="${image.uri}" onerror="window.parent.postMessage('broken','*')">`}
          height={Math.min(image.height + 24, 600)}
          autoHeight={{ min: 16, max: 4000 }}
          onMessage={(message) => message === "broken" && setBroken(true)}
        />
      )}
    </View>
  );
}
