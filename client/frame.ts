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

export function previewScale(width: number, available: number, fitWidth: boolean) {
  return fitWidth && available > 0 ? available / width : 1;
}

export function playbackPhase(preview: boolean, wasPreview: boolean, continuingLive = false) {
  if (wasPreview && !preview) return "stopped";
  return preview || continuingLive ? "starting" : "checking";
}

export function interactiveDocument(html: string, instance?: string, exitKey?: string) {
  if (!instance) return guard + html;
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
  const capture = `<script>(() => {
    const send=parent.postMessage.bind(parent);
    const frame=requestAnimationFrame.bind(window);
    let changed=0, until=0, seen=0, loaded=false, timer=0;
    // A chart waiting to start changes nothing yet, but keeps asking for frames.
    window.requestAnimationFrame=run=>{changed=performance.now();return frame(run);};
    const observer=new MutationObserver(()=>{changed=performance.now();});
    const moving=()=>document.getAnimations().some(a=>
      a.playState==="running"&&Number.isFinite(a.effect?.getComputedTiming().endTime));
    const settle=()=>{
      const now=performance.now();
      if(now<until&&(now-changed<200||moving()))timer=setTimeout(settle,50);
      else take();
    };
    const wait=limit=>{
      changed=performance.now();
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
      for(const node of root.querySelectorAll("script,meta,link,base,iframe,object,embed,template,noscript")) node.remove();
      for(const node of root.querySelectorAll("*")){
        for(const a of Array.from(node.attributes)){
          if(/^(on|autofocus|srcdoc|contenteditable)/i.test(a.name)) node.removeAttribute(a.name);
        }
      }
      for(const input of root.querySelectorAll("input")){input.removeAttribute("value");input.toggleAttribute("checked",input.checked)}
      for(const input of root.querySelectorAll("textarea"))input.textContent="";
      const html=root.outerHTML;
      send({type:"artifact-poster",instance:${JSON.stringify(instance)},seen,width:innerWidth,height:innerHeight,html:html.length<=${posterLimit}?html:""},"*");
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

// Only a confirmed cache miss on the focused version may start it, now or when its
// saved data changes later. Stop, failed startup and invalid captures never schedule another run.
export function phaseAfterCheck<T extends string>(phase: T, hasStill: boolean | undefined) {
  if (phase !== "checking" || hasStill === undefined) return phase;
  return hasStill ? phase : ("starting" as const);
}

export function probeReply(nonce: string, message: unknown, active: boolean) {
  return active && message === nonce;
}
