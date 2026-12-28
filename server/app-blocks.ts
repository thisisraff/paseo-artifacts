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
const jsxText = [TokenType.jsxText, TokenType.jsxEmptyText];
function withoutTypes({ tokens, scopes }: File) {
  const kept: typeof tokens = [];
  // The braces of a comment in JSX, after a tag, text or other braces.
  const comment = (i: number) =>
    tokens[i]?.type === TokenType.braceL && tokens[i + 1]?.type === TokenType.braceR &&
    [TokenType.jsxTagEnd, ...jsxText, TokenType.braceR].includes(tokens[i - 1]?.type);
  // How many tokens are kept before each one.
  const at = tokens.map((token, i) =>
    token.isType || typeOnly.has(token.type) || comment(i) || comment(i - 1) ? kept.length : kept.push(token) - 1,
  );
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
  // Empty for a fragment and for <Card.Row>, which isn't Card.
  name: string;
  id?: string;
  // Where the expression of its computed ID starts.
  computed?: number;
  // The props it gets, each with its value if that is a plain string.
  props: Map<string, { start: number; end?: number; value?: string }>;
  // The brace of each {...values} it gets.
  spreads: number[];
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

  // A plain string, unless escapes or entities make its value differ from its source.
  function literal(i: number) {
    const found = text(i) === "`" ? (type(i + 1) === TokenType.template ? text(i + 1) : "") : unquote(text(i));
    return found === undefined || /[\\&\n]/.test(found) ? undefined : found;
  }

  // Matching brackets, and the elements with their IDs.
  const pair = new Map<number, number>();
  const brackets: number[] = [];
  const elements: Element[] = [];
  const open: (Element & { tag: boolean; depth: number })[] = [];
  // The brackets around each "data-art-id" that is a string, such as an object's key.
  const mentions: { i: number; around: number[] }[] = [];
  let closing = false;
  for (let i = 0; i < tokens.length; i++) {
    const top = open.at(-1);
    switch (type(i)) {
      case TokenType.braceL: case TokenType.parenL: case TokenType.bracketL: case TokenType.dollarBraceL:
        if (top?.tag && brackets.length === top.depth && text(i + 1) === "...") top.spreads.push(i);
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
        if (closing && top) {
          const { start } = top.props.get("children")!;
          // <Card></Card> gives no children, so it keeps those in {...values}.
          if (tokens.slice(start, i).every((token) => token.type === TokenType.jsxEmptyText)) top.props.delete("children");
          else top.props.set("children", { start, end: i - 1 });
        }
        if (closing) break;
        open.push({ start: i, end: i, name: type(i + 1) === TokenType.jsxName && text(i + 2) !== "." ? text(i + 1) : "", props: new Map(), spreads: [], tag: true, depth: brackets.length });
        elements.push(open.at(-1)!);
        break;
      case TokenType.jsxTagEnd:
        if (!top) break;
        if (closing || type(i - 1) === TokenType.slash) {
          top.end = i;
          open.pop();
        } else {
          top.tag = false;
          top.props.set("children", { start: i + 1 });
        }
        closing = false;
        break;
      case TokenType.jsxName: {
        if (!top?.tag) break;
        if (text(i + 1) !== "=") {
          // <Kpi highlighted />, but not Kpi itself.
          if (i > top.start + 1) top.props.set(text(i), { start: i, end: i });
          break;
        }
        const at = text(i + 2) === "{" ? i + 3 : i + 2;
        const whole = at === i + 2 || text(text(at) === "`" ? at + 3 : at + 1) === "}";
        const value = whole ? literal(at) : undefined;
        top.props.set(text(i), { start: i, value });
        if (text(i) !== "data-art-id") break;
        if (value !== undefined) top.id = value;
        else top.computed = at;
        break;
      }
      default:
        if (unquote(text(i)) === "data-art-id") mentions.push({ i, around: brackets.slice(-3) });
    }
  }
  // What a computed ID surely starts with, such as "kpi-" for {"kpi-" + name}. Only + may join the rest to it.
  function prefix(at: number) {
    let i = at;
    if (text(at) === "`") for (i++; i < tokens.length && text(i) !== "`"; i++) i = Math.max(i, pair.get(i) ?? i);
    const start = literal(at);
    if (!start || (text(at) !== "`" && text(i + 1) !== "+")) return "";
    for (i++; i < tokens.length && text(i) !== "}"; i++) {
      if (i > at && text(i - 1) === text(at) && text(at) === "`" && text(i) !== "+") return "";
      if (/^([?:,=!<>&|^-](?!\.)|(in|instanceof)$)/.test(text(i))) return "";
      i = Math.max(i, pair.get(i) ?? i);
    }
    return start;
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
  // What uses the function whose parameters start here: the component it is, and the call it is passed to.
  function user(start: number): { component?: string; call?: Range } {
    let name = text(start - 2) === "function" ? text(start - 1) : "";
    if (name) start--;
    while (/^(async|function)$/.test(text(start - 1))) start--;
    let call: Range | undefined;
    if (text(start - 1) === "(" && /^[\w$)\]]+$/.test(text(start - 2))) {
      call = { start: callee(start - 1), end: start - 2 };
      start = call.start;
    }
    if (text(start - 1) === "=") name = text(origin(start - 1) + 1);
    return { component: /^[A-Z]/.test(name) ? name : undefined, call };
  }
  // The prop that a use of a component's parameter reads. shortcut: only { title }, { title: name } and
  // props.title are followed, and updatePins says for others that the part may have changed.
  function propAt(use: number, name: number) {
    const start = text(name + 1) === "=>" ? name : origin(name);
    if (name <= start + 1) return /^\??\.$/.test(text(use + 1)) ? text(use + 2) : undefined;
    let i = name - 1;
    while (i > start + 1 && !/^[{[(]$/.test(text(i))) i = Math.min(i, pair.get(i) ?? i) - 1;
    if (i !== start + 1 || text(i) !== "{" || text(name - 1) === "...") return;
    return text(name - 1) === ":" ? text(name - 2) : text(name);
  }
  // What a use of a declared name stands for. A parameter gets its value where its function is used.
  // Of a component in via, only those uses count.
  function sources(name: number, use: number, via: Element[]): Range[] {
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
    const { component, call } = user(start);
    if (call) found.push(call);
    const prop = component && propAt(use, name);
    const chosen = via.filter((e) => e.name === component);
    // The ID of a chosen use is known, whatever {...values} hold.
    const known = chosen.length > 0 && elements.some((e) => e.computed === use);
    for (const e of !prop ? [] : chosen.length ? chosen : elements) {
      if (e.name !== component) continue;
      const given = e.props.get(prop!);
      // A prop that is named after {...values} replaces theirs. Nothing tells which other props they hold.
      for (const at of known ? [] : e.spreads) if (!given || at > given.start) found.push({ start: at, end: pair.get(at) ?? at });
      if (given) found.push({ start: given.start, end: given.end ?? pair.get(given.start + 2) ?? elementAt.get(given.start + 2)?.end ?? given.start + 2 });
    }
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

  const spreads = elements.filter((e) => e.spreads.length);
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
  function describe(own: Range[], via: Element[] = []): Block {
    const parts = new Map(own.map((range) => [range.start, range]));
    for (const { start, end } of parts.values())
      for (const { i, from } of uses) {
        if (i < start || i > end || (from! >= start && from! <= end)) continue;
        for (const range of [...sources(from!, i, via), ...(writes.get(from!) ?? [])])
          // Never what the block itself is part of, or a change beside it would count.
          if (!own.some((o) => o.start >= range.start && o.end <= range.end) && !parts.has(range.start))
            parts.set(range.start, range);
      }
    const hash = createHash("sha256");
    const all = [...parts.values()].sort((a, b) => a.start - b.start);
    for (const { start, end } of all)
      for (let i = start; i <= end; i++) {
        let part = text(i);
        if (jsxText.includes(type(i))) {
          // A comment splits text in two. Line breaks around text draw nothing.
          while (i < end && jsxText.includes(type(i + 1))) part += text(++i);
          part = part.replace(/^\s*\n\s*|\s*\n\s*$/g, "").replace(/\s+/g, " ");
        } else if (type(i - 2) === TokenType.jsxName && text(i - 2) === "className")
          // How its classes are wrapped draws nothing.
          part = (unquote(part) ?? part).trim().replace(/\s+/g, " ");
        if (part) hash.update(part + "\n");
      }
    return {
      hash: hash.digest("hex"),
      lines: [...new Set([...via, ...own])].map(lines),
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
  // The component prop that is an element's whole ID, such as id for <article data-art-id={id}> in Kpi({ id }).
  function idProp(at: number) {
    const last = text(at + 1) === "." ? at + 2 : at;
    const from = uses.find((use) => use.i === at)?.from;
    if (from === undefined || text(last + 1) !== "}") return;
    const start = text(from + 1) === "=>" ? from : origin(from);
    const name = propAt(at, from);
    // A field of a prop, as in item.id, isn't the prop itself.
    if (!name || (last !== at && from > start + 1) || (start !== from && text(start) !== "(")) return;
    const { component } = user(start);
    return component ? { component, name } : undefined;
  }
  const computed = elements.filter((e) => e.computed !== undefined).map((element) => {
    const prop = idProp(element.computed!);
    const users = prop ? elements.filter((e) => e.name === prop.component) : [];
    // Every use of the component names its ID, so it can't have another one.
    const known = prop !== undefined && users.every((e) => {
      const given = e.props.get(prop.name);
      return given?.value !== undefined && e.spreads.every((at) => at < given.start);
    }) &&
      tokens.every((_, i) => text(i) !== prop.component || isDeclaration(tokens[i]) || /^[</.]$/.test(text(i - 1)));
    return { element, prefix: prefix(element.computed!), prop, users, known };
  });
  return Object.fromEntries(ids.map((id) => {
    const exact = elements.filter((e) => e.id === id);
    if (exact.length) return [id, describe(exact)];
    // <Kpi id="revenue" /> only says which part is pinned, and what it gets.
    const found = computed.map((c) => ({ ...c, via: c.users.filter((e) => !c.prefix && e.props.get(c.prop!.name)?.value === id) }));
    const sure = found.filter((c) => c.via.length || (c.prefix && id.startsWith(c.prefix)));
    // Any of these can have the ID too, and nothing tells them apart, so they share one answer.
    const open = found.filter((c) => !c.prefix && !sure.includes(c) && !(sure.length && c.known));
    const own = [...new Set<Range>([...[...sure, ...open].map((c) => c.element), ...loose])];
    return [id, own.length ? describe(own, sure.flatMap((c) => c.via)) : null];
  }));
}
