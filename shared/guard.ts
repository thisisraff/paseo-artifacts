// HtmlFrame installs its sandbox, CSP and host bootstrap before this string.
// Its connect-src doesn't govern ICE. Lock down the page's global before any
// saved script runs, including vendor aliases and newly exposed RTC interfaces.
// Block direct child handles too. The opaque sandbox and frame-src policy still
// matter for indexed/named frames. This is not a network security boundary.
export const guard = `<script>(() => {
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
