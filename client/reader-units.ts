// Use parsed declarations so text, quoted CSS content and markup stay intact.
export const freezeUnits = String.raw`function freezeUnits(root, width, height, undo) {
  const units = { h: height, b: height, w: width, i: width, min: Math.min(width, height), max: Math.max(width, height) };
  function freeze(style) {
    for (const property of Array.from(style)) {
      const value = style.getPropertyValue(property);
      const fixed = value.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|url\([^)]*\)|(?<![\w.])(-?(?:\d*\.)?\d+)[dsl]?v(min|max|[hbwi])\b/gi,
        (token, n, unit) => unit ? n * units[unit.toLowerCase()] / 100 + "px" : token);
      if (fixed === value) continue;
      const priority = style.getPropertyPriority(property);
      if (undo) undo.push(() => style.setProperty(property, value, priority));
      style.setProperty(property, fixed, priority);
    }
  }
  const rules = Array.from(document.styleSheets);
  for (const rule of rules) {
    if (rule.style) freeze(rule.style);
    if (rule.cssRules) for (const child of rule.cssRules) rules.push(child);
  }
  for (const el of root.querySelectorAll("[style]")) freeze(el.style);
}`;
