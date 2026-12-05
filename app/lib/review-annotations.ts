import {
  REVIEW_ANNOTATION_COMMENT_MAX_LENGTH,
  REVIEW_ANNOTATION_CONTEXT_LINES,
  REVIEW_HINT_MAX_LENGTH,
  REVIEW_MAX_ANNOTATIONS,
} from "@/app/constants/grading";
import type { CodeFile, ReviewAnnotation } from "@/app/types";

/**
 * Name a file goes by in the review prompt and in `annotations[].file`. The prompt, the response
 * schema's enum and the excerpt lookup on screen must all use this, or a marked range points at
 * nothing.
 */
export function reviewFileLabel(file: CodeFile, index: number): string {
  return file.filename || `ファイル${index + 1}`;
}

/** Same split for numbering in the prompt and for the excerpt, so line N is the same line. */
export function splitCodeLines(content: string): string[] {
  return content.split(/\r?\n/);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toLineNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) ? value : null;
}

/**
 * Keeps only annotations that point at real lines of a real file. A bad entry is dropped on its
 * own instead of failing the review: a regeneration is billed again, and the requirement labels
 * that decide the score are unaffected by a wrong line number.
 */
export function normalizeAnnotations(
  raw: unknown,
  files: readonly CodeFile[],
  requirementKeys: readonly string[]
): ReviewAnnotation[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const lineCounts = new Map<string, number>();
  files.forEach((file, index) => {
    const label = reviewFileLabel(file, index);
    // Filenames may repeat; the first one is what the prompt listed first.
    if (!lineCounts.has(label)) {
      lineCounts.set(label, splitCodeLines(file.content).length);
    }
  });

  const result: ReviewAnnotation[] = [];
  for (const item of raw) {
    if (result.length >= REVIEW_MAX_ANNOTATIONS) {
      break;
    }
    if (!isRecord(item) || typeof item.file !== "string" || typeof item.comment !== "string") {
      continue;
    }
    const lineCount = lineCounts.get(item.file);
    const start = toLineNumber(item.start_line);
    const comment = item.comment.trim();
    if (lineCount === undefined || start === null || start < 1 || start > lineCount || !comment) {
      continue;
    }
    const end = toLineNumber(item.end_line);
    const annotation: ReviewAnnotation = {
      file: item.file,
      start_line: start,
      end_line: end === null || end < start ? start : Math.min(end, lineCount),
      comment: comment.slice(0, REVIEW_ANNOTATION_COMMENT_MAX_LENGTH),
    };
    if (
      typeof item.requirement_key === "string" &&
      requirementKeys.includes(item.requirement_key)
    ) {
      annotation.requirement_key = item.requirement_key;
    }
    result.push(annotation);
  }
  return result;
}

/** A hint only belongs to a requirement that still needs work, and must fit the cap whole. */
export function normalizeHint(status: string, hint: unknown): string | undefined {
  if (status === "met" || typeof hint !== "string") {
    return undefined;
  }
  const trimmed = hint.trim();
  return trimmed && trimmed.length <= REVIEW_HINT_MAX_LENGTH ? trimmed : undefined;
}

/** Narrows stored annotations; anything malformed is skipped so old or odd rows still render. */
export function asReviewAnnotations(value: unknown): ReviewAnnotation[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter(
    (item): item is ReviewAnnotation =>
      isRecord(item) &&
      typeof item.file === "string" &&
      typeof item.comment === "string" &&
      toLineNumber(item.start_line) !== null &&
      toLineNumber(item.end_line) !== null &&
      (item.requirement_key === undefined || typeof item.requirement_key === "string")
  );
}

export interface ExcerptLine {
  number: number;
  text: string;
  marked: boolean;
}

/**
 * Lines around one annotation. Null when the file is gone or the range no longer fits, which
 * happens when the code shown is not the code that was reviewed; the caller then shows the
 * comment with the line numbers only.
 */
export function buildAnnotationExcerpt(
  annotation: Pick<ReviewAnnotation, "file" | "start_line" | "end_line">,
  files: readonly CodeFile[],
  contextLines: number = REVIEW_ANNOTATION_CONTEXT_LINES
): ExcerptLine[] | null {
  const index = files.findIndex((file, i) => reviewFileLabel(file, i) === annotation.file);
  if (index === -1) {
    return null;
  }
  const lines = splitCodeLines(files[index].content);
  const { start_line: start, end_line: end } = annotation;
  if (start < 1 || end < start || end > lines.length) {
    return null;
  }
  const from = Math.max(1, start - contextLines);
  const to = Math.min(lines.length, end + contextLines);
  const excerpt: ExcerptLine[] = [];
  for (let number = from; number <= to; number++) {
    excerpt.push({ number, text: lines[number - 1], marked: number >= start && number <= end });
  }
  return excerpt;
}

export function formatAnnotationRange(annotation: ReviewAnnotation): string {
  return annotation.start_line === annotation.end_line
    ? `${annotation.start_line}行目`
    : `${annotation.start_line}〜${annotation.end_line}行目`;
}
