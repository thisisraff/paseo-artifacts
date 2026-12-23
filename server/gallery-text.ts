import { decodeHTMLStrict } from "entities";
import { pictureKind } from "../shared/pictures";
import { marked, type MarkedToken, type Token } from "marked";

// Read labels, not link destinations. Join inline tokens without introducing
// spaces inside words, and keep separate lines for blocks on the card.
function visible(tokens: Token[], code: boolean, separator = ""): string {
  return (tokens as MarkedToken[])
    .map((token): string => {
      switch (token.type) {
        case "list":
          return visible(token.items, code, "\n");
        case "blockquote":
        case "list_item":
          return visible(token.tokens, code, "\n");
        case "table":
          return [token.header, ...token.rows]
            .map((row) => row.map((cell) => visible(cell.tokens, code)).join(" "))
            .join("\n");
        case "br":
          return "\n";
        case "code":
          return !code || pictureKind(token) === "svg" ? "" : token.text;
        case "codespan":
        case "escape":
          return token.text;
        case "text":
          return token.tokens ? visible(token.tokens, code) : decodeHTMLStrict(token.text);
        default:
          return "tokens" in token ? visible(token.tokens, code) : "";
      }
    })
    .join(separator);
}

export function documentText(markdown: string, code = true) {
  const tokens = marked.lexer(markdown.replace(/^\uFEFF/, ""), { gfm: true });
  // The leading ATX title already appears above the excerpt and in title search.
  if (tokens[0]?.type === "heading" && /^ {0,3}#[ \t]/.test(tokens[0].raw)) tokens.shift();
  return visible(tokens, code, "\n")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

// The opening of a card is prose. Search still finds the words in code and diagrams.
export function documentExcerpt(markdown: string) {
  return documentText(markdown, false).slice(0, 300).trim();
}
