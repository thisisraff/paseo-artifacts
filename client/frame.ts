import { captureMessage, posterLimit } from "../shared/poster";
type Frame = { phase: "loading" | "loaded" | "retrying" | "failed"; attempt: number };
type FrameEvent = { type: "timeout" | "startup" | "error" | "loaded" | "retry"; attempt: number };

export const initialFrame: Frame = { phase: "loading", attempt: 0 };

export function frameState(state: Frame, event: FrameEvent): Frame {
  if (event.attempt !== state.attempt || state.phase === "loaded") return state;
  if (event.type === "retry" && (state.phase === "retrying" || state.phase === "failed"))
    return { phase: "loading", attempt: state.attempt + 1 };
  if (state.phase !== "loading") return state;
  if (event.type === "loaded") return { ...state, phase: "loaded" };
  // Only the first missed frame handshake is eligible for automatic remount.
  if (event.type === "startup" && !state.attempt) return { ...state, phase: "retrying" };
  return { ...state, phase: "failed" };
}

// The SDK checks event.source. Never accept a path or a command from page code.
// Take one capture at startup and one per answered data request. It must have been
// taken after the page got that reply, `seen`. A matching instance is still untrusted HTML.
export function takeSnapshot(instance: string) {
  let taken: number | undefined;
  function receive(message: unknown, active: boolean, seen = 0) {
    if (!active || taken === seen) return;
    const result = captureMessage.safeParse(message);
    if (!result.success || result.data.instance !== instance || result.data.seen !== seen) return;
    taken = seen;
    const { width, height, html } = result.data;
    if (html) return { width, height, html };
  }
  return Object.assign(receive, { due: (seen: number) => taken !== seen });
}

// HtmlFrame installs its sandbox, CSP and host bootstrap before this string.
// Its connect-src doesn't govern ICE. Lock down the page's global before any
// saved script runs, including vendor aliases and newly exposed RTC interfaces.
// Block direct child handles too. The opaque sandbox and frame-src policy still
// matter for indexed/named frames. This is not a network security boundary.
const guard = `<script>(() => {
  const lock = (object, key, value) => Object.defineProperty(object, key, {
    value, writable: false, configurable: false
  });
  const names = new Set(["RTCPeerConnection","webkitRTCPeerConnection","mozRTCPeerConnection",
    "RTCDataChannel","RTCRtpSender","RTCRtpReceiver","RTCIceTransport","RTCSessionDescription"]);
  for (const key of Object.getOwnPropertyNames(globalThis)) {
    if (/^(?:webkit|moz|ms)?RTC/.test(key)) names.add(key);
  }
  for (const key of names) lock(globalThis, key, undefined);
  for (const type of ["HTMLIFrameElement","HTMLFrameElement","HTMLObjectElement"]) {
    const proto = globalThis[type]?.prototype;
    if (!proto) continue;
    for (const key of ["contentWindow","contentDocument"]) lock(proto, key, null);
  }
})();</script>`;

// Paseo's policy doesn't cover link hints (prerender, preconnect, dns-prefetch), and a child
// frame has its own, unlocked WebRTC. So no link, or element that can hold a frame, can be made in a
// live board. They have no use here: the policy blocks stylesheets, icons, plugins and framed pages.
// Trusted Types sends every string that becomes HTML through one function, in browsers that
// have it. Everything used later is captured now, because the page can replace any built-in.
const banned = "link|iframe|frame|object|embed|fencedframe";
const elements = `<script>(() => {
  "use strict";
  const lock = (object, key, value) => Object.defineProperty(object, key, {
    value, writable: false, configurable: false
  });
  const { apply } = Reflect;
  const { Event, TypeError } = globalThis;
  const pattern = (regexp) => {
    for (const key of ["exec","flags"]) lock(regexp, key, regexp[key]);
    return regexp;
  };
  const tag = pattern(/<(?:[^\\s<>/]*:)?(?:${banned})(?=[\\s/>]|$)|<!ENTITY/gi);
  const swap = RegExp.prototype[Symbol.replace].bind(tag);
  const clean = (html) => swap(html, "<param ");
  const slice = String.prototype.slice;
  // The parser never gets an unfinished tag name, which another write or the page's own markup
  // could finish. It waits for the next write instead.
  const start = RegExp.prototype[Symbol.search].bind(pattern(/<[^\\s<>/]*$/));
  let held = "";
  const written = (html) => {
    html = held + html;
    const at = start(html);
    held = at < 0 ? "" : apply(slice, html, [at]);
    return clean(at < 0 ? html : apply(slice, html, [0, at]));
  };
  globalThis.trustedTypes?.createPolicy("default", {
    createHTML: (html, type, sink) =>
      // writeln adds a line break after this, which finishes a name.
      sink === "Document write" ? written(html) : sink === "Document writeln" ? apply(slice, written(html + "\\n"), [0, -1]) : clean(html),
    createScript: (code) => code,
    createScriptURL: (url) => url
  });
  lock(globalThis, "trustedTypes", undefined);
  lock(globalThis, "XSLTProcessor", undefined);

  const wrap = (object, key, change) => {
    const original = object[key];
    lock(object, key, function (...args) { return change(original, this, args); });
  };
  // Trusted Types doesn't cover the newer HTML methods.
  for (const object of [Element.prototype, ShadowRoot.prototype, Document]) {
    for (const key of Object.getOwnPropertyNames(object)) {
      if (/^stream.*HTML/.test(key)) lock(object, key, undefined);
      else if (/HTML(Unsafe)?$/.test(key) && !/^(inner|outer|get|insertAdjacent)/.test(key))
        wrap(object, key, (original, self, args) => {
          if (args.length) args[0] = clean("" + args[0]);
          return apply(original, self, args);
        });
    }
  }
  // A browser reports a blocked link once it is in the page. Without that, code that waits for
  // a stylesheet hangs: React draws nothing for a minute.
  const waiting = new Set();
  const inserted = new MutationObserver(() => {
    for (const element of waiting)
      if (element.isConnected && waiting.delete(element)) element.dispatchEvent(new Event("error"));
    if (!waiting.size) inserted.disconnect();
  });
  const name = pattern(/^(?:[^]*:)?(?:${banned})$/i);
  const isBanned = RegExp.prototype.test.bind(name);
  for (const [object, key, at] of [
    [Document.prototype, "createElement", 0],
    [Document.prototype, "createElementNS", 1],
    [DOMImplementation.prototype, "createDocument", 1]
  ]) wrap(object, key, (original, self, args) => {
    if (args.length > at && args[at] !== null) {
      args[at] = "" + args[at];
      if (isBanned(args[at])) {
        args[at] = "param";
        const element = apply(original, self, args);
        waiting.add(element);
        inserted.observe(document, { childList: true, subtree: true });
        return element;
      }
    }
    return apply(original, self, args);
  });
  wrap(CustomElementRegistry.prototype, "define", (original, self, [name, type, options]) => {
    const base = options?.extends;
    if (base === undefined) return apply(original, self, [name, type]);
    // Asked for once, because it can answer differently the next time.
    const local = "" + base;
    if (isBanned(local)) throw new TypeError("Not available in a live board");
    return apply(original, self, [name, type, { extends: local }]);
  });
})();</script><meta http-equiv="Content-Security-Policy" content="require-trusted-types-for 'script'; trusted-types 'none'">`;

// A page can always navigate itself, but a browser checks each navigation of a child frame
// against its parent's policy before sending anything. Paseo's policy allows no frame addresses.
// So the page runs one frame deeper, in this shell, and leaving is refused without a request.
// The page gets the same policy and Paseo's own start-up scripts. The shell passes messages on,
// except "ready": Paseo hears that from the shell, whose load event waits for the page's.
export const leftMessage = "artifact-left";
export function contained(page: string) {
  return `<style>html,body{margin:0;height:100%}iframe{display:block;border:0;width:100%;height:100%}</style>
<iframe sandbox="allow-scripts"></iframe><script>(() => {
    const frame=document.querySelector("iframe"), host=parent;
    const paseo=[...document.scripts].slice(0,-1).map(s=>s.outerHTML).join("");
    const left=()=>host.postMessage("${leftMessage}","*");
    document.addEventListener("securitypolicyviolation",e=>{if(e.effectiveDirective==="frame-src")left()});
    // In case a browser let it go after all.
    let loads=0;
    frame.onload=()=>{if(++loads>1)left()};
    addEventListener("message",({source,data})=>{
      if(source===host)frame.contentWindow.postMessage(data,"*");
      else if(source===frame.contentWindow&&data?.__paseoHtmlFrame?.type!=="ready")host.postMessage(data,"*");
    });
    frame.srcdoc="<!doctype html>"+paseo+${JSON.stringify(page).replace(/</g, "\\u003c")};
  })()</script>`;
}

export function previewScale(width: number, available: number, fitWidth: boolean) {
  return fitWidth && available > 0 ? available / width : 1;
}

export function playbackPhase(preview: boolean, wasPreview: boolean, continuingLive = false) {
  if (wasPreview && !preview) return "stopped";
  return preview || continuingLive ? "starting" : "checking";
}

export function interactiveDocument(html: string, instance?: string, exitKey?: string) {
  if (!instance) return guard + elements + html;
  // Capture once the page has finished its opening animation, never subsequent user edits:
  // the first press or key takes the still before the page sees it. A page that never
  // settles is taken 2.5 s after load. Endless CSS animations don't hold the still up.
  // Each answered data request takes one more, at most 1.5 s later, so Stop can wait for it.
  // Strip the SDK bootstrap and policy too. The thumbnail has its own sandbox.
  // Keyboard events inside the opaque frame do not reach the host. Only
  // Preview installs this listener. Remove the key before page scripts run.
  const escape = exitKey
    ? `<script>(() => {
    const send=parent.postMessage.bind(parent);
    addEventListener("keydown",e=>{
      if(e.isTrusted && e.key==="Escape")send(${JSON.stringify(exitKey)},"*");
    },true);
    document.currentScript.remove();
  })()</script>`
    : "";
  // The page may declare its own performance or parent, so every global used later is captured now.
  const capture = `<script>(() => {
    const {performance,parent,setTimeout,clearTimeout,addEventListener,removeEventListener,Math,Number,Array}=window;
    const [width,height]=["innerWidth","innerHeight"].map(key=>Object.getOwnPropertyDescriptor(window,key).get.bind(window));
    const send=parent.postMessage.bind(parent);
    const frame=requestAnimationFrame.bind(window);
    let changed=0, until=0, seen=0, loaded=false, timer=0;
    const cancel=cancelAnimationFrame.bind(window), frames=new Set();
    let drawn=false;
    // A chart waiting to start changes nothing yet, but keeps asking for frames.
    // On a busy computer one can take longer to come than a page takes to look settled.
    window.requestAnimationFrame=run=>{
      changed=performance.now();
      const id=frame(now=>{frames.delete(id);run(now);});
      frames.add(id);
      return id;
    };
    window.cancelAnimationFrame=id=>{frames.delete(id);cancel(id);};
    const observer=new MutationObserver(()=>{changed=performance.now();});
    const moving=()=>document.getAnimations().some(a=>
      a.playState==="running"&&Number.isFinite(a.effect?.getComputedTiming().endTime));
    const settle=()=>{
      const now=performance.now();
      if(now<until&&(!drawn||frames.size||now-changed<200||moving()))timer=setTimeout(settle,50);
      else take();
    };
    const wait=limit=>{
      changed=performance.now();
      drawn=false;
      frame(()=>{drawn=true;});
      // Count from the first change not yet pictured, or a board that keeps saving never gets a still.
      if(!timer)until=changed+limit;
      observer.observe(document,{subtree:true,childList:true,attributes:true,characterData:true});
      clearTimeout(timer);
      timer=setTimeout(settle,Math.max(50,Math.min(220,until-changed)));
    };
    const press=event=>{if(event.isTrusted)take();};
    addEventListener("load",()=>{
      loaded=true;
      for(const type of ["pointerdown","keydown"])addEventListener(type,press,true);
      wait(2500);
    },{once:true});
    addEventListener("message",e=>{
      if(e.source!==parent||e.data?.type!=="artifact-data")return;
      seen=e.data.id;
      if(loaded)wait(1500);
    });
    function take(){
      clearTimeout(timer);
      timer=0;
      observer.disconnect();
      for(const type of ["pointerdown","keydown"])removeEventListener(type,press,true);
      const root=document.documentElement.cloneNode(true);
      for(const node of root.querySelectorAll("script,meta,link,base,iframe,object,embed,param,template,noscript")) node.remove();
      for(const node of root.querySelectorAll("*")){
        for(const a of Array.from(node.attributes)){
          if(/^(on|autofocus|srcdoc|contenteditable)/i.test(a.name)) node.removeAttribute(a.name);
        }
      }
      for(const input of root.querySelectorAll("input")){input.removeAttribute("value");input.toggleAttribute("checked",input.checked)}
      for(const input of root.querySelectorAll("textarea"))input.textContent="";
      const html=root.outerHTML;
      send({type:"artifact-poster",instance:${JSON.stringify(instance)},seen,width:width(),height:height(),html:html.length<=${posterLimit}?html:""},"*");
    }
  })();</script>`;
  return guard + elements + escape + capture + html;
}

export function startupMessage(attempt: number) {
  return attempt
    ? "The previous run may still be stopping. Try again in a few seconds."
    : "Preview took too long to start.";
}

export function focusedBoard<
  T extends { id: string; mode?: string; html: string | null; error: string | null },
>(boards: T[], last?: string) {
  const interactive = boards.filter((b) => b.mode === "interactive");
  return interactive.find((b) => b.id === last) ?? interactive.find((b) => b.html && !b.error);
}

// Only a confirmed cache miss on the focused version may start it, now or when its
// saved data changes later. Stop, failed startup and invalid captures never schedule another run.
export function phaseAfterCheck<T extends string>(phase: T, hasStill: boolean | undefined) {
  if (phase !== "checking" || hasStill === undefined) return phase;
  return hasStill ? phase : ("starting" as const);
}

export function probeReply(nonce: string, message: unknown, active: boolean) {
  return active && message === nonce;
}
