import { Bot, Lock } from "lucide-react";
import { notFound } from "next/navigation";
import { AIReviewDisplayNoSSR } from "@/app/components/AIReviewDisplayNoSSR";
import { AppendixBadge } from "@/app/components/AppendixBadge";
import { AiChatPanel } from "@/app/components/ai-chat/AiChatPanel";
import type { CodeLanguage } from "@/app/components/code-editor-utils";
import { ExerciseHint } from "@/app/components/ExerciseHint";
import {
  ContentLearnerNotes,
  LearnerNoteAddButton,
} from "@/app/components/learner-notes/ContentLearnerNotes";
import { MarkdownRenderer } from "@/app/components/MarkdownRenderer";
import { PageTitle } from "@/app/components/PageTitle";
import { SlideContent } from "@/app/components/SlideContent";
import { SubmissionCodeBlock } from "@/app/components/SubmissionCodeBlock";
import { UpgradeBenefitsList, UpgradeCta } from "@/app/components/TrialUpgradePrompt";
import { UnpublishedBadge } from "@/app/components/UnpublishedBadge";
import { VideoContent } from "@/app/components/VideoContent";
import { aiChatKindOf, isAiChatEnabled } from "@/app/constants/ai-chat";
import { ANALYTICS_EVENT, UPGRADE_CTA_SOURCE } from "@/app/constants/analytics";
import { isStripeEnabled } from "@/app/constants/stripe";
import { USER_STATUS } from "@/app/constants/user";
import { computeDailyTotalRemaining, computeRemainingReviews } from "@/app/lib/ai-review-limits";
import { parseStarterFiles } from "@/app/lib/code-file-inputs";
import { buildThemeContentOrder, resolveContentNavigation } from "@/app/lib/content-navigation";
import { isExerciseRetryInProgress } from "@/app/lib/exercise-retry";
import { resolveMarkdownStorageUrls } from "@/app/lib/storage-url";
import { getSubmissionCodeFiles, withFallbackLanguage } from "@/app/lib/submission-files";
import { getLockedContentFallbackOverview } from "@/app/lib/trial-upgrade";
import { parseVideoSource } from "@/app/lib/video-source";
import { trackServerEvent } from "@/app/services/analytics/track-server";
import {
  fetchCompletedAIReviewByContentId,
  fetchFailedAIReviewBySubmissionId,
} from "@/app/services/api/ai-review-server";
import { fetchCurrentAIReviewLimits } from "@/app/services/api/ai-review-settings-server";
import { fetchAIReviewUsage } from "@/app/services/api/ai-review-usage-server";
import {
  fetchContentById,
  fetchExerciseReferenceAnswer,
  fetchExerciseReviewPassState,
  fetchPhaseWithBreadcrumbById,
  fetchThemeNavigationIndex,
  fetchUserProgressByContentId,
  isContentFullyPublished,
  isContentLockedForUser,
  isPhaseHierarchyPublished,
} from "@/app/services/api/learning-server";
import { fetchQuizQuestions } from "@/app/services/api/quiz-server";
import {
  buildReviewItemQuestionForContent,
  fetchLearnerNotesForContent,
  fetchReviewNotesForContent,
  fetchSavedChatTurnsForContent,
} from "@/app/services/api/review-list-server";
import { createSlideSignedUrl } from "@/app/services/api/slides-server";
import { createStreamPlaybackForMember } from "@/app/services/api/stream-server";
import { fetchLatestSubmissionByContentId } from "@/app/services/api/submissions-server";
import { createServerSupabaseClient } from "@/app/services/api/supabase-server";
import { fetchUpgradePriceLabel } from "@/app/services/api/upgrade-price-server";
import { checkContentPermissions, isLearnerRole } from "@/app/services/auth/permissions";
import { getServerAuth } from "@/app/services/auth/server-auth";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { AIReviewLimitNotice } from "./AIReviewLimitNotice";
import { CompleteButton } from "./CompleteButton";
import { ExerciseCompletionStatus } from "./ExerciseCompletionStatus";
import { ExerciseRetryButton } from "./ExerciseRetryButton";
import { PrevNextNav } from "./PrevNextNav";
import { QuizForm } from "./QuizForm";
import { RecordContentView } from "./RecordContentView";
import { SubmissionForm } from "./SubmissionForm";

interface PageProps {
  params: Promise<{ themeId: string; phaseId: string; contentId: string }>;
  /** ask = requirement key (「シンラビに聞く」), followup = saved note id (「続けて聞く」). */
  searchParams?: Promise<{ ask?: string | string[]; followup?: string | string[] }>;
}

function firstParam(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default async function ContentPage({ params, searchParams }: PageProps) {
  const { themeId, phaseId, contentId } = await params;
  const query = (await searchParams) ?? {};
  const themeIdNum = Number.parseInt(themeId, 10);
  const phaseIdNum = Number.parseInt(phaseId, 10);
  const contentIdNum = Number.parseInt(contentId, 10);

  if (Number.isNaN(themeIdNum) || Number.isNaN(phaseIdNum) || Number.isNaN(contentIdNum)) {
    notFound();
  }

  const { userId, userStatus, userRole } = await getServerAuth();
  const showReviewListNotes = isLearnerRole(userRole);

  // Started before the other fetches so a slow Stripe call overlaps them instead of adding to them.
  // Never rejects (falls back internally), so an unawaited promise is safe.
  const stripeEnabled = isStripeEnabled();
  const priceLabelPromise =
    stripeEnabled && userStatus === USER_STATUS.TRIAL
      ? fetchUpgradePriceLabel()
      : Promise.resolve(null);
  // Started with the other first-wave fetches; never rejects (falls back to the code defaults).
  const limitsPromise = fetchCurrentAIReviewLimits();

  // Members/trial users fetch the summary via service_role; admin/maintainer use the normal client so
  // unpublished content is included. Progress needs only the IDs (RLS-scoped client), so it runs
  // in this first wave instead of waiting for content_type.
  const [{ data: navigation }, { data: content }, { isCompleted, retryStartedAt }] =
    await Promise.all([
      fetchThemeNavigationIndex(themeIdNum, phaseIdNum, userRole),
      fetchContentById(contentIdNum, userRole),
      userId
        ? fetchUserProgressByContentId(userId, contentIdNum)
        : Promise.resolve({ isCompleted: false, retryStartedAt: null }),
    ]);

  // The breadcrumb hierarchy comes from the content's embedded phase -> theme. Locked trial
  // content is hidden from the content query by RLS (content is null), so only then is the phase
  // fetched separately (the lock screen still needs its breadcrumbs).
  const phase = content
    ? content.phase
    : (await fetchPhaseWithBreadcrumbById(phaseIdNum, userRole)).data;

  // 404 when the URL's themeId doesn't match the phase's actual theme (keeps breadcrumbs and
  // prev/next links from pointing at wrong URLs).
  // The embedded phase has no is_deleted filter (fetchPhaseWithBreadcrumbById had), so a deleted
  // phase is rejected here for admin / maintainer too instead of showing up as a preview.
  if (!phase || phase.is_deleted || phase.id !== phaseIdNum || phase.theme_id !== themeIdNum) {
    notFound();
  }

  const phaseContentSummaries = navigation?.currentPhaseContents;
  const summary = phaseContentSummaries?.find((c) => c.id === contentIdNum);

  if (!summary) {
    notFound();
  }

  // For members/trial users, 404 before the lock check if any parent (phase/theme) is unpublished
  // or deleted. The summary goes through service_role and only sees the content row's
  // is_published, so rendering the lock screen first would leak titles/breadcrumbs under an
  // unpublished theme (#242).
  if (!checkContentPermissions(userRole) && !isPhaseHierarchyPublished(phase)) {
    notFound();
  }

  const phaseLocalContents = buildThemeContentOrder(
    [{ id: phase.id, name: phase.name, display_order: null }],
    phaseContentSummaries ?? []
  );
  const { prev, next, endFallback } = resolveContentNavigation(
    navigation?.orderedContents ?? [],
    contentIdNum,
    phaseLocalContents
  );

  const isLocked = isContentLockedForUser(userStatus, summary.is_open_to_trial);

  if (isLocked) {
    // No description lookup on purpose: RLS returns 0 rows for trial-locked content, so it could
    // never show, and widening the service_role allow-list would break the AGENTS.md invariant.
    // The counts reuse the navigation summaries, so no new service_role call is added.
    const priceLabel = await priceLabelPromise;
    const limits = await limitsPromise;
    const paidOnlyCount = navigation?.paidOnlyCount ?? 0;
    const paidOnlyExerciseCount = navigation?.paidOnlyExerciseCount ?? 0;

    trackServerEvent(ANALYTICS_EVENT.LOCKED_CONTENT_VIEWED, {
      content_type: summary.content_type,
    });

    return (
      <div className="max-w-4xl mx-auto">
        <PageTitle
          title={summary.title}
          breadcrumbs={[
            { label: "学習コンテンツ", href: "/learn" },
            { label: phase.theme?.name || "テーマ", href: `/learn/${themeIdNum}` },
            {
              label: phase.name || "フェーズ",
              href: `/learn/${themeIdNum}/${phaseIdNum}`,
            },
            { label: summary.title },
          ]}
          badge={
            <>
              <AppendixBadge isAppendix={phase.is_appendix} />
              <UnpublishedBadge isPublished={summary.is_published} />
            </>
          }
        />

        <Card className="mb-6">
          <CardContent className="py-8 space-y-6">
            <div className="text-center">
              <Lock className="h-12 w-12 mx-auto text-muted-foreground mb-4" />
              <p className="text-muted-foreground">
                このコンテンツは無料プランでは閲覧できません。
                <br />
                本登録後に閲覧・提出できるようになります。
              </p>
            </div>

            <div>
              <h2 className="text-sm font-semibold text-muted-foreground mb-2">概要</h2>
              <p className="text-sm">{getLockedContentFallbackOverview(summary.content_type)}</p>
            </div>

            {paidOnlyCount > 0 && (
              <p className="text-sm">
                このテーマには有料会員向けのコンテンツが{paidOnlyCount}件（うち演習
                {paidOnlyExerciseCount}件）あります
              </p>
            )}

            <div className="space-y-3">
              <h2 className="text-sm font-semibold text-muted-foreground">
                有料会員になると使えるもの
              </h2>
              <UpgradeBenefitsList limits={limits} />
              <UpgradeCta
                stripeEnabled={stripeEnabled}
                priceLabel={priceLabel}
                source={UPGRADE_CTA_SOURCE.LOCK_SCREEN}
              />
            </div>
          </CardContent>
        </Card>

        <PrevNextNav
          themeId={themeIdNum}
          phaseId={phaseIdNum}
          prev={prev}
          next={next}
          endFallback={endFallback}
        />
      </div>
    );
  }

  if (!content || content.phase_id !== phaseIdNum) {
    notFound();
  }

  // Even when the content row is published, an unpublished/deleted phase/theme makes it a
  // preview (badge, completion button/submission form availability); members/trial users get 404
  // (#216). They are already rejected by the guard before the lock check (#242), so this
  // re-verifies the same condition via the embedded content row as a second layer.
  const isFullyPublished = isContentFullyPublished(content);
  if (!isFullyPublished && !checkContentPermissions(userRole)) {
    notFound();
  }

  // Same gate as POST /api/ai-chat (aiChatKindOf): learners on published pages only (an
  // unpublished preview would always get 403 from isContentVisible()).
  const aiChatKind = aiChatKindOf(content);
  const showsAiChat =
    isAiChatEnabled() &&
    Boolean(userId) &&
    isFullyPublished &&
    aiChatKind !== null &&
    (userStatus === USER_STATUS.ACTIVE || userStatus === USER_STATUS.TRIAL);

  const showsAIReviewLimit =
    Boolean(userId) &&
    content.content_type === "exercise" &&
    isFullyPublished &&
    (userStatus === USER_STATUS.ACTIVE || userStatus === USER_STATUS.TRIAL);
  // Trial notice is a fixed message and does not read `remaining`, so the usage query is wasted.
  const countsAIReviewUsage = showsAIReviewLimit && userStatus === USER_STATUS.ACTIVE;

  // Issue the slide signed URL only after the lock check (isLocked) and the RLS-applied
  // fetchContentById() pass; locked or unpublished content (except admin/maintainer preview) never
  // gets here (#89). Runs in parallel with the progress fetches. The remaining-review count is
  // computed here on the server (the client never counts) and joins the same Promise.all because
  // it depends on none of the other fetches.
  const exerciseContent = content.content_type === "exercise";
  const videoSource = content.content_type === "video" ? parseVideoSource(content.video_url) : null;
  const videoStreamUid = videoSource?.kind === "stream" ? videoSource.uid : null;
  const limits = await limitsPromise;
  const [
    { data: existingReview, submissionId: reviewedSubmissionId },
    { data: latestSubmission },
    { data: referenceAnswer },
    slideSignedUrl,
    streamPlayback,
    { data: quizQuestions, error: quizError },
    aiReviewUsage,
    { data: reviewNotes },
    reviewPassState,
    { data: learnerNotes },
  ] = await Promise.all([
    userId && exerciseContent
      ? fetchCompletedAIReviewByContentId(userId, contentIdNum)
      : Promise.resolve({ data: null, submissionId: null }),
    // service_role read: only after the lock / publish checks above, and only for exercises.
    userId && exerciseContent
      ? fetchLatestSubmissionByContentId(userId, contentIdNum)
      : Promise.resolve({ data: null }),
    // The RPC returns the answer only to a caller who has submitted (or admin / maintainer), so
    // it is safe to ask without waiting for the submission lookup.
    userId && exerciseContent
      ? fetchExerciseReferenceAnswer(contentIdNum)
      : Promise.resolve({ data: null }),
    content.content_type === "slide" && content.pdf_url
      ? createSlideSignedUrl(content.pdf_url)
      : Promise.resolve(null),
    // Same gate as the slide URL: reached only after the lock / RLS visibility checks (#488).
    videoStreamUid ? createStreamPlaybackForMember(videoStreamUid) : null,
    content.content_type === "quiz"
      ? fetchQuizQuestions(contentIdNum)
      : Promise.resolve({ data: [], error: null }),
    countsAIReviewUsage && userId !== null
      ? createServerSupabaseClient().then((supabase) =>
          fetchAIReviewUsage(supabase, {
            userId,
            contentId: contentIdNum,
            includeDailyTotal: true,
          })
        )
      : Promise.resolve(null),
    showReviewListNotes && userId
      ? fetchReviewNotesForContent(userId, contentIdNum)
      : Promise.resolve({ data: [] }),
    // One RPC for requires / unachievable / has-pass (#502). Non-exercise skips.
    exerciseContent
      ? fetchExerciseReviewPassState(contentIdNum)
      : Promise.resolve({
          requiresPass: false,
          passUnachievable: false,
          hasPassingReview: false,
        }),
    showReviewListNotes && userId && isFullyPublished
      ? fetchLearnerNotesForContent(userId, contentIdNum)
      : Promise.resolve({ data: [] }),
  ]);
  const { requiresPass: requiresReviewPass, passUnachievable, hasPassingReview } = reviewPassState;
  // An uncompleted quiz gets no manual button: only an all-correct attempt completes it
  // (QuizForm, #567). It stays once completed so the learner can undo, and when the questions
  // could not be shown (load error, none registered) so the learner is not left unable to finish.
  const quizCompletesByAnswer =
    content.content_type === "quiz" && !isCompleted && !quizError && quizQuestions.length > 0;

  const memosByKey: Record<string, string | null> = {};
  if (showReviewListNotes) {
    for (const note of reviewNotes) {
      if (note.requirement_key !== null) {
        memosByKey[note.requirement_key] = note.memo;
      }
    }
  }
  const showsLearnerNotes = showReviewListNotes && userId !== null && isFullyPublished;

  // Only where the chat is shown and the learner has a review list to come from. Both are read
  // with the session client from the learner's own rows; the URL carries only a key or an id.
  const askKey = firstParam(query.ask);
  const followUpId = Number(firstParam(query.followup));
  const chatStartAllowed = showsAiChat && showReviewListNotes && userId !== null;
  const [chatInitialQuestion, chatInitialTurns] = await Promise.all([
    chatStartAllowed && aiChatKind === "exercise" && askKey
      ? buildReviewItemQuestionForContent(userId, contentIdNum, askKey)
      : null,
    chatStartAllowed && Number.isSafeInteger(followUpId) && followUpId > 0
      ? fetchSavedChatTurnsForContent(userId, contentIdNum, followUpId)
      : null,
  ]);

  // A failed lookup hides only the remaining count, not the notice.
  const aiReviewRemaining =
    showsAIReviewLimit && aiReviewUsage
      ? computeRemainingReviews({
          userStatus,
          contentReviews: aiReviewUsage.contentReviews,
          todayTotal: aiReviewUsage.todayTotal,
          now: new Date(),
          limits,
        })
      : null;

  const aiReviewDailyTotalRemaining =
    showsAIReviewLimit && aiReviewUsage
      ? computeDailyTotalRemaining(aiReviewUsage.todayTotal, limits)
      : null;

  // The completed-review query is the newest submission that has one, which can be older than
  // the latest submission. Showing it under the newer code would present the old score as this one.
  const reviewForLatestSubmission =
    existingReview && latestSubmission && reviewedSubmissionId === latestSubmission.id
      ? existingReview
      : null;

  // A failed review of the latest submission (e.g. an admin reopened it, #482) has no completed
  // review to show, so without this the learner would see nothing and have no way to run it again.
  const failedReviewForLatest =
    userId && latestSubmission && !reviewForLatestSubmission
      ? await fetchFailedAIReviewBySubmissionId(userId, latestSubmission.id)
      : null;

  const isRetrying = isExerciseRetryInProgress({
    latestSubmittedAt: latestSubmission?.submitted_at,
    retryStartedAt,
  });
  // During retry, hide the model answer / AI review; only pass a review id the page actually draws.
  const visibleReview = isRetrying ? null : reviewForLatestSubmission;
  const showReferenceAnswer = Boolean(referenceAnswer) && !isRetrying;
  // Submitted + not retrying: hide the editor until "再度課題に取り組む" (#406). Keep the form
  // mounted so a client AI review after submit is not torn down by router.refresh().
  const showSubmissionEditor = !latestSubmission || isRetrying;

  return (
    <div className="max-w-4xl mx-auto">
      {userId ? <RecordContentView contentId={contentIdNum} /> : null}
      <PageTitle
        title={content.title}
        breadcrumbs={[
          { label: "学習コンテンツ", href: "/learn" },
          {
            label: content.phase?.theme?.name || "テーマ",
            href: `/learn/${themeIdNum}`,
          },
          {
            label: content.phase?.name || "フェーズ",
            href: `/learn/${themeIdNum}/${phaseIdNum}`,
          },
          { label: content.title },
        ]}
        badge={
          <>
            <AppendixBadge isAppendix={phase.is_appendix} />
            <UnpublishedBadge isPublished={isFullyPublished} />
          </>
        }
      />

      {showsLearnerNotes && (
        <div className="-mt-3 mb-4 flex justify-end">
          <LearnerNoteAddButton />
        </div>
      )}

      <Card className="mb-6">
        <CardContent className="pt-6">
          {content.content_type === "video" && content.video_url && (
            <div className="mb-6">
              <VideoContent videoUrl={content.video_url} streamPlayback={streamPlayback} />
            </div>
          )}

          {content.content_type === "text" && content.text_content && (
            <MarkdownRenderer content={resolveMarkdownStorageUrls(content.text_content)} />
          )}

          {content.content_type === "slide" && (
            <>
              {content.pdf_url && (
                <div className={content.text_content ? "mb-6" : undefined}>
                  <SlideContent signedUrl={slideSignedUrl} />
                </div>
              )}
              {content.text_content && (
                <MarkdownRenderer content={resolveMarkdownStorageUrls(content.text_content)} />
              )}
            </>
          )}

          {content.content_type === "quiz" && (
            <div className="space-y-6">
              {content.description && (
                <MarkdownRenderer content={resolveMarkdownStorageUrls(content.description)} />
              )}
              {quizError ? (
                <p className="text-sm text-muted-foreground">
                  クイズの設問を読み込めませんでした。時間をおいて再度お試しください。
                </p>
              ) : (
                <QuizForm
                  contentId={contentIdNum}
                  questions={quizQuestions.map((question) => ({
                    ...question,
                    question: <MarkdownRenderer content={question.question} />,
                    choices: question.choices.map((choice, index) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: choices are fixed per question and may repeat
                      <MarkdownRenderer key={index} content={choice} className="[&>*]:my-0" />
                    )),
                  }))}
                  canRecordProgress={Boolean(userId) && isFullyPublished}
                  initialCompleted={isCompleted}
                />
              )}
            </div>
          )}

          {content.content_type === "exercise" && content.exercise_instructions && (
            <div>
              <MarkdownRenderer content={content.exercise_instructions} />

              {content.hint && <ExerciseHint hint={content.hint} />}

              {userId && (
                <div className="mt-8">
                  <Separator className="mb-6" />

                  {latestSubmission && (
                    <>
                      {isRetrying ? (
                        <>
                          <p className="mb-4 text-sm text-muted-foreground">
                            再挑戦中です。
                            {latestSubmission.submission_type === "code" &&
                              "前回のコードを入れてあります。最初から書き直したいときは、コード欄の下のボタンで戻せます。"}
                            新しく提出すると模範回答と AI レビュー結果が表示されます
                          </p>
                          <details className="mb-6 rounded-lg border border-border">
                            <summary className="cursor-pointer select-none px-4 py-3 text-sm font-medium text-muted-foreground hover:text-foreground list-none flex items-center gap-2">
                              前回の提出内容を見る
                            </summary>
                            <div className="border-t border-border px-4 py-3">
                              {latestSubmission.submission_type === "code" ? (
                                <SubmissionCodeBlock
                                  files={withFallbackLanguage(
                                    getSubmissionCodeFiles(latestSubmission),
                                    content.code_language
                                  )}
                                  previewSource={{
                                    submissionFileSlots: content.submission_file_slots,
                                    starterFiles: content.starter_files,
                                    codeLanguage: content.code_language,
                                    previewBaseHtml: content.preview_base_html,
                                    showPreview: content.show_preview,
                                    showConsole: content.show_console,
                                  }}
                                  preClassName="rounded-lg bg-muted px-4 py-3 text-sm font-mono overflow-x-auto"
                                />
                              ) : (
                                <p className="text-sm text-muted-foreground break-all">
                                  {latestSubmission.url}
                                </p>
                              )}
                            </div>
                          </details>
                        </>
                      ) : (
                        <>
                          <div className="mb-6">
                            <h3 className="text-lg font-semibold mb-3">提出内容</h3>
                            {latestSubmission.submission_type === "code" ? (
                              <SubmissionCodeBlock
                                files={withFallbackLanguage(
                                  getSubmissionCodeFiles(latestSubmission),
                                  content.code_language
                                )}
                                previewSource={{
                                  submissionFileSlots: content.submission_file_slots,
                                  starterFiles: content.starter_files,
                                  codeLanguage: content.code_language,
                                  previewBaseHtml: content.preview_base_html,
                                  showPreview: content.show_preview,
                                  showConsole: content.show_console,
                                }}
                                preClassName="rounded-lg bg-muted px-4 py-3 text-sm font-mono overflow-x-auto"
                              />
                            ) : (
                              <p className="text-sm text-muted-foreground break-all">
                                {latestSubmission.url}
                              </p>
                            )}
                          </div>

                          {showReferenceAnswer && (
                            // Closed by default: some learners want to think it through before
                            // seeing the answer, so it opens only on request.
                            <details className="mb-6 rounded-lg border border-border">
                              <summary className="cursor-pointer select-none px-4 py-3 text-sm font-medium hover:text-foreground list-none flex items-center gap-2">
                                模範回答を見る
                              </summary>
                              <div className="border-t border-border px-4 py-3">
                                {/* Free text from the admin textarea. pre-wrap keeps a long sentence
                                    on the card. Submission code omits it so a line scrolls inside pre. */}
                                <pre className="max-w-full overflow-x-auto whitespace-pre-wrap rounded-lg bg-muted px-4 py-3 text-sm font-mono">
                                  {referenceAnswer}
                                </pre>
                              </div>
                            </details>
                          )}

                          {visibleReview && (
                            <div className="mb-6">
                              <div className="mb-2 flex min-w-0 flex-wrap items-center gap-2">
                                <h3 className="text-lg font-semibold">AIレビュー結果</h3>
                                <Badge
                                  variant="outline"
                                  className="gap-1 border-primary/40 text-primary"
                                >
                                  <Bot className="h-3 w-3" />
                                  AIレビュー済み
                                </Badge>
                              </div>
                              <AIReviewDisplayNoSSR
                                review={visibleReview}
                                defaultExpanded={false}
                                contentId={showReviewListNotes ? contentIdNum : undefined}
                                memosByKey={showReviewListNotes ? memosByKey : undefined}
                              />
                            </div>
                          )}

                          {isFullyPublished && <ExerciseRetryButton contentId={contentIdNum} />}
                        </>
                      )}

                      <Separator className="mb-6" />
                    </>
                  )}

                  {isFullyPublished ? (
                    <>
                      {showSubmissionEditor && (
                        <div className="flex flex-wrap items-start justify-between gap-2 mb-4">
                          <h3 className="text-lg font-semibold">課題提出</h3>
                          <AIReviewLimitNotice
                            limits={limits}
                            userStatus={userStatus}
                            remaining={aiReviewRemaining}
                            dailyTotalRemaining={aiReviewDailyTotalRemaining}
                            stripeEnabled={isStripeEnabled()}
                          />
                        </div>
                      )}
                      <SubmissionForm
                        contentId={contentIdNum}
                        allowedSubmissionTypes={
                          (content.allowed_submission_types as "code" | "url" | "both") ?? "code"
                        }
                        codeLanguage={(content.code_language as CodeLanguage) ?? "javascript"}
                        starterFiles={parseStarterFiles(content.starter_files)}
                        submissionFileSlots={content.submission_file_slots}
                        previewBaseHtml={content.preview_base_html}
                        showPreview={content.show_preview}
                        showConsole={content.show_console}
                        persistedReviewId={visibleReview?.id ?? null}
                        failedReview={
                          latestSubmission && failedReviewForLatest
                            ? {
                                submissionId: latestSubmission.id,
                                errorMessage: failedReviewForLatest.errorMessage,
                              }
                            : null
                        }
                        showReviewListNotes={showReviewListNotes}
                        showEditor={showSubmissionEditor}
                        isRetrying={isRetrying}
                        previousFiles={
                          latestSubmission?.submission_type === "code"
                            ? getSubmissionCodeFiles(latestSubmission)
                            : null
                        }
                      />
                    </>
                  ) : (
                    <p className="text-sm text-muted-foreground">
                      非公開コンテンツのプレビュー中は課題提出・AIレビューを利用できません。
                    </p>
                  )}
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      {(content.content_type === "video" || content.content_type === "slide") &&
        content.description && (
          <Card className="mb-6">
            <CardContent className="pt-6">
              <h2 className="text-sm font-semibold text-muted-foreground mb-2">概要</h2>
              <MarkdownRenderer content={resolveMarkdownStorageUrls(content.description)} />
            </CardContent>
          </Card>
        )}

      {/* Hidden while previewing unpublished content since progress can't be recorded. */}
      {userId && isFullyPublished && (
        <div className="mb-6">
          {exerciseContent && requiresReviewPass ? (
            <ExerciseCompletionStatus
              limits={limits}
              key={String(isCompleted)}
              contentId={contentIdNum}
              initialCompleted={isCompleted}
              hasPassingReview={hasPassingReview}
              passUnachievable={passUnachievable}
              userStatus={userStatus}
              allowsUrlSubmission={
                ((content.allowed_submission_types as "code" | "url" | "both" | null) ?? "code") !==
                "code"
              }
            />
          ) : quizCompletesByAnswer ? null : (
            // Keyed by the saved state so router.refresh() after a quiz answer remounts it.
            <CompleteButton
              key={String(isCompleted)}
              contentId={contentIdNum}
              initialCompleted={isCompleted}
              refreshOnToggle={content.content_type === "quiz"}
            />
          )}
        </div>
      )}

      {showsLearnerNotes && (
        <ContentLearnerNotes
          themeId={themeIdNum}
          contentId={contentIdNum}
          contentTitle={content.title}
          initialNotes={learnerNotes}
        />
      )}

      <PrevNextNav
        themeId={themeIdNum}
        phaseId={phaseIdNum}
        prev={prev}
        next={next}
        endFallback={endFallback}
      />

      {showsAiChat && (
        // Spacer: the floating button must not cover the prev / next links at the bottom.
        <div aria-hidden="true" className="h-16" />
      )}
      {showsAiChat && aiChatKind && (
        // Keyed by content so moving to another content starts an empty conversation.
        <AiChatPanel
          key={contentIdNum}
          contentId={contentIdNum}
          contentType={aiChatKind}
          stripeEnabled={stripeEnabled}
          canSave={showReviewListNotes}
          initialQuestion={chatInitialQuestion ?? undefined}
          initialTurns={chatInitialTurns ?? undefined}
        />
      )}
    </div>
  );
}
