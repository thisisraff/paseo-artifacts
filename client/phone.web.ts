// The short side stays compact after rotation. A narrow mouse window keeps the canvas.
export function touchPhone() {
  return matchMedia(
    "(pointer: coarse) and (max-width: 599px), (pointer: coarse) and (orientation: landscape) and (max-height: 599px) and (max-width: 1024px)",
  ).matches;
}
