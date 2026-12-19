import { useEffect, useRef } from "react";

// Tells once when pins that were in the chat box are sent or removed. While settling, a hidden
// composer or an update on its way says nothing.
export function usePinsLeft(held: boolean, settling: boolean, tell: () => void) {
  const arrived = useRef(false);
  useEffect(() => {
    if (held) arrived.current = true;
    if (held || settling || !arrived.current) return;
    arrived.current = false;
    tell();
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- Only when the pins leave the composer.
  }, [held, settling]);
}
