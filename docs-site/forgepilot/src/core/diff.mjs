// Line diffs, reviewable hunks and git-style patches.

const DIFF_MAX_EDITS = 4000;

// Lines keep their terminator, so a missing final newline is a difference.
function diffSplit(text) {
  return (text ?? "").match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

// Myers O(ND) on the middle part. Marks matched lines in keepA / keepB, or
// marks nothing (replace everything) when there are too many edits.
function diffMyers(a, b, lo, aEnd, bEnd, keepA, keepB) {
  const n = aEnd - lo;
  const m = bEnd - lo;
  if (n === 0 || m === 0) return;
  const max = Math.min(n + m, DIFF_MAX_EDITS);
  const off = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace = [];
  let d = 0;
  search: for (; ; d++) {
    if (d > max) return;
    const row = new Int32Array(d + 1);
    for (let k = -d; k <= d; k += 2) {
      const down = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]);
      let x = down ? v[off + k + 1] : v[off + k - 1] + 1;
      while (x < n && x - k < m && a[lo + x] === b[lo + x - k]) x++;
      v[off + k] = x;
      row[(k + d) / 2] = x;
      if (x >= n && x - k >= m) break search;
    }
    trace.push(row);
  }
  let x = n;
  let k = n - m;
  for (; d >= 0; d--) {
    let start = 0;
    let prevX = 0;
    let prevK = 0;
    if (d > 0) {
      const row = trace[d - 1];
      const at = (k + d) / 2; // row[at - 1] is diagonal k-1, row[at] is k+1
      const down = k === -d || (k !== d && row[at - 1] < row[at]);
      prevK = down ? k + 1 : k - 1;
      prevX = down ? row[at] : row[at - 1];
      start = down ? prevX : prevX + 1;
    }
    while (x > start) {
      x--;
      keepA[lo + x] = 1;
      keepB[lo + x - k] = 1;
    }
    x = prevX;
    k = prevK;
  }
}

export function diffLines(a, b) {
  const oldLines = diffSplit(a);
  const newLines = diffSplit(b);
  const ids = new Map();
  const toId = (line) => {
    let id = ids.get(line);
    if (id === undefined) ids.set(line, (id = ids.size));
    return id;
  };
  const aIds = Int32Array.from(oldLines, toId);
  const bIds = Int32Array.from(newLines, toId);
  const keepA = new Uint8Array(aIds.length);
  const keepB = new Uint8Array(bIds.length);
  let aEnd = aIds.length;
  let bEnd = bIds.length;
  let lo = 0;
  while (lo < aEnd && lo < bEnd && aIds[lo] === bIds[lo]) {
    keepA[lo] = keepB[lo] = 1;
    lo++;
  }
  while (aEnd > lo && bEnd > lo && aIds[aEnd - 1] === bIds[bEnd - 1])
    keepA[--aEnd] = keepB[--bEnd] = 1;
  diffMyers(aIds, bIds, lo, aEnd, bEnd, keepA, keepB);

  const out = [];
  const push = (type, line, oldLine, newLine) =>
    out.push({ type, text: line.replace(/\n$/, ""), oldLine, newLine });
  let i = 0;
  let j = 0;
  while (i < aIds.length || j < bIds.length) {
    if (i < aIds.length && !keepA[i]) push("del", oldLines[i], ++i, null);
    else if (j < bIds.length && !keepB[j]) push("add", newLines[j], null, ++j);
    else push("same", oldLines[i], ++i, ++j);
  }
  return out;
}

// Line numbers are 1-based; as in git, an empty side starts at the line before.
export function diffHunks(a, b, context = 3) {
  const lines = diffLines(a, b);
  const ranges = [];
  let lastChange = -1;
  lines.forEach((line, i) => {
    if (line.type === "same") return;
    if (ranges.length && i - lastChange - 1 <= 2 * context)
      ranges.at(-1).end = i + 1;
    else ranges.push({ start: i, end: i + 1 });
    lastChange = i;
  });
  let at = 0;
  let oldSeen = 0;
  let newSeen = 0;
  const advance = (end) => {
    for (; at < end; at++) {
      if (lines[at].type !== "add") oldSeen++;
      if (lines[at].type !== "del") newSeen++;
    }
  };
  return ranges.map((range, id) => {
    const start = Math.max(0, range.start - context);
    const end = Math.min(lines.length, range.end + context);
    advance(start);
    const oldBefore = oldSeen;
    const newBefore = newSeen;
    advance(end);
    const oldLines = oldSeen - oldBefore;
    const newLines = newSeen - newBefore;
    return {
      id,
      oldStart: oldLines ? oldBefore + 1 : oldBefore,
      oldLines,
      newStart: newLines ? newBefore + 1 : newBefore,
      newLines,
      lines: lines.slice(start, end),
    };
  });
}

// `context` must be the value the hunk ids were made with.
export function applyHunks(a, b, acceptedIds, context = 3) {
  const accepted = new Set(acceptedIds);
  const oldText = diffSplit(a);
  const newText = diffSplit(b);
  let out = "";
  let at = 0;
  for (const hunk of diffHunks(a, b, context)) {
    if (!accepted.has(hunk.id)) continue;
    const oldFrom = hunk.oldStart - (hunk.oldLines ? 1 : 0);
    const newFrom = hunk.newStart - (hunk.newLines ? 1 : 0);
    out += oldText.slice(at, oldFrom).join("");
    out += newText.slice(newFrom, newFrom + hunk.newLines).join("");
    at = oldFrom + hunk.oldLines;
  }
  return out + oldText.slice(at).join("");
}

export function diffStat(a, b) {
  let added = 0;
  let removed = 0;
  for (const { type } of diffLines(a, b)) {
    if (type === "add") added++;
    else if (type === "del") removed++;
  }
  return { added, removed };
}

// Git's C-style quoting, so a hostile file name cannot add patch lines.
function diffQuotePath(path) {
  if (!/[\u0000-\u001f\u007f"\\]/.test(path)) return path;
  const quoted = path.replace(/[\u0000-\u001f\u007f"\\]/g, (c) =>
    c === '"' || c === "\\"
      ? `\\${c}`
      : `\\${c.charCodeAt(0).toString(8).padStart(3, "0")}`,
  );
  return `"${quoted}"`;
}

// `a` or `b` is null when the file is created or deleted.
export function unifiedPatch(path, a, b) {
  const [created, deleted] = [a == null, b == null];
  if (a === b || (created && deleted)) return "";
  const oldPath = diffQuotePath(`a/${path}`);
  const newPath = diffQuotePath(`b/${path}`);
  let out = `diff --git ${oldPath} ${newPath}\n`;
  if (created) out += "new file mode 100644\n";
  if (deleted) out += "deleted file mode 100644\n";
  const hunks = diffHunks(a, b);
  if (hunks.length === 0) return out;
  const tab = path.includes(" ") ? "\t" : ""; // as git does for GNU patch
  out += `--- ${created ? "/dev/null" : oldPath + tab}\n`;
  out += `+++ ${deleted ? "/dev/null" : newPath + tab}\n`;
  const openEnd = (text) =>
    text && !text.endsWith("\n") ? diffSplit(text).length : -1;
  const oldOpen = openEnd(a);
  const newOpen = openEnd(b);
  const range = (start, count) => (count === 1 ? start : `${start},${count}`);
  for (const h of hunks) {
    out += `@@ -${range(h.oldStart, h.oldLines)} `;
    out += `+${range(h.newStart, h.newLines)} @@\n`;
    for (const { type, text, oldLine, newLine } of h.lines) {
      out += { same: " ", add: "+", del: "-" }[type] + text + "\n";
      if (oldLine === oldOpen || newLine === newOpen)
        out += "\\ No newline at end of file\n";
    }
  }
  return out;
}

export function similarity(a, b) {
  const oldLines = diffSplit(a);
  const newLines = diffSplit(b);
  const total = oldLines.length + newLines.length;
  if (total === 0) return 1;
  const counts = new Map();
  for (const line of oldLines) counts.set(line, (counts.get(line) ?? 0) + 1);
  let common = 0;
  for (const line of newLines) {
    const left = counts.get(line) ?? 0;
    if (left === 0) continue;
    counts.set(line, left - 1);
    common++;
  }
  return (2 * common) / total;
}
