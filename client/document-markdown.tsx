import { useRpc } from "@getpaseo/plugin/client";
import type { PluginTheme } from "@getpaseo/plugin";
import { HtmlFrame, Markdown } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { Platform, Text, View } from "react-native";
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
          return <Undrawn key={i} {...props} reason={`Picture not drawn. A document shows ${pictureLimit} at most.`} />;
        return <Drawing key={i + picture.source} {...props} picture={picture} document={document} />;
      })}
    </View>
  );
}

type Props = { text: string; theme: PluginTheme };

function Drawing({ picture, document, ...props }: Props & { picture: Picture; document: string }) {
  const { theme } = props;
  const draw = useRpc(drawPicture);
  const { data, isError } = useQuery({
    queryKey: ["paseo-artifacts", "", "picture", document, picture.kind, picture.source],
    queryFn: () => draw({ document, ...picture }),
    // An edit elsewhere in the document asks again. Keep showing the picture meanwhile.
    placeholderData: (last) => last,
    retry: false,
    staleTime: Infinity,
  });
  // The computer can't be asked. Paseo's own renderer may still draw a diagram.
  if (isError) return <Markdown>{props.text}</Markdown>;
  if (!data)
    return (
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: theme.fontSize?.sm ?? 13 }}>
        {picture.kind === "svg" ? "Drawing picture…" : "Drawing diagram…"}
      </Text>
    );
  if ("reason" in data) return <Undrawn {...props} reason={data.reason} />;
  const { png, width, height, title } = data;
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
        <img src={uri} alt={title} style={{ display: "block", width: "100%", height: "auto" }} />
      ) : (
        <View accessible accessibilityRole="image" accessibilityLabel={title}>
          <HtmlFrame
            html={`<style>body{margin:0;background:#fff}img{display:block;width:100%}</style><img src="${uri}">`}
            height={Math.min(height, 600)}
            autoHeight={{ min: 1, max: 4000 }}
          />
        </View>
      )}
    </View>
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
