import { useLayoutEffect, useState, useSyncExternalStore, useRef, type ReactNode } from "react";
import { HtmlFrame, type HtmlFrameHandle } from "@getpaseo/plugin/client/ui";
import { probeReply } from "./frame";
import { holdLoad } from "./hold-load";

// All Artifacts HtmlFrames may share a renderer, even across panels. Check
// after each teardown and on first use (including reload during recovery).
let generation = 1;
let verified = 0;
const listeners = new Set<() => void>();
function subscribe(callback: () => void) {
  listeners.add(callback);
  return () => {
    listeners.delete(callback);
  };
}
function notify() {
  for (const listener of listeners) listener();
}
function release() {
  generation++;
  notify();
}
function pending() {
  return generation === verified ? 0 : generation;
}

// Only one gate needs to probe, regardless of the number of static boards.
// If its panel disappears, hand the check to the next mounted gate.
const waiting = new Set<() => void>();
function Check({ cycle }: { cycle: number }) {
  const [leader, elect] = useState(false);
  useLayoutEffect(() => {
    const lead = () => elect(true);
    waiting.add(lead);
    if (waiting.size === 1) lead();
    return () => {
      const first = waiting.values().next().value === lead;
      waiting.delete(lead);
      if (first) waiting.values().next().value?.();
    };
  }, []);
  return leader ? <Probe cycle={cycle} /> : null;
}

const closed = { resourceDomains: [], connectDomains: [] };
const echo =
  '<script>addEventListener("message",e=>{if(e.source===parent)parent.postMessage(e.data,"*")},{once:true})</script>';

function Probe({ cycle }: { cycle: number }) {
  const frame = useRef<HtmlFrameHandle>(null);
  const [nonce, setNonce] = useState<string>();
  const active = useRef<string>(undefined);
  useLayoutEffect(() => {
    // A silent probe must also detach. Leaving it mounted can itself keep
    // the blocked process alive. No timer ever grants permission to run.
    let timer: ReturnType<typeof setTimeout>;
    function test() {
      active.current = crypto.randomUUID();
      setNonce(active.current);
      timer = setTimeout(() => {
        active.current = undefined;
        setNonce(undefined);
        timer = setTimeout(test, 650);
      }, 1000);
    }
    timer = setTimeout(test, cycle === 1 ? 0 : 300);
    return () => {
      active.current = undefined;
      clearTimeout(timer);
    };
  }, [cycle]);
  if (!nonce) return null;
  return (
    <div
      aria-hidden
      style={{ position: "absolute", width: 1, height: 1, opacity: 0, pointerEvents: "none" }}
    >
      <HtmlFrame
        key={nonce}
        ref={frame}
        testID="renderer-probe"
        html={echo}
        csp={closed}
        height={1}
        onLoad={() => frame.current?.postMessage(nonce)}
        onMessage={(message) => {
          if (!probeReply(nonce, message, active.current === nonce && generation === cycle)) return;
          verified = cycle;
          notify();
        }}
      />
    </div>
  );
}

export function FrameGate({ children, zoom = 1 }: { children: ReactNode; zoom?: number }) {
  const cycle = useSyncExternalStore(subscribe, pending);
  if (!cycle) return children;
  return (
    <>
      <Check key={cycle} cycle={cycle} />
      <div
        role="status"
        style={{
          position: "absolute",
          inset: 0,
          display: "grid",
          placeItems: "center",
          pointerEvents: "none",
        }}
      >
        <span
          style={{
            fontSize: 13,
            textAlign: "center",
            transform: "scale(" + 1 / zoom + ")",
            maxWidth: Math.min(100, 90 * zoom) + "%",
          }}
        >
          {cycle === 1 ? "Loading preview…" : "Waiting for the previous preview to stop…"}
        </span>
      </div>
    </>
  );
}

// Keep the gate outside the live frame lifecycle. A release must not itself
// trigger another release. New runs wait until the old run's cleanup commits.
let stopPrevious: ((phase: "stopped") => void) | undefined;
export function LiveSlot({
  children,
  stop,
  zoom,
}: {
  children: ReactNode;
  stop: (phase: "stopped") => void;
  zoom?: number;
}) {
  const [ready, setReady] = useState(false);
  useLayoutEffect(() => {
    stopPrevious?.("stopped");
    stopPrevious = stop;
    const start = setTimeout(() => setReady(true), 0);
    return () => {
      if (stopPrevious === stop) stopPrevious = undefined;
      clearTimeout(start);
      release();
    };
  }, [stop]);
  return ready ? <FrameGate zoom={zoom}>{children}</FrameGate> : null;
}

// Load events don't bubble, but an ancestor sees them on the way down, before Paseo does.
export function HoldLoad({ children }: { children: (ready: () => void) => ReactNode }) {
  const root = useRef<HTMLDivElement>(null);
  const hold = useRef<ReturnType<typeof holdLoad>>(undefined);
  useLayoutEffect(() => {
    const element = root.current!;
    const current = (hold.current = holdLoad());
    const load = (event: Event) => {
      const frame = event.target!;
      if (current.load(() => frame.dispatchEvent(new Event("load"))))
        event.stopImmediatePropagation();
    };
    element.addEventListener("load", load, true);
    return () => {
      element.removeEventListener("load", load, true);
      current.stop();
    };
  }, []);
  return (
    <div ref={root} style={{ display: "contents" }}>
      {children(() => hold.current?.ready())}
    </div>
  );
}
