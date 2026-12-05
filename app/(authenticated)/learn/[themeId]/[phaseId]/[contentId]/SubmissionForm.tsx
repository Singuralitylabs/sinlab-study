"use client";

import { Code, Link as LinkIcon, Loader2, RotateCcw, Send } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { AIReviewDisplayNoSSR } from "@/app/components/AIReviewDisplayNoSSR";
import {
  type CodeLanguage,
  DEFAULT_FILENAME_BY_LANGUAGE,
} from "@/app/components/code-editor-utils";
import { HtmlPreviewNoSSR } from "@/app/components/HtmlPreviewNoSSR";
import { LockedCodeFilesEditor } from "@/app/components/LockedCodeFilesEditor";
import { ThemeCompletionDialog } from "@/app/components/ThemeCompletionDialog";
import { CONTENT_PROSE_WIDTH_CLASS } from "@/app/constants/content-layout";
import { buildReviewNotice } from "@/app/lib/ai-review-response";
import {
  parseThemeCompletionNotice,
  type ThemeCompletionNotice,
} from "@/app/lib/certificate-eligibility";
import type { CodeFileInput } from "@/app/lib/code-file-inputs";
import { resolvePreviewDisplay } from "@/app/lib/html-preview";
import {
  blocksUneditedStarter,
  buildLockedSubmissionFiles,
  isLockedSubmissionReady,
  layoutOmitsEmptyFiles,
  resolveSubmissionFileSlots,
  restoreFilesFromPreviousSubmission,
} from "@/app/lib/submission-file-slots";
import { getSubmissionCodeFiles } from "@/app/lib/submission-files";
import type { AIReviewListItem, CodeFile, Json, SubmissionType } from "@/app/types";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

interface SubmissionFormProps {
  contentId: number;
  allowedSubmissionTypes: "code" | "url" | "both";
  codeLanguage: CodeLanguage;
  starterFiles?: CodeFile[] | null;
  submissionFileSlots?: Json | null;
  /** NULL follows the file layout. The learner's editor language is not consulted. */
  showPreview?: boolean | null;
  showConsole?: boolean | null;
  /** CSS-only preview scaffold from the exercise (#351). */
  previewBaseHtml?: string | null;
  /** Id of the completed review the page already renders for this submission. */
  persistedReviewId: number | null;
  /** A failed review of the latest submission, shown with a retry on load (#482). */
  failedReview?: { submissionId: number; errorMessage: string | null } | null;
  /** When true, partial/unmet rows show review-list cues (learners only). */
  showReviewListNotes?: boolean;
  /**
   * When false, hide the editor/submit controls but keep this component mounted so an in-flight
   * client AI review after submit survives router.refresh() (#406).
   */
  showEditor?: boolean;
  /**
   * When retry starts, drop client-held review/message so they do not reappear under the editor
   * after persistedReviewId becomes null (#406 review).
   */
  isRetrying?: boolean;
  /** The last submitted code. A retry starts from it instead of the starter code. */
  previousFiles?: CodeFile[] | null;
}

function buildFailedReview(errorMessage: string): AIReviewListItem {
  return {
    id: 0,
    status: "failed",
    review_content: null,
    overall_score: null,
    review_json: null,
    score_kind: "legacy",
    rubric_version: null,
    passed: null,
    error_message: errorMessage,
    reviewed_at: null,
  };
}

export function SubmissionForm({
  contentId,
  allowedSubmissionTypes,
  codeLanguage,
  starterFiles = null,
  submissionFileSlots = null,
  showPreview = null,
  showConsole = null,
  previewBaseHtml = null,
  persistedReviewId,
  failedReview = null,
  showReviewListNotes = false,
  showEditor = true,
  isRetrying = false,
  previousFiles = null,
}: SubmissionFormProps) {
  const router = useRouter();
  const [submissionType, setSubmissionType] = useState<SubmissionType>(
    allowedSubmissionTypes === "url" ? "url" : "code"
  );
  // Snapshot at mount so "unchanged starter" checks survive later prop refreshes.
  const [starterSnapshot] = useState<CodeFile[] | null>(() =>
    starterFiles && starterFiles.length > 0 ? starterFiles : null
  );
  const [initialFiles] = useState<CodeFileInput[]>(() =>
    buildLockedSubmissionFiles({
      submissionFileSlots,
      starterFiles: starterSnapshot,
      codeLanguage,
    })
  );
  const [codeFiles, setCodeFiles] = useState<CodeFileInput[]>(() =>
    initialFiles.map((file) => ({ ...file }))
  );
  const [url, setUrl] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [message, setMessage] = useState<{
    type: "success" | "error" | "info";
    text: string;
  } | null>(null);
  const [aiReview, setAiReview] = useState<AIReviewListItem | null>(() =>
    failedReview
      ? buildFailedReview(failedReview.errorMessage ?? "AIレビューが失敗しました。")
      : null
  );
  const [isReviewLoading, setIsReviewLoading] = useState(false);
  const [lastSubmissionId, setLastSubmissionId] = useState<number | null>(
    failedReview?.submissionId ?? null
  );
  const [themeNotice, setThemeNotice] = useState<ThemeCompletionNotice | null>(null);
  // The stored submission, not the editor state: the server may drop empty files or store a
  // single file without its name, and annotations point at what was reviewed.
  const [reviewedFiles, setReviewedFiles] = useState<CodeFile[] | null>(null);

  // A boolean, not the slots JSON: that prop is a new object after every router.refresh() and
  // would rerun the effect below, overwriting edits made during the retry.
  const omitsEmptyFilesForRetry = layoutOmitsEmptyFiles(submissionFileSlots, initialFiles.length);
  // Read through a ref so a refreshed prop does not rerun the effect and overwrite edits in progress.
  const previousFilesRef = useRef(previousFiles);
  previousFilesRef.current = previousFiles;

  useEffect(() => {
    if (!isRetrying) return;
    if (previousFilesRef.current && previousFilesRef.current.length > 0) {
      setCodeFiles(
        restoreFilesFromPreviousSubmission(initialFiles, previousFilesRef.current, {
          emptyUnmatched: omitsEmptyFilesForRetry,
          defaultFilename: DEFAULT_FILENAME_BY_LANGUAGE[codeLanguage],
        })
      );
    }
    setAiReview(null);
    setMessage(null);
    setIsReviewLoading(false);
    setLastSubmissionId(null);
  }, [isRetrying, initialFiles, omitsEmptyFilesForRetry, codeLanguage]);

  const hasStarter = Boolean(starterSnapshot?.some((file) => file.content.trim().length > 0));
  const unchangedFromStarter = blocksUneditedStarter({
    files: codeFiles,
    submissionFileSlots,
    starterFiles: starterSnapshot,
  });
  // The admin layout decides. Changing a file's text does not turn the frame on or off.
  const previewDisplay = resolvePreviewDisplay({
    files: resolveSubmissionFileSlots({
      submissionFileSlots,
      starterFiles: starterSnapshot,
      codeLanguage,
    }),
    showPreview,
    showConsole,
    previewBaseHtml,
  });
  const showRunner =
    submissionType === "code" && (previewDisplay.preview || previewDisplay.console);

  const resetToStarter = () => {
    setCodeFiles(initialFiles.map((file) => ({ ...file })));
  };

  const handleResetToStarter = () => {
    const message = hasStarter
      ? "編集中のコードを破棄して、初期コードに戻しますか？"
      : "編集中のコードを破棄して、最初からやり直しますか？";
    if (!confirm(message)) {
      return;
    }
    resetToStarter();
  };

  const requestAIReview = async (
    submissionId: number,
    options: { submissionJustSaved: boolean }
  ) => {
    setIsReviewLoading(true);
    try {
      const response = await fetch("/api/ai-review", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ submissionId }),
      });

      const data = await response.json().catch(() => null);
      const isNoticeStatus = [202, 409, 429].includes(response.status);
      const notice = isNoticeStatus ? buildReviewNotice(response.status, data, options) : null;
      if (notice) {
        setMessage(notice);
        const reason = (data as { reason?: unknown } | null)?.reason;
        // A failed card left on screen hides a review the server already finished.
        const finishedElsewhere = response.status === 409 || reason === "submission_reviewed";
        if (finishedElsewhere) {
          setAiReview(null);
        }
        if (response.status === 202 || finishedElsewhere) {
          router.refresh();
        }
      } else if (response.ok && data?.review) {
        setAiReview({
          id: data.review.id,
          status: data.review.status,
          review_content: data.review.review_content,
          overall_score: data.review.overall_score,
          review_json: data.review.review_json ?? null,
          score_kind: data.review.score_kind ?? "legacy",
          rubric_version: data.review.rubric_version ?? null,
          passed: data.review.passed ?? null,
          error_message: null,
          reviewed_at: new Date().toISOString(),
        });
        setMessage({ type: "success", text: "提出が完了しました。AIレビューが生成されました。" });
        setThemeNotice(parseThemeCompletionNotice(data.themeCompletion));
        router.refresh();
      } else {
        const errorMsg = data?.error || "AIレビューの生成に失敗しました";
        setMessage({ type: "error", text: errorMsg });
        setAiReview(buildFailedReview(errorMsg));
      }
    } catch {
      const errorMsg = "ネットワークエラーが発生しました。再試行してください。";
      setMessage({ type: "error", text: errorMsg });
      setAiReview(buildFailedReview(errorMsg));
    } finally {
      setIsReviewLoading(false);
    }
  };

  // refresh keeps this card, so the page and the form would show the same completed row.
  const pageShowsThisReview =
    aiReview?.status === "completed" &&
    persistedReviewId != null &&
    aiReview.id === persistedReviewId;

  const handleSubmit = async (e: React.SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    setIsLoading(true);
    setMessage(null);
    setAiReview(null);
    setReviewedFiles(null);
    // Clear so a later notice remounts / reopens instead of staying dismissed.
    setThemeNotice(null);

    try {
      const response = await fetch("/api/submissions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          contentId,
          submissionType,
          codeFiles:
            submissionType === "code"
              ? codeFiles.map(({ filename, language, content }) => ({
                  filename,
                  language,
                  content,
                }))
              : null,
          url: submissionType === "url" ? url : null,
        }),
      });

      if (response.ok) {
        const data = await response.json();
        setMessage({ type: "success", text: "提出が完了しました。AIレビューを生成中..." });
        resetToStarter();
        setUrl("");

        const submissionId = data.submission.id;
        setLastSubmissionId(submissionId);
        setReviewedFiles(
          data.submission.submission_type === "code"
            ? getSubmissionCodeFiles(data.submission)
            : null
        );
        requestAIReview(submissionId, { submissionJustSaved: true });
        router.refresh();
      } else {
        const data = await response.json();
        setMessage({ type: "error", text: data.error || "提出に失敗しました" });
      }
    } catch (error) {
      console.error("提出エラー:", error);
      setMessage({ type: "error", text: "提出に失敗しました" });
    } finally {
      setIsLoading(false);
    }
  };

  const isCodeValid = isLockedSubmissionReady({
    files: codeFiles,
    submissionFileSlots,
    starterFiles: starterSnapshot,
  });
  const omitsEmptyFiles = layoutOmitsEmptyFiles(submissionFileSlots, codeFiles.length);

  const isValid =
    (submissionType === "code" && isCodeValid) ||
    (submissionType === "url" && url.trim().length > 0);

  return (
    <div className="space-y-4">
      {themeNotice && (
        <ThemeCompletionDialog
          key={`${themeNotice.themeId}-${themeNotice.certificateId}-${themeNotice.remaining.unsubmittedExercises}-${themeNotice.remaining.exercisesNeedingRetry}-${themeNotice.blockedByMissingName}`}
          notice={themeNotice}
        />
      )}
      {showEditor && (
        <form onSubmit={handleSubmit} className="space-y-4">
          {allowedSubmissionTypes === "both" && (
            <div className="flex gap-4">
              <button
                type="button"
                onClick={() => setSubmissionType("code")}
                className={`flex-1 p-3 rounded-lg border-2 transition-colors ${
                  submissionType === "code"
                    ? "border-primary bg-primary/5"
                    : "border-border hover:border-muted-foreground"
                }`}
              >
                <Code className="h-5 w-5 mx-auto mb-1" />
                <span className="text-sm">コードで提出</span>
              </button>
              <button
                type="button"
                onClick={() => setSubmissionType("url")}
                className={`flex-1 p-3 rounded-lg border-2 transition-colors ${
                  submissionType === "url"
                    ? "border-primary bg-primary/5"
                    : "border-border hover:border-muted-foreground"
                }`}
              >
                <LinkIcon className="h-5 w-5 mx-auto mb-1" />
                <span className="text-sm">URLで提出</span>
              </button>
            </div>
          )}

          {submissionType === "code" ? (
            <div className="space-y-3">
              <LockedCodeFilesEditor files={codeFiles} onChange={setCodeFiles} />
              {(hasStarter || (isRetrying && previousFiles && previousFiles.length > 0)) && (
                <Button type="button" variant="outline" size="sm" onClick={handleResetToStarter}>
                  <RotateCcw className="h-4 w-4" />
                  {hasStarter ? "初期コードに戻す" : "最初からやり直す"}
                </Button>
              )}
              {unchangedFromStarter && (
                <p className="text-xs text-muted-foreground">初期コードから変更してください</p>
              )}
              {omitsEmptyFiles && codeFiles.some((file) => file.content.trim().length === 0) && (
                <p className="text-xs text-muted-foreground">
                  内容が空のファイルは提出に含めません。
                </p>
              )}
              {showRunner && (
                <HtmlPreviewNoSSR
                  files={codeFiles.map(({ filename, language, content }) => ({
                    filename,
                    language,
                    content,
                  }))}
                  showPreviewFrame={previewDisplay.preview}
                  showConsolePanel={previewDisplay.console}
                  previewBaseHtml={previewBaseHtml}
                />
              )}
            </div>
          ) : (
            <div className="space-y-2">
              <Label htmlFor="url">URL</Label>
              <Input
                type="url"
                id="url"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://..."
              />
            </div>
          )}

          <Button type="submit" disabled={!isValid || isLoading} className="w-full">
            {isLoading ? (
              <Loader2 className="h-5 w-5 animate-spin" />
            ) : (
              <>
                <Send className="h-5 w-5" />
                提出する
              </>
            )}
          </Button>
        </form>
      )}

      {/* Show submit/review messages even while retrying; only the stale ones are cleared in the
          isRetrying effect. Hiding all messages here would swallow submit errors during retry. */}
      {message && (
        <Alert variant={message.type === "error" ? "destructive" : "default"}>
          <AlertDescription className={message.type === "success" ? "text-success" : ""}>
            {message.text}
          </AlertDescription>
        </Alert>
      )}

      {/* The wrapper only exists with something to show: an empty div would still take a
          space-y gap under the form. */}
      {!isRetrying && !pageShowsThisReview && (aiReview || isReviewLoading) && (
        // Same width as the review the page draws after refresh, so the card does not jump.
        <div className={CONTENT_PROSE_WIDTH_CLASS}>
          <AIReviewDisplayNoSSR
            review={aiReview}
            isLoading={isReviewLoading}
            defaultExpanded={true}
            contentId={showReviewListNotes ? contentId : undefined}
            codeFiles={reviewedFiles}
            onRetry={
              lastSubmissionId && aiReview?.status === "failed"
                ? () => {
                    requestAIReview(lastSubmissionId, { submissionJustSaved: false });
                  }
                : undefined
            }
          />
        </div>
      )}
    </div>
  );
}
