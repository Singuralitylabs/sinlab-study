import { isExerciseRetryInProgress } from "@/app/lib/exercise-retry";
import { asReviewJson } from "@/app/lib/grading";
import type { ReviewListDetail } from "@/app/lib/review-list-detail";
import { resolveMarkdownStorageUrls } from "@/app/lib/storage-url";
import { getSubmissionCodeFiles, withFallbackLanguage } from "@/app/lib/submission-files";
import type { Json } from "@/app/types";
import {
  fetchExerciseReferenceAnswer,
  fetchUserProgressByContentId,
  fetchVisibleContentForReviewList,
} from "./learning-server";
import type { createServerSupabaseClient } from "./supabase-server";

type SessionClient = Awaited<ReturnType<typeof createServerSupabaseClient>>;

type FlaggedSubmissionRow = {
  submission_type: string;
  code_content: string | null;
  code_files: Json | null;
  url: string | null;
};

/**
 * The learner's own completed review and the submission it graded. The user_id / content_id
 * filters sit on top of RLS so a review id from another learner or content returns nothing.
 */
async function fetchFlagged(
  supabase: SessionClient,
  userId: number,
  contentId: number,
  reviewId: number,
  requirementKey: string,
  codeLanguage: string
): Promise<ReviewListDetail["flagged"]> {
  const { data, error } = await supabase
    .from("ai_reviews")
    .select(
      "review_json, submission:submissions!inner(user_id, content_id, submission_type, code_content, code_files, url)"
    )
    .eq("id", reviewId)
    .eq("status", "completed")
    .eq("submission.user_id", userId)
    .eq("submission.content_id", contentId)
    .maybeSingle();

  if (error) {
    console.error("復習リストの指摘の取得エラー:", error.message);
    return null;
  }
  if (!data) {
    return null;
  }

  const requirement = asReviewJson(data.review_json)?.requirements.find(
    (candidate) => candidate.key === requirementKey
  );
  if (!requirement) {
    return null;
  }

  const submission = data.submission as unknown as FlaggedSubmissionRow | null;
  return {
    requirementName: requirement.name ?? requirement.key,
    status: requirement.status,
    comment: requirement.comment,
    submission: !submission
      ? null
      : submission.submission_type === "url"
        ? submission.url
          ? { type: "url", url: submission.url }
          : null
        : {
            type: "code",
            files: withFallbackLanguage(getSubmissionCodeFiles(submission), codeLanguage),
          },
  };
}

/** Newest submitted_at of the learner's own submissions for the content (session client). */
async function fetchLatestSubmittedAt(
  supabase: SessionClient,
  userId: number,
  contentId: number
): Promise<string | null> {
  const { data, error } = await supabase
    .from("submissions")
    .select("submitted_at")
    .eq("user_id", userId)
    .eq("content_id", contentId)
    .order("submitted_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) {
    console.error("最新提出時刻の取得エラー:", error.message);
    return null;
  }
  return data?.submitted_at ?? null;
}

/**
 * Null = the learner cannot see the content (the route answers 403). Everything is read with the
 * session client; the model answer only through its RPC, and not while the learner is retrying
 * (the content page hides it then too).
 */
export async function buildReviewListDetail(
  supabase: SessionClient,
  userId: number,
  contentId: number,
  item: { reviewId: number; requirementKey: string } | null
): Promise<ReviewListDetail | null> {
  const content = await fetchVisibleContentForReviewList(supabase, contentId);
  if (!content) {
    return null;
  }

  const isExercise = content.content_type === "exercise";
  const body =
    content.content_type === "text" || content.content_type === "slide"
      ? content.text_content
        ? resolveMarkdownStorageUrls(content.text_content)
        : null
      : isExercise
        ? content.exercise_instructions
        : null;

  if (!isExercise || !item) {
    return {
      contentType: content.content_type,
      body,
      flagged: null,
      referenceAnswer: null,
      referenceAnswerHiddenForRetry: false,
    };
  }

  const [flagged, { data: referenceAnswer }, progress, latestSubmittedAt] = await Promise.all([
    fetchFlagged(
      supabase,
      userId,
      contentId,
      item.reviewId,
      item.requirementKey,
      content.code_language
    ),
    fetchExerciseReferenceAnswer(contentId),
    fetchUserProgressByContentId(userId, contentId),
    fetchLatestSubmittedAt(supabase, userId, contentId),
  ]);
  const retrying = isExerciseRetryInProgress({
    latestSubmittedAt,
    retryStartedAt: progress.retryStartedAt,
  });

  return {
    contentType: content.content_type,
    body,
    flagged,
    referenceAnswer: retrying ? null : referenceAnswer,
    referenceAnswerHiddenForRetry: retrying && referenceAnswer !== null,
  };
}
