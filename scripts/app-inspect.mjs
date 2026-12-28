// Tells the studio where an App's data-art-id blocks are, and which one is pointed at while the
// person comments. Loaded before the App, so its listeners come first. shared/app-pins.ts reads
// what this sends.
export function inspectApp(send) {
  // App code can replace these later, so keep the browser's own.
  const { stopImmediatePropagation, preventDefault } = Event.prototype;
  const { apply } = Reflect;
  let commenting = false;
  let watching = false;
  let last = "";
  let frame = 0;
  let hovered;
  // Parts that Tab reaches only while the person comments, such as charts.
  const reachable = new Set();
  const cursor = new CSSStyleSheet();
  cursor.replaceSync("*{cursor:crosshair!important}");

  const named = (el) => {
    const block = el?.closest?.("[data-art-id]");
    const id = block?.getAttribute("data-art-id");
    return id && id.length <= 120 ? block : undefined;
  };
  function measure() {
    frame = 0;
    if (!watching) return;
    const blocks = [];
    const seen = new Set();
    for (const el of document.querySelectorAll("#root [data-art-id]")) {
      const id = el.getAttribute("data-art-id");
      const { left, top, width, height } = el.getBoundingClientRect();
      // shortcut: of blocks that share an ID only the first counts, until IDs are checked when saving.
      if (!id || id.length > 120 || seen.has(id) || !width || !height || !el.checkVisibility({ visibilityProperty: true })) continue;
      seen.add(id);
      if (commenting && el.tabIndex < 0 && !el.hasAttribute("tabindex")) {
        el.setAttribute("tabindex", "0");
        reachable.add(el);
      }
      blocks.push({ element: id, tag: el.localName.slice(0, 64), left, top, width, height });
      if (blocks.length === 500) break;
    }
    const next = JSON.stringify(blocks);
    if (next !== last) send({ type: "app-blocks", blocks }, "*");
    last = next;
  }
  const plan = () => (frame ||= requestAnimationFrame(measure));
  const changes = new MutationObserver(plan);
  const sizes = new ResizeObserver(plan);
  function watch(on) {
    last = "";
    if (on && !watching) {
      changes.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
      sizes.observe(document.documentElement);
    } else if (!on) {
      changes.disconnect();
      sizes.disconnect();
    }
    watching = on;
    plan();
  }
  for (const type of ["scroll", "resize", "transitionend", "animationend"])
    addEventListener(type, () => watching && plan(), { capture: true, passive: true });

  function hover(el) {
    const id = named(el)?.getAttribute("data-art-id") ?? null;
    if (id !== hovered) send({ type: "app-hover", element: id }, "*");
    hovered = id;
  }
  function pick(el, x, y) {
    const block = named(el);
    const { left, top, width, height } = block?.getBoundingClientRect() ?? {};
    const part = (at, size) => (size ? Math.max(0, Math.min(1, at / size)) : 0);
    send({
      type: "app-pick",
      element: block?.getAttribute("data-art-id") ?? null,
      u: part(x - left, width),
      v: part(y - top, height),
      seen: (block?.innerText || block?.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim().slice(0, 180),
    }, "*");
  }
  // The App must not notice the person. What the browser does by itself still works for the first list: scrolling and moving the focus.
  const kept = "pointerdown touchstart touchmove touchend touchcancel wheel focus blur focusin focusout";
  const stopped = "pointerup pointermove pointerover pointerout pointerenter pointerleave mousedown mouseup mousemove mouseover mouseout mouseenter mouseleave click dblclick auxclick contextmenu dragstart submit";
  for (const type of (kept + " " + stopped).split(" ")) {
    const keep = kept.includes(type);
    addEventListener(type, (event) => {
      // The App's own events are not the person's.
      if (!commenting || !event.isTrusted) return;
      apply(stopImmediatePropagation, event, []);
      if (!keep) apply(preventDefault, event, []);
      if (type === "pointermove" || type === "focusin") hover(event.target);
      if (type === "mouseleave" && event.target === document) hover();
      if (type === "click") pick(event.target, event.clientX, event.clientY);
    }, true);
  }
  for (const type of ["keydown", "keyup", "keypress"])
    addEventListener(type, (event) => {
      if (!commenting || !event.isTrusted) return;
      apply(stopImmediatePropagation, event, []);
      if (event.key === "Tab") return;
      apply(preventDefault, event, []);
      if (type !== "keydown") return;
      if (event.key === "Escape") send({ type: "app-exit" }, "*");
      if (event.key === "Enter") {
        const { left = 0, top = 0 } = document.activeElement?.getBoundingClientRect() ?? {};
        pick(document.activeElement, left, top);
      }
    }, true);

  return (message) => {
    if (message.type === "app-inspect") {
      commenting = message.commenting === true;
      hovered = undefined;
      if (!commenting) {
        for (const el of reachable) el.removeAttribute("tabindex");
        reachable.clear();
      }
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter((sheet) => sheet !== cursor).concat(commenting ? cursor : []);
      watch(commenting || message.watching === true);
    }
    if (message.type === "app-reveal")
      [...document.querySelectorAll("#root [data-art-id]")].find((el) => el.getAttribute("data-art-id") === message.element)
        ?.scrollIntoView({ block: "center" });
  };
}
