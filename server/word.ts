import {
  AlignmentType,
  BorderStyle,
  Document,
  ExternalHyperlink,
  HeadingLevel,
  ImageRun,
  LevelFormat,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
  type INumberingOptions,
  type ParagraphChild,
} from "docx";
import { decodeHTMLStrict } from "entities";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { marked, type MarkedToken, type Token, type Tokens } from "marked";
import { pictureKind, svgImage } from "../shared/pictures";
import { DocumentError } from "./files";

// docx assigns random hyperlink IDs and stamps the package at creation. Only
// rewrite the generated attributes, never text runs, URLs or binary parts.
function reproducible(buffer: Uint8Array) {
  const parts = unzipSync(buffer);
  const core = "docProps/core.xml",
    rels = "word/_rels/document.xml.rels",
    body = "word/document.xml";
  parts[core] = strToU8(
    strFromU8(parts[core]).replace(
      /(<dcterms:(?:created|modified) [^>]+>)[^<]+/g,
      (_, tag: string) => tag + "2000-01-01T00:00:00Z",
    ),
  );
  const ids = new Map<string, string>();
  parts[rels] = strToU8(
    strFromU8(parts[rels]).replace(
      /<Relationship Id="([^"]+)" Type="[^"]+\/hyperlink"/g,
      (tag: string, id: string) => {
        const stable = "rIdLink" + (ids.size + 1);
        ids.set(id, stable);
        return tag.replace('"' + id + '"', '"' + stable + '"');
      },
    ),
  );
  parts[body] = strToU8(
    strFromU8(parts[body]).replace(/r:id="([^"]+)"/g, (attr: string, id: string) =>
      ids.has(id) ? 'r:id="' + ids.get(id) + '"' : attr,
    ),
  );
  // ZIP stores local calendar fields rather than a UTC instant.
  return zipSync(parts, { mtime: new Date(2000, 0, 1) });
}

export type Picture = {
  data: Uint8Array;
  type: "png" | "jpg" | "gif" | "bmp";
  width: number;
  height: number;
};
type Format = { bold?: boolean; italics?: boolean; strike?: boolean; style?: string };
const headings = [
  HeadingLevel.HEADING_1,
  HeadingLevel.HEADING_2,
  HeadingLevel.HEADING_3,
  HeadingLevel.HEADING_4,
  HeadingLevel.HEADING_5,
  HeadingLevel.HEADING_6,
];
const codeStyle = { font: "Consolas", size: 20, shading: { fill: "F2F4F7" } };
const rule = { style: BorderStyle.SINGLE, size: 10, color: "9EAEBD", space: 6 };

function imageRun({ data, type, width, height }: Picture, text: string) {
  const scale = Math.min(1, 570 / width, 730 / height);
  return new ImageRun({
    type,
    data,
    transformation: {
      width: Math.max(1, Math.round(width * scale)),
      height: Math.max(1, Math.round(height * scale)),
    },
    altText: { title: text, description: text, name: text || "Picture" },
  });
}

export async function wordFile(
  markdown: string,
  picture: (href: string) => Promise<Picture>,
  drawn: Map<string, Picture>,
) {
  const warnings = new Set<string>();
  const children: (Paragraph | Table)[] = [];
  const lists: INumberingOptions["config"][number][] = [];
  if (/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/u.test(decodeHTMLStrict(markdown)))
    warnings.add("Word cannot include some control characters. These were omitted.");
  const tokens = marked.lexer(markdown.replace(/^\uFEFF/, ""), { gfm: true });
  if (/^---\r?\n[\s\S]+?\r?\n---(?:\r?\n|$)/.test(markdown))
    warnings.add("Front matter is treated as Markdown.");
  let count = 0;
  marked.walkTokens(tokens, (token) => {
    // Marked treats one-word footnotes as link definitions and longer ones as text.
    if (
      (token.type === "def" && token.tag.startsWith("^")) ||
      (token.type === "text" && !token.tokens && /\[\^[^[\]\r\n]+\]/.test(token.raw))
    )
      warnings.add("Footnotes aren't exported yet.");
    if (token.type === "text" && /\$\$|\$(?!\s)[^$\n]*[^\s$]\$(?!\d)|\\\(|\\\[/.test(token.raw))
      warnings.add("Math notation is unsupported and is shown as text.");
    if (++count > 50000)
      throw new DocumentError("Too many blocks to export. Split this document and retry.");
  });
  const htmlWarning = "HTML is unsupported and is shown as text.";
  async function inline(input: Token[], format: Format = {}) {
    const result: ParagraphChild[] = [];
    // No lexer extensions are registered, so only Marked's built-in tokens occur.
    for (const token of input as MarkedToken[]) {
      switch (token.type) {
        case "strong":
        case "em":
        case "del": {
          const property =
            token.type === "strong" ? "bold" : token.type === "em" ? "italics" : "strike";
          result.push(...(await inline(token.tokens, { ...format, [property]: true })));
          break;
        }
        case "link": {
          const link = decodeHTMLStrict(token.href);
          if (/^(https?:\/\/|mailto:)/i.test(link) && !/[\p{Cc}]/u.test(link)) {
            result.push(
              new ExternalHyperlink({
                link,
                children: await inline(token.tokens, { ...format, style: "Hyperlink" }),
              }),
            );
          } else {
            warnings.add("Only web and email links are clickable. Other links are shown as text.");
            result.push(new TextRun({ ...format, text: token.raw }));
          }
          break;
        }
        case "image": {
          try {
            result.push(imageRun(await picture(decodeHTMLStrict(token.href)), token.text));
          } catch {
            warnings.add(
              "An image could not be embedded. Use local PNG, JPEG, GIF or BMP files under the document folder (8 MB each, 20 MB total).",
            );
            result.push(
              new TextRun({
                ...format,
                italics: true,
                text: "[Image: " + (token.text || "unavailable") + "]",
              }),
            );
          }
          break;
        }
        case "codespan":
          result.push(new TextRun({ ...format, ...codeStyle, text: token.text }));
          break;
        case "br":
          result.push(new TextRun({ break: 1 }));
          break;
        case "checkbox":
          result.push(new TextRun(token.checked ? "☒ " : "☐ "));
          break;
        case "text":
          if (token.tokens) result.push(...(await inline(token.tokens, format)));
          else
            result.push(
              new TextRun({ ...format, text: decodeHTMLStrict(token.text).replace(/\n/g, " ") }),
            );
          break;
        case "escape":
          result.push(new TextRun({ ...format, text: token.text }));
          break;
        default:
          warnings.add(
            token.type === "html" ? htmlWarning : "Unsupported inline formatting is shown as text.",
          );
          result.push(new TextRun({ ...format, text: token.raw }));
      }
    }
    return result;
  }
  async function table(token: Tokens.Table) {
    const rows: TableRow[] = [];
    for (const [i, row] of [token.header, ...token.rows].entries()) {
      const cells: TableCell[] = [];
      for (const cell of row) {
        cells.push(
          new TableCell({
            ...(i === 0 ? { shading: { fill: "E7EEF5" } } : {}),
            children: [
              new Paragraph({
                alignment: cell.align ?? "left",
                children: await inline(cell.tokens, i === 0 ? { bold: true } : {}),
              }),
            ],
          }),
        );
      }
      rows.push(new TableRow({ ...(i === 0 ? { tableHeader: true } : {}), children: cells }));
    }
    // Word joins adjacent tables into one. This empty line is as high as the usual space after a table.
    if (children.at(-1) instanceof Table)
      children.push(new Paragraph({ spacing: { before: 0, after: 0, line: 140, lineRule: "exact" } }));
    children.push(
      new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        margins: { top: 65, bottom: 65, left: 100, right: 100 },
        rows,
      }),
    );
  }
  async function blocks(input: Token[], depth = 0, quote = 0, reference?: string) {
    // Number only the first paragraph of each item. Continuations keep its indent.
    let first = reference;
    let checkbox = "";
    const afterTable = () => (children.at(-1) instanceof Table ? { before: 140 } : {});
    const para = (runs: ParagraphChild[], heading?: (typeof headings)[number]) => {
      const left = depth * 420 + quote * 360;
      children.push(
        new Paragraph({
          heading,
          children: checkbox ? [new TextRun(checkbox), ...runs] : runs,
          ...(first ? { numbering: { reference: first, level: depth - 1 } } : {}),
          ...(left ? { indent: { left, hanging: first ? 300 : 0 } } : {}),
          ...(quote ? { border: { left: rule } } : {}),
          spacing: { ...afterTable(), after: depth ? 70 : 140 },
        }),
      );
      first = undefined;
      checkbox = "";
    };
    for (const token of input as MarkedToken[]) {
      switch (token.type) {
        case "space":
          break;
        case "def":
          if (token.tag.startsWith("^")) para([new TextRun(token.raw)]);
          break;
        case "heading":
          para(await inline(token.tokens), headings[token.depth - 1]);
          break;
        case "paragraph":
        case "text":
          para(await inline(token.tokens ?? [token]));
          break;
        case "blockquote":
          await blocks(token.tokens, depth, quote + 1, first);
          first = undefined;
          break;
        case "code": {
          const kind = pictureKind(token);
          const image = kind && drawn.get(token.text);
          if (image) {
            const title = kind === "svg" ? decodeHTMLStrict(svgImage(token.text)?.title ?? "") || "Picture" : "Diagram";
            para([imageRun(image, title)]);
            break;
          }
          if (kind)
            warnings.add(
              "Some diagrams or SVG pictures couldn’t be drawn. Their source is shown as code.",
            );
          para(
            token.text
              .split("\n")
              .map((text, i) => new TextRun({ ...codeStyle, text, break: i ? 1 : 0 })),
          );
          break;
        }
        case "table":
          await table(token);
          break;
        case "list": {
          if (depth >= 9) {
            warnings.add("Word supports nine list levels. Deeper items are shown as text.");
            para([new TextRun(token.raw)]);
            break;
          }
          const ref = "list-" + lists.length;
          lists.push({
            reference: ref,
            levels: [
              {
                level: depth,
                format: token.ordered ? LevelFormat.DECIMAL : LevelFormat.BULLET,
                text: token.ordered ? "%" + (depth + 1) + "." : "•",
                start: token.start === "" ? 1 : token.start,
                alignment: AlignmentType.LEFT,
              },
            ],
          });
          for (const item of token.items) await blocks(item.tokens, depth + 1, quote, ref);
          break;
        }
        case "checkbox":
          checkbox = token.checked ? "☒ " : "☐ ";
          break;
        case "hr":
          children.push(new Paragraph({ border: { bottom: rule }, spacing: afterTable() }));
          break;
        default:
          warnings.add(
            token.type === "html" ? htmlWarning : "Unsupported blocks are shown as text.",
          );
          para([new TextRun(token.raw)]);
      }
    }
  }
  await blocks(tokens);
  const doc = new Document({
    creator: "Paseo Artifacts",
    lastModifiedBy: "Paseo Artifacts",
    styles: {
      default: {
        document: {
          run: { font: "Calibri", size: 22, color: "1F2937" },
          paragraph: { spacing: { line: 276 } },
        },
      },
      paragraphStyles: [
        {
          id: "Quote",
          name: "Quote",
          basedOn: "Normal",
          next: "Normal",
          run: { italics: true, color: "41566B" },
        },
      ],
    },
    numbering: { config: lists },
    sections: [{ children: children.length ? children : [new Paragraph("")] }],
  });
  return { data: reproducible(await Packer.toBuffer(doc)), warnings: [...warnings] };
}
