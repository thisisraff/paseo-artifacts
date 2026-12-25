// Paseo's HtmlFrame reports navigation if a page isn't ready within 50 ms of its load event.
// The ready message waits behind the page's first render, so a large page looks like it navigated.
// Hold the first load event until the page is ready. A page that has left never gets ready, so
// the limit or a second load event hands everything back to Paseo, which still does the detecting.
export function holdLoad(limit = 2000) {
  let open = false;
  let held: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const release = () => {
    open = true;
    clearTimeout(timer);
    held?.();
    held = undefined;
  };
  return {
    ready: release,
    // Returns true when the caller must keep this event from Paseo. `resend` repeats it later.
    load(resend: () => void) {
      if (open) return false;
      if (held) {
        release();
        return false;
      }
      held = resend;
      timer = setTimeout(release, limit);
      return true;
    },
    stop() {
      open = true;
      held = undefined;
      clearTimeout(timer);
    },
  };
}
