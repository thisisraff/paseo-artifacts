type Size = { width: number; height: number };

// Fit in CSS space, then snap the letterbox margins to the actual painted box.
// Centering the full-size image at 50% rounds its origin separately from its clip.
export function stillFit(
  image: Size,
  box: Size,
  ratio: number,
  pixels?: { inlineSize: number; blockSize: number },
) {
  const scale = Math.min(box.width / image.width, box.height / image.height);
  // Some emulated displays report CSS pixels despite a different devicePixelRatio.
  const unit = pixels && Math.abs(pixels.inlineSize - box.width * ratio) > 1 ? 1 : ratio;
  const gapX = Math.round((box.width - image.width * scale) * unit);
  const gapY = Math.round((box.height - image.height * scale) * unit);
  return {
    x: Math.round(gapX / 2) / unit,
    y: Math.round(gapY / 2) / unit,
    width: ((pixels?.inlineSize ?? Math.round(box.width * unit)) - gapX) / unit,
    height: ((pixels?.blockSize ?? Math.round(box.height * unit)) - gapY) / unit,
  };
}
