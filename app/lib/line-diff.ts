import type { CodeFile } from "@/app/types";

/** Past this many lines on either side the O(n*m) table (4 bytes a cell) is skipped: no marks. */
export const LINE_DIFF_MAX_LINES = 1000;

// Model answers end with a note for the AI reviewer listing accepted alternatives (content repo
// docs/exercise-style.md). A submission never contains it, so comparing it would always mark it.
const ALTERNATIVES_NOTE = /^別解として認める/;

function normalizeLine(line: string): string {
  return line.trim().replace(/\s+/g, " ");
}

/** Index of the first line of the trailing alternatives note, or the line count when there is none. */
export function findAlternativesNoteStart(lines: readonly string[]): number {
  const index = lines.findIndex((line) => ALTERNATIVES_NOTE.test(line.trim()));
  return index === -1 ? lines.length : index;
}

export interface ChangedLines {
  submission: boolean[];
  reference: boolean[];
}

/**
 * Marks the lines that are not part of a longest common subsequence of the two texts, compared by
 * whitespace-normalized content. Blank lines and the alternatives note are never marked. Returns
 * null when either side is too long to compare.
 */
export function diffChangedLines(submission: string, reference: string): ChangedLines | null {
  const leftLines = submission.split("\n");
  const rightLines = reference.split("\n");
  const rightEnd = findAlternativesNoteStart(rightLines);

  const left = leftLines
    .map((line, index) => ({ index, key: normalizeLine(line) }))
    .filter((line) => line.key !== "");
  const right = rightLines
    .slice(0, rightEnd)
    .map((line, index) => ({ index, key: normalizeLine(line) }))
    .filter((line) => line.key !== "");

  if (left.length > LINE_DIFF_MAX_LINES || right.length > LINE_DIFF_MAX_LINES) {
    return null;
  }

  const n = left.length;
  const m = right.length;
  const lcs = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i][j] =
        left[i].key === right[j].key
          ? lcs[i + 1][j + 1] + 1
          : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }

  const changed: ChangedLines = {
    submission: leftLines.map(() => false),
    reference: rightLines.map(() => false),
  };
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (left[i].key === right[j].key) {
      i++;
      j++;
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
      changed.submission[left[i].index] = true;
      i++;
    } else {
      changed.reference[right[j].index] = true;
      j++;
    }
  }
  for (; i < n; i++) changed.submission[left[i].index] = true;
  for (; j < m; j++) changed.reference[right[j].index] = true;
  return changed;
}

/** Prose files (design notes, answers in sentences) differ line by line by nature. */
export function isLineDiffTarget(file: CodeFile): boolean {
  if (file.language.trim().toLowerCase() === "markdown") {
    return false;
  }
  return !/\.(md|markdown|txt)$/i.test(file.filename.trim());
}
