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
// Take one capture at startup and one more per answered data request, so a still
// shows what the board saved. A matching instance is still untrusted HTML.
export function takeSnapshot(instance: string) {
  let left = 1;
  function receive(message: unknown, active: boolean) {
    if (!active || !left) return;
    const result = captureMessage.safeParse(message);
    if (!result.success || result.data.instance !== instance) return;
    left--;
    const { width, height, html } = result.data;
    return { width, height, html };
  }
  return Object.assign(receive, { again: () => void left++ });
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

export function previewScale(width: number, available: number, fitWidth: boolean) {
  return fitWidth && available > 0 ? available / width : 1;
}

export function playbackPhase(preview: boolean, wasPreview: boolean, continuingLive = false) {
  if (wasPreview && !preview) return "stopped";
  return preview || continuingLive ? "starting" : "checking";
}

export function interactiveDocument(html: string, instance?: string, exitKey?: string) {
  if (!instance) return guard + html;
  // Capture the first paint after startup, then after each answered data request.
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
  const capture = `<script>(() => {
    const send=parent.postMessage.bind(parent);
    let timer;
    const later=()=>{clearTimeout(timer);timer=setTimeout(capture,220)};
    addEventListener("load",later,{once:true});
    addEventListener("message",e=>{if(e.source===parent&&e.data?.type==="artifact-data")later()});
    function capture(){
      const root=document.documentElement.cloneNode(true);
      for(const node of root.querySelectorAll("script,meta,link,base,iframe,object,embed,template,noscript")) node.remove();
      for(const node of root.querySelectorAll("*")){
        for(const a of Array.from(node.attributes)){
          if(/^(on|autofocus|srcdoc|contenteditable)/i.test(a.name)) node.removeAttribute(a.name);
        }
      }
      for(const input of root.querySelectorAll("input")){input.removeAttribute("value");input.toggleAttribute("checked",input.checked)}
      for(const input of root.querySelectorAll("textarea"))input.textContent="";
      const html=root.outerHTML;
      if(html.length<=${posterLimit})send({type:"artifact-poster",instance:${JSON.stringify(instance)},width:innerWidth,height:innerHeight,html},"*");
    }
  })();</script>`;
  return guard + escape + capture + html;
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

// Only a confirmed cache miss on a newly focused version may start it.
// Stop, failed startup and invalid captures never schedule another run.
export function phaseAfterCheck<T extends string>(phase: T, hasStill: boolean | undefined) {
  if (phase !== "checking" || hasStill === undefined) return phase;
  return hasStill ? ("stopped" as const) : ("starting" as const);
}

export function probeReply(nonce: string, message: unknown, active: boolean) {
  return active && message === nonce;
}
