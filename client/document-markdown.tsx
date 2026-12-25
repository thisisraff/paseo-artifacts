import { useRpc } from "@getpaseo/plugin/client";
import type { PluginTheme } from "@getpaseo/plugin";
import { HtmlFrame, Markdown } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import { documentId, documentParts, drawPicture, pictureLimit, type Picture } from "../shared/pictures";

// Paseo's Markdown, with Mermaid and SVG blocks as the same pictures Export puts in Word.
export function DocumentMarkdown({ children, theme }: { children: string; theme: PluginTheme }) {
  const parts = useMemo(() => documentParts(children), [children]);
  const document = useMemo(() => documentId(children), [children]);
  if (parts.length === 1 && !parts[0].picture) return <Markdown>{children}</Markdown>;
  return (
    <View style={{ gap: 12 }}>
      {parts.map(({ text, picture, over }, i) => {
        if (!picture) return <Markdown key={i}>{text}</Markdown>;
        const props = { text, theme };
        if (over)
          return <Undrawn key={i} {...props} reason={`${picture.kind === "svg" ? "Picture not drawn." : "Word will show this as code."} Artifacts draws the first ${pictureLimit} in a document.`} />;
        return <Drawing key={i + picture.source} {...props} picture={picture} document={document} />;
      })}
    </View>
  );
}

type Props = { text: string; theme: PluginTheme };

function Drawing({ picture, document, ...props }: Props & { picture: Picture; document: string }) {
  const { theme } = props;
  const [frame, setFrame] = useState(0);
  const draw = useRpc(drawPicture);
  const { data, isError, isFetching, refetch } = useQuery({
    queryKey: ["paseo-artifacts", "", "picture", document, picture.kind, picture.source],
    queryFn: () => draw({ document, ...picture }),
    // An edit elsewhere in the document asks again. Keep showing the picture meanwhile.
    placeholderData: (last) => last,
    retry: false,
    staleTime: ({ state }) => (state.data && "again" in state.data ? 0 : Infinity),
    refetchOnMount: true,
    refetchOnWindowFocus: false,
  });
  // The computer can't be asked. Paseo's own renderer may still draw a diagram.
  if (isError && !isFetching)
    return <Undrawn {...props} reason="Couldn’t reach the drawing service." retry={() => void refetch()} />;
  if (!data || ("again" in data && isFetching))
    return (
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: theme.fontSize?.sm ?? 13 }}>
        {picture.kind === "svg" ? "Drawing picture…" : "Drawing diagram…"}
      </Text>
    );
  if ("reason" in data) return <Undrawn {...props} reason={data.reason} retry={data.again ? () => void refetch() : undefined} />;
  const { png, width, height, minWidth, title } = data;
  const uri = "data:image/png;base64," + png;
  // White in both themes, because most pictures are drawn for a light page.
  return (
    <View
      style={{
        width: "100%", maxWidth: width + 24, alignSelf: "center", padding: 12,
        borderRadius: 8, overflow: "hidden", backgroundColor: "#fff",
      }}
    >
      {Platform.OS === "web" ? (
        <div className="artifacts-diagram" style={{ overflowX: "auto", scrollbarWidth: "auto", scrollbarColor: "auto" }}>
          {/* macOS hides a scrollbar until something scrolls, unless it has a look of its own. */}
          <style>{`.artifacts-diagram::-webkit-scrollbar{height:10px}
.artifacts-diagram::-webkit-scrollbar-thumb{background:#767676;border:2px solid #fff;border-radius:5px}`}</style>
          <img src={uri} alt={title} style={{ display: "block", width: "100%", minWidth, height: "auto" }} />
        </div>
      ) : (
        <View
          accessible
          accessibilityRole="image"
          accessibilityLabel={title}
          onLayout={({ nativeEvent }) => setFrame(nativeEvent.layout.width)}
        >
          <HtmlFrame
            html={`<style>body{margin:0;background:#fff}img{display:block;width:100%;min-width:${minWidth}px}</style><img src="${uri}">`}
            height={Math.min(height, 600)}
            autoHeight={{ min: 1, max: 4000 }}
            // By default it scrolls only a picture taller than max.
            scrollEnabled={minWidth > frame || undefined}
          />
        </View>
      )}
    </View>
  );
}

function Undrawn({ text, theme, reason, retry }: Props & { reason: string; retry?: () => void }) {
  return (
    <View style={{ gap: 6 }}>
      <Markdown>{text}</Markdown>
      <Text selectable style={{ color: theme.colors.statusDanger, fontSize: theme.fontSize?.sm ?? 13 }}>
        {reason}
      </Text>
      {retry && (
        <Pressable accessibilityRole="button" onPress={retry} style={{ alignSelf: "flex-start", paddingVertical: 4 }}>
          <Text style={{ color: theme.colors.accent, fontSize: theme.fontSize?.sm ?? 13 }}>Try again</Text>
        </Pressable>
      )}
    </View>
  );
}
