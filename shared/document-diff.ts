type Row = {
  kind: "same" | "added" | "removed" | "changed";
  draft: string | null;
  disk: string | null;
  hint?: { draft: string; disk: string };
};

function trailingSpaces(count: number) {
  if (!count) return "No trailing spaces";
  if (count === 1) return "1 trailing space";
  return count + " trailing spaces · Possible Markdown line break";
}

// Count literal spaces only. Tabs and other whitespace aren't Markdown hard breaks.
function withoutSpaces(line: string) {
  let end = line.length;
  while (end && line[end - 1] === " ") end--;
  return line.slice(0, end);
}

const maxRows = 1500;
const maxCells = 1_000_000;

type Diff = { rows: Row[] } | { tooLarge: true };

// Normalize only for display. Resolution still uses the original strings.
export function diffLines(draft: string, disk: string): Diff & { note?: string } {
  const left = draft.replace(/\r\n?/g, "\n");
  const right = disk.replace(/\r\n?/g, "\n");
  const result = compareLines(left, right);
  if (draft === disk) return result;
  if (left === right) return { ...result, note: "Only line endings differ." };
  if (left.trimEnd() !== right.trimEnd()) return result;
  const note = draft.trimEnd() === disk.trimEnd()
    ? "Only whitespace at the end of the file differs."
    : "Only line endings and trailing whitespace differ.";
  return { ...result, note };
}

// Limit the split itself: a 2 MB document could be entirely blank lines.
const lines = (text: string) => text ? text.split("\n", maxRows + 1) : [];

function compareLines(draft: string, disk: string): Diff {
  const a = lines(draft);
  const b = lines(disk);
  if (a.length > maxRows || b.length > maxRows) return { tooLarge: true };

  let start = 0;
  let endA = a.length;
  let endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) start++;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }

  // Each cell counts the matching lines still available from this pair.
  const stride = endB - start + 1;
  const cells = (endA - start + 1) * stride;
  if (cells > maxCells) return { tooLarge: true };
  const lcs = new Uint16Array(cells);
  const index = (i: number, j: number) => (i - start) * stride + (j - start);
  for (let i = endA - 1; i >= start; i--) {
    for (let j = endB - 1; j >= start; j--) {
      const k = index(i, j);
      lcs[k] = a[i] === b[j]
        ? 1 + lcs[k + stride + 1]
        : Math.max(lcs[k + stride], lcs[k + 1]);
    }
  }

  const rows: Row[] = [];
  let left = 0;
  let right = 0;
  // Pair unmatched lines between two matches. Only the excess is one-sided.
  function flush(i: number, j: number) {
    while (left < i || right < j) {
      const row: Row = {
        kind: left === i ? "added" : right === j ? "removed" : "changed",
        draft: left < i ? a[left++] : null,
        disk: right < j ? b[right++] : null,
      };
      if (row.draft !== null && row.disk !== null) {
        const text = withoutSpaces(row.draft);
        if (text === withoutSpaces(row.disk)) {
          row.hint = {
            draft: trailingSpaces(row.draft.length - text.length),
            disk: trailingSpaces(row.disk.length - text.length),
          };
        }
      }
      rows.push(row);
    }
  }
  function match() {
    rows.push({ kind: "same", draft: a[left++], disk: b[right++] });
  }
  while (left < start) match();
  let i = start;
  let j = start;
  while (i < endA && j < endB) {
    if (a[i] === b[j]) {
      flush(i, j);
      match();
      i++;
      j++;
    } else if (lcs[index(i + 1, j)] >= lcs[index(i, j + 1)]) i++;
    else j++;
  }
  flush(endA, endB);
  while (left < a.length) match();
  return rows.length > maxRows ? { tooLarge: true } : { rows };
}
