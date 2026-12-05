import type { CodeFile, ContentType, RequirementStatus } from "@/app/types";

/** What the review list shows when an item is opened in place (#624). */
export type ReviewListDetail = {
  contentType: ContentType;
  /**
   * Markdown shown in place: the article or the slide's explanation, or the exercise instructions.
   * Null when the content has nothing to read here (video, quiz, a slide without an explanation).
   */
  body: string | null;
  /** The flagged requirement and the submission it was flagged on. Only for an AI review item. */
  flagged: {
    requirementName: string;
    status: RequirementStatus;
    comment: string;
    submission: { type: "code"; files: CodeFile[] } | { type: "url"; url: string } | null;
  } | null;
  /** Only what get_exercise_reference_answer returns, and never while the learner is retrying. */
  referenceAnswer: string | null;
  /** The answer exists for this learner but is held back until they submit again. */
  referenceAnswerHiddenForRetry: boolean;
};

/**
 * Contents the list can open in place. Video, the slide PDF and quizzes stay links: opening them
 * here would add more signed-URL issuing and quiz handling outside the content page.
 */
export function canOpenInPlace(contentType: ContentType | undefined): boolean {
  return contentType === "text" || contentType === "exercise" || contentType === "slide";
}

/** Button label for a memo / saved answer: says what opens. */
export function inPlaceLabel(contentType: ContentType | undefined): string {
  if (contentType === "exercise") return "課題文をここで見る";
  if (contentType === "slide") return "スライドの解説をここで読む";
  return "記事をここで読む";
}

export function reviewListDetailUrl(params: {
  contentId: number;
  reviewId?: number;
  requirementKey?: string;
}): string {
  const search = new URLSearchParams({ contentId: String(params.contentId) });
  if (params.reviewId !== undefined && params.requirementKey !== undefined) {
    search.set("reviewId", String(params.reviewId));
    search.set("key", params.requirementKey);
  }
  return `/api/review-list/detail?${search.toString()}`;
}
