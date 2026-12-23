import { decodeHTMLStrict } from "entities";
import { pictureKind } from "../shared/pictures";
import { marked, type MarkedToken, type Token } from "marked";

// Read labels, not link destinations. Join inline tokens without introducing
// spaces inside words, and keep separate lines for blocks on the card.
function visible(tokens: Token[], separator = ""): string {
  return (tokens as MarkedToken[])
    .map((token): string => {
      switch (token.type) {
        case "list":
          return visible(token.items, "\n");
        case "blockquote":
        case "list_item":
          return visible(token.tokens, "\n");
        case "table":
          return [token.header, ...token.rows]
            .map((row) => row.map((cell) => visible(cell.tokens)).join(" "))
            .join("\n");
        case "br":
          return "\n";
        case "code":
          return pictureKind(token) === "svg" ? "" : token.text;
        case "codespan":
        case "escape":
          return token.text;
        case "text":
          return token.tokens ? visible(token.tokens) : decodeHTMLStrict(token.text);
        default:
          return "tokens" in token ? visible(token.tokens) : "";
      }
    })
    .join(separator);
}

export function documentText(markdown: string) {
  const tokens = marked.lexer(markdown.replace(/^\uFEFF/, ""), { gfm: true });
  // The leading ATX title already appears above the excerpt and in title search.
  if (tokens[0]?.type === "heading" && /^ {0,3}#[ \t]/.test(tokens[0].raw)) tokens.shift();
  return visible(tokens, "\n")
    .replace(/\n{2,}/g, "\n")
    .trim();
}
