// Sucrase ships no types beside its parser. The package version is pinned.
declare module "sucrase/dist/parser/index.js" {
  import type { Token } from "sucrase/dist/parser/tokenizer/index.js";
  export function parse(
    code: string,
    jsx: boolean,
    typescript: boolean,
    flow: boolean,
  ): { tokens: Token[]; scopes: { startTokenIndex: number; endTokenIndex: number; isFunctionScope: boolean }[] };
}
declare module "sucrase/dist/parser/tokenizer/index.js" {
  export type Token = { type: number; start: number; end: number; identifierRole: number | null; isType: boolean };
  export const IdentifierRole: { Access: number; ObjectShorthand: number };
  export function isDeclaration(token: Token): boolean;
  export function isBlockScopedDeclaration(token: Token): boolean;
}
declare module "sucrase/dist/parser/tokenizer/types.js" {
  export const TokenType: Record<
    | "braceL" | "braceR" | "bracketL" | "bracketR" | "dollarBraceL" | "jsxName" | "jsxTagEnd" | "jsxTagStart"
    | "parenL" | "parenR" | "slash" | "template" | "nonNullAssertion" | "jsxText" | "jsxEmptyText" | "_abstract" | "_declare" | "_override"
    | "_private" | "_protected" | "_public" | "_readonly",
    number
  >;
}
