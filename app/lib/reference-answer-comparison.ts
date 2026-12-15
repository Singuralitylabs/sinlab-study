import type { CodeFile } from "@/app/types";

export interface ReferenceAnswerSection {
  /** null for text before the first 【filename】 heading. */
  filename: string | null;
  content: string;
}

export interface ComparisonRow {
  submission: CodeFile | null;
  /** Index in the submitted files, so the left label matches SubmissionCodeBlock's fallback name. */
  submissionIndex: number | null;
  reference: ReferenceAnswerSection | null;
}

// Seeds write multi-file model answers as a line holding only 【filename】 (content repo
// docs/exercise-style.md). Anything else is free text and stays whole.
const FILE_HEADING = /^【([^】\n]+)】[ \t]*$/;

function trimBlankLines(text: string): string {
  return text.replace(/^(?:[ \t]*\r?\n)+/, "").replace(/(?:\r?\n[ \t]*)+$/, "");
}

/** Returns null when the answer has no 【filename】 heading. */
export function splitReferenceAnswerByFile(text: string): ReferenceAnswerSection[] | null {
  const lines = text.split("\n");
  const sections: { filename: string | null; lines: string[] }[] = [{ filename: null, lines: [] }];
  let headingCount = 0;
  for (const line of lines) {
    const match = FILE_HEADING.exec(line.replace(/\r$/, ""));
    if (match) {
      headingCount += 1;
      sections.push({ filename: match[1].trim(), lines: [] });
    } else {
      sections[sections.length - 1].lines.push(line);
    }
  }
  if (headingCount === 0) {
    return null;
  }
  return sections
    .map((section) => ({
      filename: section.filename,
      content: trimBlankLines(section.lines.join("\n")),
    }))
    .filter((section) => section.filename !== null || section.content !== "");
}

/**
 * Pairs each submitted file with the model-answer section of the same name, in submission order.
 * Returns null unless at least one name matches: a row layout with nothing aligned is just a worse
 * version of showing the whole answer beside the code.
 */
export function pairSubmissionWithReference(
  files: readonly CodeFile[],
  referenceAnswer: string
): ComparisonRow[] | null {
  const sections = splitReferenceAnswerByFile(referenceAnswer);
  if (!sections) {
    return null;
  }

  const used = new Set<ReferenceAnswerSection>();
  const rows: ComparisonRow[] = files.map((file, index) => {
    const name = file.filename.trim();
    const reference =
      (name && sections.find((section) => !used.has(section) && section.filename === name)) || null;
    if (reference) {
      used.add(reference);
    }
    return { submission: file, submissionIndex: index, reference };
  });

  if (used.size === 0) {
    return null;
  }

  // Leftover sections (preamble, files the learner does not submit) must still be shown: they can
  // carry the accepted alternatives. Keep them in answer order, before or after the paired rows.
  const firstUsed = sections.findIndex((section) => used.has(section));
  const leading = sections
    .slice(0, firstUsed)
    .filter((section) => !used.has(section))
    .map((section) => ({ submission: null, submissionIndex: null, reference: section }));
  const trailing = sections
    .slice(firstUsed)
    .filter((section) => !used.has(section))
    .map((section) => ({ submission: null, submissionIndex: null, reference: section }));

  return [...leading, ...rows, ...trailing];
}
