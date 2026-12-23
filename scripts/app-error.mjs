// Turns whatever an App throws into something a person can read. Bundled into the App runtime.
// react-errors.json holds React's own messages for the codes its production build throws,
// from scripts/error-codes/codes.json at React's v19.1.0 tag.
import codes from "./react-errors.json" with { type: "json" };

// Reading a thrown value can throw as well.
const attempt = (read) => {
  try {
    return read();
  } catch {}
};

function words(message) {
  const [, code, query] = /^Minified React error #(\d+); visit [^\s?]+(\?\S*)?/.exec(message) ?? [];
  const args = new URLSearchParams(query).getAll("args[]");
  return codes[code]?.replace(/%s/g, () => args.shift() ?? "") ?? message;
}

// Compiled Apps keep their source's lines, and runApp names them App.tsx.
const own = /^\s*at .*\bApp\.tsx:(\d+)/;

// React rejects with the event of a stylesheet that didn't load. The frame blocks them all.
const stylesheet = (error) =>
  attempt(() => error.target.getAttribute("rel") === "stylesheet")
    ? `External stylesheets aren’t available in an App. Use Tailwind classes instead of ${error.target.getAttribute("href")}`
    : undefined;

export function describeError(error, componentStack = "") {
  const text =
    stylesheet(error) ??
    attempt(() => String(error.message ?? error)) ??
    attempt(() => String(error)) ??
    "The App threw something that can’t be read.";
  // `throw null` or Promise.reject(). Browsers add "Uncaught".
  const [, nothing] = /^(?:Uncaught )?(null|undefined)$/.exec(text) ?? [];
  const message = nothing ? `The App failed without saying why. It threw ${nothing}.` : words(text).slice(0, 2000) || "The App threw an error without a message.";
  const name = attempt(() => error.name && String(error.name));
  const stack = attempt(() => String(error.stack ?? "")) ?? "";
  const frames = [...new Set((stack + "\n" + componentStack).split("\n").filter((line) => own.test(line)))];
  const line = Number(own.exec(stack.split("\n").find((l) => own.test(l)) ?? "")?.[1]);
  return {
    message,
    line: line || undefined,
    // The nearest of the App's own components, not the element inside it.
    component: /^\s*at (\w+)/.exec(componentStack.split("\n").find((l) => own.test(l)) ?? "")?.[1].slice(0, 100),
    details: [(name ? name + ": " : "") + message, ...frames].join("\n").slice(0, 4000),
  };
}
