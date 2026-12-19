import { fileTitle } from "../shared/library";

export function ago(time: number, now: number) {
  if (!time) return "";
  const minutes = Math.floor((now - time) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return minutes + "m ago";
  if (minutes < 1440) return Math.floor(minutes / 60) + "h ago";
  if (minutes < 43200) return Math.floor(minutes / 1440) + "d ago";
  if (minutes < 525600) return Math.floor(minutes / 43200) + "mo ago";
  return Math.floor(minutes / 525600) + "y ago";
}

type Row = { title: string; key: string; edited: number; label?: string };

export function duplicateDetails(rows: readonly Row[], now: number) {
  const titles = new Map<string, number>();
  const ties = new Map<string, number>();
  const suffixes = new Map<string, number>();
  const labels = rows.map(row => {
    const title = fileTitle(row.key, row.title);
    const age = ago(row.edited, now);
    const tie = JSON.stringify([title, row.label, age]);
    titles.set(title, (titles.get(title) ?? 0) + 1);
    ties.set(tie, (ties.get(tie) ?? 0) + 1);
    const suffix = row.key.slice(-12);
    suffixes.set(suffix, (suffixes.get(suffix) ?? 0) + 1);
    return { row, title, age, tie, suffix };
  });
  const details = new Map<Row, string>();
  for (const { row, title, age, tie, suffix } of labels) {
    if (titles.get(title) === 1) continue;
    // Generated folder and file names put their unique part at the end.
    const file = row.key.length > 18 && suffixes.get(suffix) === 1 ? "…" + suffix : row.key;
    const edited = age && "Edited " + age;
    details.set(row, [edited, (!age || ties.get(tie) !== 1) && file].filter(Boolean).join(" · "));
  }
  return details;
}
