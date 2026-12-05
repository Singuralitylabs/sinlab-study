"use client";

import { BookOpenCheck, X } from "lucide-react";
import {
  type ReactNode,
  type Ref,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { HtmlPreviewNoSSR } from "@/app/components/HtmlPreviewNoSSR";
import {
  resolveSubmissionPreviewDisplay,
  SubmissionCodeBlock,
  SubmissionFileLabel,
  type SubmissionPreviewSource,
} from "@/app/components/SubmissionCodeBlock";
import { type ChangedLines, diffChangedLines, isLineDiffTarget } from "@/app/lib/line-diff";
import {
  type ComparisonRow,
  pairSubmissionWithReference,
  splitReferenceAnswerByFile,
} from "@/app/lib/reference-answer-comparison";
import type { CodeFile } from "@/app/types";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * At 1280px the sidebar (256px) leaves ~455px per column, widening up to ~600px on the max-w-7xl
 * exercise page. Narrower viewports (tablets, small laptops) fall back to the stacked layout: below
 * ~1150px a column drops under ~380px, too narrow to compare code line by line.
 */
export const SIDE_BY_SIDE_MEDIA_QUERY = "(min-width: 1280px)";
// Tailwind's xl is the same 1280px. The heading button is shown by CSS rather than by isWide so the
// server render and hydration already have it on wide screens instead of popping in afterwards.
const WIDE_ONLY = "hidden xl:inline-flex";
const OPEN_HINT = "自分で考えてから開くのがおすすめです";

const PRE_BASE = "rounded-lg bg-muted px-4 py-3 text-sm font-mono";
// Side by side, both columns wrap: a horizontal scrollbar per column breaks the line-by-line
// comparison and hides the end of long lines on one side only.
const PRE_WRAP = cn(PRE_BASE, "max-w-full whitespace-pre-wrap wrap-anywhere");

function subscribeMedia(onChange: () => void) {
  const media = window.matchMedia(SIDE_BY_SIDE_MEDIA_QUERY);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

function useIsWideScreen() {
  return useSyncExternalStore(
    subscribeMedia,
    () => window.matchMedia(SIDE_BY_SIDE_MEDIA_QUERY).matches,
    // Server render and hydration use the stacked layout; it is also what a closed answer looks like.
    () => false
  );
}

interface ExerciseAnswerComparisonProps {
  files: CodeFile[];
  /** For URL submissions. */
  url: string | null;
  previewSource: SubmissionPreviewSource;
  /** null hides the model answer (none set, or the learner is retrying). */
  referenceAnswer: string | null;
}

function ColumnHeading({ children }: { children: ReactNode }) {
  return <h3 className="mb-3 text-lg font-semibold">{children}</h3>;
}

function OpenAnswerButton({
  buttonRef,
  controls,
  onOpen,
}: {
  buttonRef: Ref<HTMLButtonElement>;
  controls: string;
  onOpen: () => void;
}) {
  return (
    <Button
      ref={buttonRef}
      type="button"
      variant="outline"
      size="sm"
      aria-expanded={false}
      aria-controls={controls}
      className="border-primary/50 text-primary hover:text-primary"
      onClick={onOpen}
    >
      <BookOpenCheck className="h-4 w-4" />
      模範回答を見る
    </Button>
  );
}

function CloseAnswerButton({
  buttonRef,
  onClose,
}: {
  buttonRef: Ref<HTMLButtonElement>;
  onClose: () => void;
}) {
  return (
    <Button
      ref={buttonRef}
      type="button"
      variant="ghost"
      size="sm"
      aria-label="模範回答を閉じる"
      onClick={onClose}
    >
      <X className="h-4 w-4" />
      閉じる
    </Button>
  );
}

function ReferenceLabel({ filename }: { filename: string }) {
  return (
    // Same height as SubmissionFileLabel (which may hold a language badge) so the code blocks line up.
    <div className="mb-1 flex min-h-5 min-w-0 items-center text-xs font-medium text-muted-foreground">
      <span className="min-w-0 break-all font-mono">{filename}</span>
    </div>
  );
}

export function ExerciseAnswerComparison({
  files,
  url,
  previewSource,
  referenceAnswer,
}: ExerciseAnswerComparisonProps) {
  const [open, setOpen] = useState(false);
  const isWide = useIsWideScreen();
  const answerId = useId();
  const headingOpenRef = useRef<HTMLButtonElement>(null);
  const bottomOpenRef = useRef<HTMLButtonElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  // Opening and closing remove the button that had focus; without moving it, focus falls back to
  // body and the next Tab starts again from the sidebar.
  const pendingFocus = useRef<"opener" | "close" | null>(null);

  useEffect(() => {
    const target = pendingFocus.current;
    if (!target) {
      return;
    }
    pendingFocus.current = null;
    if (target === "close") {
      closeButtonRef.current?.focus();
      return;
    }
    // Only one of the two open buttons is displayed at a time (by CSS), and focusing a
    // display:none element does nothing.
    (isWide ? headingOpenRef : bottomOpenRef).current?.focus();
  });

  const openAnswer = () => {
    pendingFocus.current = "close";
    setOpen(true);
  };
  const closeAnswer = () => {
    pendingFocus.current = "opener";
    setOpen(false);
  };

  const sideBySide = Boolean(referenceAnswer) && open && isWide;
  const display = url === null ? resolveSubmissionPreviewDisplay(files, previewSource) : null;
  const hasPreview = Boolean(display && (display.preview || display.console));

  let main: ReactNode;
  if (!referenceAnswer || !sideBySide) {
    main = (
      <div className={hasPreview ? "mb-3" : "mb-6"}>
        {referenceAnswer && !open ? (
          // On wide screens the answer opens in a column to the right of the submission, so the
          // button sits where that column will be; the close button then takes the same spot.
          // It is the only open button there: a second one below the code confused learners.
          <div className="mb-3 flex items-center justify-between gap-2">
            <h3 className="text-lg font-semibold">提出内容</h3>
            <div className={cn(WIDE_ONLY, "items-center gap-3")}>
              <p className="text-xs text-muted-foreground">{OPEN_HINT}</p>
              <OpenAnswerButton
                buttonRef={headingOpenRef}
                controls={answerId}
                onOpen={openAnswer}
              />
            </div>
          </div>
        ) : (
          <ColumnHeading>提出内容</ColumnHeading>
        )}
        {url !== null ? (
          <p className="text-sm text-muted-foreground break-all">{url}</p>
        ) : (
          <SubmissionCodeBlock
            files={files}
            previewSource={previewSource}
            preClassName={cn(PRE_BASE, "overflow-x-auto")}
            showPreviewPanel={false}
          />
        )}
      </div>
    );
  } else {
    const rows = url === null ? pairSubmissionWithReference(files, referenceAnswer) : null;
    const rowDiffs = rows?.map((row) =>
      row.submission && row.reference?.content && isLineDiffTarget(row.submission)
        ? diffChangedLines(row.submission.content, row.reference.content)
        : null
    );
    // Several files against one whole answer would mark nearly every line, so only a lone file.
    const wholeDiff =
      !rows && url === null && files.length === 1 && isLineDiffTarget(files[0])
        ? diffChangedLines(files[0].content, referenceAnswer)
        : null;
    const hasMarks = [...(rowDiffs ?? []), wholeDiff].some(
      (diff) => diff && (diff.submission.includes(true) || diff.reference.includes(true))
    );
    main = (
      <section
        id={answerId}
        className={hasPreview ? "mb-4" : "mb-6"}
        aria-label="提出内容と模範回答の比較"
      >
        <div className="grid grid-cols-2 gap-4">
          <ColumnHeading>提出内容</ColumnHeading>
          <div className="flex items-start justify-between gap-2">
            <ColumnHeading>模範回答</ColumnHeading>
            <CloseAnswerButton buttonRef={closeButtonRef} onClose={closeAnswer} />
          </div>
          {rows ? (
            <ComparisonRows rows={rows} diffs={rowDiffs ?? []} />
          ) : url !== null ? (
            <>
              <div className="min-w-0">
                <p className="text-sm text-muted-foreground break-all">{url}</p>
              </div>
              <div className="min-w-0">
                <pre className={PRE_WRAP}>{referenceAnswer}</pre>
              </div>
            </>
          ) : (
            <WholeAnswerRow files={files} referenceAnswer={referenceAnswer} diff={wholeDiff} />
          )}
          {hasMarks && (
            // Lines can differ in a correct answer (another valid way to write it), so the colour
            // must not read as "wrong". Placed under the code it explains, not under the headings.
            <p className="col-span-2 -mt-1 text-xs text-muted-foreground">
              <span
                aria-hidden="true"
                className={cn("mr-1.5 inline-block h-3 w-3 rounded-sm align-middle", MARK_CLASS)}
              />
              色の付いた行は、模範回答と違うところです。違っていても正解のことがあります。
            </p>
          )}
        </div>
      </section>
    );
  }

  // Fixed slots (main, preview, answer) so switching layouts never remounts the preview: it would
  // collapse the learner's open result and clear the console output.
  return (
    <>
      {main}
      <div className={hasPreview ? "mb-6" : undefined}>
        {display && hasPreview && (
          <HtmlPreviewNoSSR
            files={files}
            collapsible
            showPreviewFrame={display.preview}
            showConsolePanel={display.console}
            previewBaseHtml={previewSource.previewBaseHtml}
          />
        )}
      </div>
      {referenceAnswer && !sideBySide ? (
        // Closed by default: some learners want to think it through before seeing the answer,
        // so it opens only on request. The open state is shared with the side-by-side layout.
        // Below 1280px the answer opens here, so the open button sits here instead of the heading.
        <div className={cn("mb-6", !open && "xl:mb-0")}>
          {!open && (
            <div className="flex flex-col items-start gap-1.5 xl:hidden">
              <OpenAnswerButton buttonRef={bottomOpenRef} controls={answerId} onOpen={openAnswer} />
              <p className="text-xs text-muted-foreground">{OPEN_HINT}</p>
            </div>
          )}
          <section
            id={answerId}
            hidden={!open}
            aria-label="模範回答"
            className="rounded-lg border border-border"
          >
            <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-2">
              <h3 className="text-lg font-semibold">模範回答</h3>
              <CloseAnswerButton buttonRef={closeButtonRef} onClose={closeAnswer} />
            </div>
            <div className="px-4 py-3">
              <StackedReferenceAnswer referenceAnswer={referenceAnswer} files={files} />
            </div>
          </section>
        </div>
      ) : null}
    </>
  );
}

// Free text from the admin textarea. pre-wrap keeps a long sentence on the card. Submission code
// omits it so a line scrolls inside pre.
const STACKED_REFERENCE_PRE = cn(PRE_BASE, "max-w-full overflow-x-auto whitespace-pre-wrap");

function StackedReferenceAnswer({
  referenceAnswer,
  files,
}: {
  referenceAnswer: string;
  files: CodeFile[];
}) {
  // Split per 【filename】 so a multi-file answer reads like the submission above it, file by file.
  // Only when a heading names a submitted file: answers also use 【…】 lines as plain text markers
  // (e.g. 【メモ】), and splitting those would drop the marker text from the answer.
  const sections = splitReferenceAnswerByFile(referenceAnswer);
  const names = new Set(files.map((file) => file.filename.trim()).filter(Boolean));
  if (!sections?.some((section) => section.filename !== null && names.has(section.filename))) {
    return <pre className={STACKED_REFERENCE_PRE}>{referenceAnswer}</pre>;
  }
  return (
    <div className="min-w-0 space-y-3">
      {sections.map((section, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: sections are derived once from fixed props
        <div key={index} className="min-w-0">
          {section.filename && <ReferenceLabel filename={section.filename} />}
          {section.content && <pre className={STACKED_REFERENCE_PRE}>{section.content}</pre>}
        </div>
      ))}
    </div>
  );
}

/** Keeps a label row as tall as the other side's label, so both code blocks start level. */
function LabelSpacer() {
  return <div aria-hidden="true" className="mb-1 min-h-5" />;
}

/**
 * Two cells for labels, then two for code, in one subgrid row: the label cells share a row height,
 * so a wrapped long filename on one side does not push only that side's code down.
 */
const ROW_CLASS = "col-span-2 grid grid-cols-subgrid gap-y-0";

// Amber, not red/green: the marks show "different", not "wrong" or "right".
const MARK_CLASS = "bg-amber-200/60 dark:bg-amber-400/25";

/** Each line is its own block so a differing line can carry a background across the full width. */
function MarkedPre({ text, marks }: { text: string; marks: boolean[] | null }) {
  if (!marks?.includes(true)) {
    return <pre className={PRE_WRAP}>{text}</pre>;
  }
  const lines = text.split("\n");
  return (
    <pre className={PRE_WRAP}>
      {lines.map((line, index) => (
        // The "\n" stays inside each span: copy turns block boundaries into a single line break,
        // so without it every blank line would vanish from pasted code. A trailing newline inside a
        // block adds no extra line; min-h-lh keeps an empty line one line tall.
        // biome-ignore lint/suspicious/noArrayIndexKey: lines are derived once from fixed text
        <span key={index} className={cn("-mx-4 block min-h-lh px-4", marks[index] && MARK_CLASS)}>
          {index < lines.length - 1 ? `${line}\n` : line}
        </span>
      ))}
    </pre>
  );
}

function WholeAnswerRow({
  files,
  referenceAnswer,
  diff,
}: {
  files: CodeFile[];
  referenceAnswer: string;
  diff: ChangedLines | null;
}) {
  // A lone unnamed file has no label in SubmissionCodeBlock either.
  const showLabels = !(files.length === 1 && !files[0].filename);
  return (
    <div className={ROW_CLASS}>
      <div className="min-w-0">
        {showLabels && files[0] && <SubmissionFileLabel file={files[0]} index={0} />}
      </div>
      <div className="min-w-0">{showLabels && <LabelSpacer />}</div>
      <div className="min-w-0 space-y-3">
        {files.map((file, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: read-only list, filename may repeat
          <div key={`${index}-${file.filename}`} className="min-w-0">
            {showLabels && index > 0 && <SubmissionFileLabel file={file} index={index} />}
            <MarkedPre
              text={file.content}
              marks={index === 0 ? (diff?.submission ?? null) : null}
            />
          </div>
        ))}
      </div>
      <div className="min-w-0">
        <MarkedPre text={referenceAnswer} marks={diff?.reference ?? null} />
      </div>
    </div>
  );
}

function ComparisonRows({
  rows,
  diffs,
}: {
  rows: ComparisonRow[];
  diffs: (ChangedLines | null)[];
}) {
  return rows.map((row, rowIndex) => {
    const diff = diffs[rowIndex] ?? null;
    const submission = row.submission && row.submissionIndex !== null ? row.submission : null;
    const referenceName = row.reference?.filename ?? null;
    const hasLabel = Boolean(submission) || Boolean(referenceName);
    return (
      // Each file pair is one grid row, so a file and its answer start at the same height.
      // biome-ignore lint/suspicious/noArrayIndexKey: rows are derived once from fixed props
      <div key={rowIndex} className={ROW_CLASS}>
        <div className="min-w-0">
          {submission && row.submissionIndex !== null ? (
            <SubmissionFileLabel file={submission} index={row.submissionIndex} />
          ) : (
            hasLabel && <LabelSpacer />
          )}
        </div>
        <div className="min-w-0">
          {referenceName ? (
            <ReferenceLabel filename={referenceName} />
          ) : (
            hasLabel && <LabelSpacer />
          )}
        </div>
        <div className="min-w-0">
          {submission && <MarkedPre text={submission.content} marks={diff?.submission ?? null} />}
        </div>
        <div className="min-w-0">
          {row.reference?.content && (
            <MarkedPre text={row.reference.content} marks={diff?.reference ?? null} />
          )}
        </div>
      </div>
    );
  });
}
