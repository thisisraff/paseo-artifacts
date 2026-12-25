// Finds pinned blocks in an App's source. Runs in the same worker as app-check.ts, on Sucrase's
// tokens, which carry each name's scope but no syntax tree.
import { createHash } from "node:crypto";
import { parse } from "sucrase/dist/parser/index.js";
import { IdentifierRole, isBlockScopedDeclaration, isDeclaration } from "sucrase/dist/parser/tokenizer/index.js";
import { TokenType } from "sucrase/dist/parser/tokenizer/types.js";

type File = ReturnType<typeof parse>;
type Scope = { parent?: Scope; end: number; whole: boolean; hoists?: boolean; names: Map<string, number> };

// Every use of a name, with the token that declares it unless nothing in the file does.
export function readNames({ tokens, scopes }: Pick<File, "tokens" | "scopes">, text: (i: number) => string) {
  const starts = scopes.toSorted((a, b) => a.startTokenIndex - b.startTokenIndex || b.endTokenIndex - a.endTokenIndex);
  const root: Scope = { end: Infinity, whole: true, names: new Map() };
  const uses: { i: number; scope: Scope }[] = [];
  let scope = root;
  let next = 0;
  for (const [i, token] of tokens.entries()) {
    const { identifierRole: role } = token;
    while (scope.end <= i) scope = scope.parent!;
    for (; starts[next]?.startTokenIndex === i; next++)
      scope = {
        parent: scope,
        end: starts[next].endTokenIndex,
        whole: starts[next].isFunctionScope,
        // Sucrase gives the names in for (var ...) to the loop.
        hoists: text(i) === "for" && text(i + 2) === "var",
        names: new Map(),
      };
    // A label looks like a name.
    const label = text(i + 1) === ":" && /^[{};)]?$/.test(text(i - 1));
    if ((role === IdentifierRole.Access || role === IdentifierRole.ObjectShorthand) && !label && text(i - 1) !== "typeof")
      uses.push({ i, scope });
    if (!isDeclaration(token)) continue;
    let owner = scope;
    // `var` belongs to the whole function.
    if (scope.hoists || !isBlockScopedDeclaration(token)) while (!owner.whole) owner = owner.parent!;
    owner.names.set(text(i), i);
  }
  return uses.map(({ i, scope }) => {
    let at: Scope | undefined = scope;
    while (at && !at.names.has(text(i))) at = at.parent;
    return { i, from: at?.names.get(text(i)) };
  });
}

// Types draw nothing, and their commas and braces look like code. Every other token keeps its position.
const typeOnly = new Set([
  TokenType.nonNullAssertion, TokenType._abstract, TokenType._declare, TokenType._override,
  TokenType._private, TokenType._protected, TokenType._public, TokenType._readonly,
]);
function withoutTypes({ tokens, scopes }: File) {
  const kept: typeof tokens = [];
  // How many tokens are kept before each one.
  const at = tokens.map((token) => (token.isType || typeOnly.has(token.type) ? kept.length : kept.push(token) - 1));
  at.push(kept.length);
  return {
    tokens: kept,
    scopes: scopes
      .map((scope) => ({ ...scope, startTokenIndex: at[scope.startTokenIndex], endTokenIndex: at[scope.endTokenIndex] }))
      .filter((scope) => scope.startTokenIndex < scope.endTokenIndex),
  };
}

type Range = { start: number; end: number; write?: true };
type Element = Range & {
  name: string;
  id?: string;
  // What its computed ID starts with, such as "kpi-" for {"kpi-" + name}.
  prefix?: string;
  strings: string[];
};
type Lines = { line: number; endLine: number };
export type Block = {
  // Changes with the block's code and everything in the file that it draws from.
  hash: string;
  lines: Lines[];
  uses: ({ name: string } & Lines)[];
};

const assigns = /^(\+\+|--|(\*\*|<<|>>>?|&&|\|\||\?\?|[-+*/%&|^])?=)$/;
const mutates = /^(push|pop|shift|unshift|splice|sort|reverse|fill|copyWithin|set|add|delete|clear)$/;
const unquote = (text: string) => /^(["'])(.*)\1$/s.exec(text)?.[2];

// null means that no block in the source can have the ID.
export function findBlocks(source: string, ids: string[]): Record<string, Block | null> {
  const file = withoutTypes(parse(source, true, true, false));
  const { tokens } = file;
  const text = (i: number) => (tokens[i] ? source.slice(tokens[i].start, tokens[i].end) : "");
  const type = (i: number) => tokens[i]?.type;

  // Matching brackets, and the elements with their IDs.
  const pair = new Map<number, number>();
  const brackets: number[] = [];
  const elements: Element[] = [];
  const open: (Element & { tag: boolean; depth: number })[] = [];
  // Elements with {...props}, and the brackets around each "data-art-id" that is a string, such as an object's key.
  const spreads: Element[] = [];
  const mentions: { i: number; around: number[] }[] = [];
  let closing = false;
  for (let i = 0; i < tokens.length; i++) {
    const top = open.at(-1);
    switch (type(i)) {
      case TokenType.braceL: case TokenType.parenL: case TokenType.bracketL: case TokenType.dollarBraceL:
        if (top?.tag && brackets.length === top.depth && text(i + 1) === "...") spreads.push(top);
        brackets.push(i);
        break;
      case TokenType.braceR: case TokenType.parenR: case TokenType.bracketR: {
        const start = brackets.pop();
        if (start === undefined) break;
        pair.set(start, i).set(i, start);
        break;
      }
      case TokenType.jsxTagStart:
        closing = type(i + 1) === TokenType.slash;
        if (closing) break;
        open.push({ start: i, end: i, name: type(i + 1) === TokenType.jsxName ? text(i + 1) : "", strings: [], tag: true, depth: brackets.length });
        elements.push(open.at(-1)!);
        break;
      case TokenType.jsxTagEnd:
        if (!top) break;
        if (closing || type(i - 1) === TokenType.slash) {
          top.end = i;
          open.pop();
        } else top.tag = false;
        closing = false;
        break;
      case TokenType.jsxName: {
        if (!top?.tag || text(i + 1) !== "=") break;
        const at = text(i + 2) === "{" ? i + 3 : i + 2;
        const quoted = text(at) === "`" ? (type(at + 1) === TokenType.template ? text(at + 1) : "") : unquote(text(at));
        const whole = at === i + 2 || text(text(at) === "`" ? at + 3 : at + 1) === "}";
        if (quoted !== undefined && whole) top.strings.push(quoted);
        if (text(i) !== "data-art-id") break;
        if (whole && quoted !== undefined) top.id = quoted;
        else top.prefix = quoted ?? "";
        break;
      }
      default:
        if (unquote(text(i)) === "data-art-id") mentions.push({ i, around: brackets.slice(-3) });
    }
  }
  const elementAt = new Map(elements.map((e) => [e.start, e]));

  // From const, let or var to the end of the statement, with or without a semicolon.
  function statement(start: number): Range {
    let i = start + 1;
    for (; i < tokens.length - 1; i++) {
      if (text(i) === ";") break;
      i = elementAt.get(i)?.end ?? Math.max(i, pair.get(i) ?? i);
      if (type(i + 1) === TokenType.braceR || type(i + 1) === TokenType.parenR) break;
      const newline = source.slice(tokens[i].end, tokens[i + 1].start).includes("\n");
      const more = type(i) !== TokenType.jsxTagEnd && /^([-+*/%&|^!~?:,.<>=]+|const|let|var)$/.test(text(i));
      if (newline && !more && !/^([-+*/%&|^<>=.,?:([`;]|(in|instanceof)$)/.test(text(i + 1))) break;
    }
    return { start, end: i };
  }
  // Only the name's own part of const a = 1, b = 2.
  function declarator(start: number, name: number): Range {
    const range = statement(start);
    for (let i = start + 1; i < range.end; i++) {
      i = elementAt.get(i)?.end ?? Math.max(i, pair.get(i) ?? i);
      if (text(i) !== ",") continue;
      if (i > name) return { start: range.start, end: i - 1 };
      range.start = i + 1;
    }
    return range;
  }
  // From a function's name or its opening parenthesis to the end of its body.
  function definition(start: number): Range {
    let i = start;
    while (i < tokens.length && text(i) !== "(") i++;
    i = pair.get(i) ?? i;
    while (i < tokens.length && text(i) !== "{") i++;
    return { start, end: pair.get(i) ?? i };
  }
  // The const, let or var before a declared name, or the parenthesis of the parameters it is in.
  function origin(i: number) {
    for (i--; i >= 0; i--) {
      if (/^(const|let|var|import|\()$/.test(text(i))) return i;
      if (/^[)\]}]$/.test(text(i))) i = Math.min(i, pair.get(i) ?? i);
    }
    return -1;
  }
  // The start of a call's target, such as rows in rows.filter(...).map(
  function callee(paren: number) {
    let i = paren - 1;
    for (;;) {
      if (/^[)\]]$/.test(text(i)) && pair.has(i)) i = pair.get(i)!;
      const before = text(i - 1);
      if (before === "." || before === "?.") i -= 2;
      else if ((text(i) === "(" || text(i) === "[") && /^[\w$)\]]+$/.test(before)) i--;
      else return i;
    }
  }
  // What a declared name stands for. A parameter gets its value where its function is used.
  function sources(name: number): Range[] {
    if (/^(function|\*|class)$/.test(text(name - 1))) {
      if (text(name - 1) !== "class") return [definition(name)];
      let i = name;
      while (i < tokens.length && text(i) !== "{") i = Math.max(i, pair.get(i) ?? i) + 1;
      return [{ start: name, end: pair.get(i) ?? i }];
    }
    let start = text(name + 1) === "=>" ? name : origin(name);
    if (start < 0 || text(start) === "import") return [];
    if (/^(const|let|var)$/.test(text(start))) return [declarator(start, name)];
    const found: Range[] = [];
    let component = text(start - 2) === "function" ? text(start - 1) : "";
    while (/^(async|function)$/.test(text(start - 1))) start--;
    let call = start - 1;
    if (text(call) === "(" && /^[\w$)\]]+$/.test(text(call - 1))) {
      const first = callee(call);
      found.push({ start: first, end: call - 1 });
      start = first;
    }
    if (text(start - 1) === "=") component ||= text(origin(start - 1) + 1);
    if (/^[A-Z]/.test(component)) found.push(...elements.filter((e) => e.name === component));
    return found;
  }

  // The names declared together in const [n, setN] = ..., where calling one can change the others.
  function together(name: number) {
    let first = name;
    while (/^[\w$,]+$/.test(text(first - 1))) first--;
    if (text(first - 1) !== "[" || !/^(const|let|var)$/.test(text(first - 2))) return [];
    const names: number[] = [];
    for (let i = first; i < pair.get(first - 1)!; i++) if (i !== name && isDeclaration(tokens[i])) names.push(i);
    return names;
  }

  const uses = readNames(file, text).filter((use) => use.from !== undefined);
  // Where a declared name gets another value later: an assignment, a method that changes it, or its state setter.
  // shortcut: a write through another name, or what decides if one runs, isn't found. updatePins then
  // says that the part may have changed. Follow those once people meet it often.
  const writes = new Map<number, Range[]>();
  for (const { i, from } of uses) {
    let end = i;
    let method = "";
    for (;;) {
      const dot = /^\??\.$/.test(text(end + 1)) ? 1 : 0;
      if (text(end + 1 + dot) === "[" && pair.has(end + 1 + dot)) [end, method] = [pair.get(end + 1 + dot)!, ""];
      else if (dot) [end, method] = [end + 2, text(end + 2)];
      else break;
    }
    const next = text(end + 1);
    const before = /^(\+\+|--)$/.test(text(i - 1)) ? 1 : 0;
    const called = next === "(" && pair.get(end + 1);
    const names = before || assigns.test(next) || (called && mutates.test(method)) ? [from!] : called && end === i ? together(from!) : [];
    const last = called || (before ? end : /^(\+\+|--)$/.test(next) ? end + 1 : names.length ? statement(i).end : end);
    for (const name of names) writes.set(name, [...(writes.get(name) ?? []), { start: i - before, end: last, write: true }]);
  }
  const lineOf = (i: number) => source.slice(0, tokens[i].start).split("\n").length;
  const lines = ({ start, end }: Range): Lines => ({ line: lineOf(start), endLine: lineOf(end) });
  function describe(own: Range[]): Block {
    const parts = new Map(own.map((range) => [range.start, range]));
    for (const { start, end } of parts.values())
      for (const { i, from } of uses) {
        if (i < start || i > end || (from! >= start && from! <= end)) continue;
        for (const range of [...sources(from!), ...(writes.get(from!) ?? [])])
          // Never what the block itself is part of, or a change beside it would count.
          if (!own.some((o) => o.start >= range.start && o.end <= range.end) && !parts.has(range.start))
            parts.set(range.start, range);
      }
    const hash = createHash("sha256");
    const all = [...parts.values()].sort((a, b) => a.start - b.start);
    for (const { start, end } of all)
      for (let i = start; i <= end; i++) hash.update(text(i).replace(/\s+/g, " ").trim() + "\n");
    return {
      hash: hash.digest("hex"),
      lines: own.map(lines),
      uses: all.flatMap((range) => {
        const variable = /^(const|let|var)$/.test(text(range.start));
        const name = text(range.start + (variable ? 1 : 0));
        return !range.write && !own.includes(range) && !elementAt.has(range.start) && (variable || /^(function|\*|class|,)$/.test(text(range.start - 1))) && /^[\w$]+$/.test(name)
          ? [{ name, ...lines(range) }]
          : [];
      }),
    };
  }
  // An ID in an object reaches its element through a spread or createElement, so it can be on any of these.
  const loose = mentions.length ? [...spreads, ...mentions.map(({ i, around }) => {
    if (text(around.at(-1)!) === "[") around.pop();
    const start = around.at(-1);
    const paren = text(start!) === "(" ? start : text(around.at(-2)!) === "(" ? around.at(-2) : undefined;
    if (start === undefined) return { start: i, end: i };
    return paren === undefined ? { start, end: pair.get(start)! } : { start: callee(paren), end: pair.get(paren)! };
  })] : [];
  return Object.fromEntries(ids.map((id) => {
    let own: Range[] = elements.filter((e) => e.id === id);
    const computed = elements.filter((e) => e.prefix !== undefined);
    // <Kpi id="revenue" /> around <article data-art-id={id}>.
    if (!own.length && (computed.length || loose.length)) own = elements.filter((e) => /^[A-Z]/.test(e.name) && e.strings.includes(id));
    if (!own.length) own = computed.filter((e) => e.prefix && id.startsWith(e.prefix));
    // Nothing tells these apart, so they share one answer.
    if (!own.length) own = [...computed.filter((e) => !e.prefix), ...loose];
    return [id, own.length ? describe(own) : null];
  }));
}
