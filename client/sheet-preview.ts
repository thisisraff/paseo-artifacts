// Keep roughly 76px per column, including padding, within the card's four-column sample.
export function previewColumns(rows: string[][], width: number) {
  const columns = Math.max(2, Math.floor(width / 76));
  const count = rows[0]?.length ?? 0;
  if (count <= columns) return rows;
  const summary = /^(grand )?(total|sum|subtotal|average)\b/i;
  const label = rows.slice(1).find((row) => row.some((cell) => summary.test(cell)));
  const index = label?.findIndex((cell) => summary.test(cell)) ?? 0;
  const start = Math.min(index, count - columns);
  return rows.map((row) => row.slice(start, start + columns));
}
