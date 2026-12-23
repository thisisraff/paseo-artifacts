// Sucrase ships no types beside its parser. The package version is pinned.
declare module "sucrase/dist/parser/index.js" {
  export function parse(
    code: string,
    jsx: boolean,
    typescript: boolean,
    flow: boolean,
  ): { tokens: { start: number; end: number }[] };
}
