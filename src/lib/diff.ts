/**
 * Line diffs for the commit, compare and pull request views.
 *
 * Myers is used rather than an LCS table: the worst case is a large file with
 * many changes, and a quadratic table is the difference between a slow page
 * and an out-of-memory process. The trace is bounded by the edit distance.
 */

export interface DiffOp {
  type: "equal" | "insert" | "delete";
  line: string;
}

export interface DiffHunk {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  lines: string[];
}

export function splitLines(text: string): string[] {
  if (text === "") return [];
  const lines = text.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

function backtrack(
  trace: Array<Map<number, number>>,
  a: string[],
  b: string[],
): DiffOp[] {
  let x = a.length;
  let y = b.length;
  const ops: DiffOp[] = [];

  for (let depth = trace.length - 1; depth >= 0; depth--) {
    const v = trace[depth] as Map<number, number>;
    const k = x - y;
    const left = v.get(k - 1) ?? -1;
    const right = v.get(k + 1) ?? -1;
    const previousK = k === -depth || (k !== depth && left < right) ? k + 1 : k - 1;
    const previousX = v.get(previousK) ?? 0;
    const previousY = previousX - previousK;

    while (x > previousX && y > previousY) {
      ops.push({ type: "equal", line: a[x - 1] as string });
      x--;
      y--;
    }
    if (depth === 0) break;
    if (x === previousX) {
      ops.push({ type: "insert", line: b[y - 1] as string });
      y--;
    } else {
      ops.push({ type: "delete", line: a[x - 1] as string });
      x--;
    }
  }

  return ops.reverse();
}

export function diffLines(oldText: string, newText: string): DiffOp[] {
  const a = splitLines(oldText);
  const b = splitLines(newText);
  const max = a.length + b.length;
  if (max === 0) return [];

  let v = new Map<number, number>([[1, 0]]);
  const trace: Array<Map<number, number>> = [];

  for (let depth = 0; depth <= max; depth++) {
    trace.push(new Map(v));
    for (let k = -depth; k <= depth; k += 2) {
      let x: number;
      if (k === -depth || (k !== depth && (v.get(k - 1) ?? -1) < (v.get(k + 1) ?? -1))) {
        x = v.get(k + 1) ?? 0;
      } else {
        x = (v.get(k - 1) ?? 0) + 1;
      }
      let y = x - k;
      while (x < a.length && y < b.length && a[x] === b[y]) {
        x++;
        y++;
      }
      v.set(k, x);
      if (x >= a.length && y >= b.length) return backtrack(trace, a, b);
    }
  }

  return [];
}

/**
 * Group operations into hunks with at least `context` unchanged lines around
 * every change. Adjacent change clusters share a hunk.
 */
export function toHunks(ops: DiffOp[], context = 3): DiffHunk[] {
  const changed: number[] = [];
  for (let index = 0; index < ops.length; index++) {
    if (ops[index]?.type !== "equal") changed.push(index);
  }
  if (changed.length === 0) return [];

  const ranges: Array<[number, number]> = [];
  for (const index of changed) {
    const start = Math.max(0, index - context);
    const end = Math.min(ops.length - 1, index + context);
    const last = ranges[ranges.length - 1];
    if (last && start <= last[1] + 1) last[1] = end;
    else ranges.push([start, end]);
  }

  const hunks: DiffHunk[] = [];
  for (const [start, end] of ranges) {
    let oldLine = 1;
    let newLine = 1;
    for (let index = 0; index < start; index++) {
      const op = ops[index];
      if (op?.type !== "insert") oldLine++;
      if (op?.type !== "delete") newLine++;
    }

    let oldCount = 0;
    let newCount = 0;
    const lines: string[] = [];
    for (let index = start; index <= end; index++) {
      const op = ops[index];
      if (!op) continue;
      if (op.type === "equal") {
        lines.push(` ${op.line}`);
        oldCount++;
        newCount++;
      } else if (op.type === "delete") {
        lines.push(`-${op.line}`);
        oldCount++;
      } else {
        lines.push(`+${op.line}`);
        newCount++;
      }
    }
    hunks.push({
      oldStart: oldCount === 0 ? oldLine - 1 : oldLine,
      oldCount,
      newStart: newCount === 0 ? newLine - 1 : newLine,
      newCount,
      lines,
    });
  }
  return hunks;
}

export interface FileDiffInput {
  path: string;
  oldText?: string;
  newText?: string;
  status?: "added" | "removed" | "modified" | "renamed";
  oldPath?: string;
  binary?: boolean;
}

export function unifiedDiff(file: FileDiffInput): string {
  const path = file.path;
  const oldPath = file.oldPath ?? path;
  const status =
    file.status ??
    (file.oldText === undefined ? "added" : file.newText === undefined ? "removed" : "modified");
  const lines: string[] = [`diff --git a/${oldPath} b/${path}`];

  if (status === "added") lines.push("new file mode 100644");
  if (status === "removed") lines.push("deleted file mode 100644");

  if (file.binary) {
    lines.push(`Binary files a/${oldPath} and b/${path} differ`);
    return lines.join("\n");
  }

  const oldText = file.oldText ?? "";
  const newText = file.newText ?? "";
  lines.push(status === "added" ? "--- /dev/null" : `--- a/${oldPath}`);
  lines.push(status === "removed" ? "+++ /dev/null" : `+++ b/${path}`);

  const hunks = toHunks(diffLines(oldText, newText));
  for (const hunk of hunks) {
    lines.push(
      `@@ -${hunk.oldStart},${hunk.oldCount} +${hunk.newStart},${hunk.newCount} @@`,
    );
    lines.push(...hunk.lines);
  }

  return `${lines.join("\n")}\n`;
}

export interface FileStat {
  path: string;
  additions: number;
  deletions: number;
}

export function diffStat(file: FileDiffInput): FileStat {
  const ops = diffLines(file.oldText ?? "", file.newText ?? "");
  return {
    path: file.path,
    additions: ops.filter((op) => op.type === "insert").length,
    deletions: ops.filter((op) => op.type === "delete").length,
  };
}
