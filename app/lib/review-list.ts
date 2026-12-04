import { asReviewJson } from "@/app/lib/grading";
import type { RequirementStatus, ReviewJson, ScoreKind } from "@/app/types";

/** Completed AI reviews that may contribute review-list items. */
export type ReviewListSourceReview = {
  id: number;
  contentId: number;
  scoreKind: ScoreKind;
  /** Raw JSON from the DB; narrowed with asReviewJson(). */
  reviewJson: unknown;
  /** ISO timestamp used for chronological order (newer wins). */
  reviewedAt: string;
};

/** One step of a review-list item: flagged (achieved false) or newly achieved (true). */
export type ReviewItemEvent = { at: string; achieved: boolean };

export type DerivedReviewItem = {
  contentId: number;
  requirementKey: string;
  /**
   * Latest estimated review that set this open item's status/comment. Null for rubric items
   * (identity is only (contentId, requirementKey) for both kinds).
   */
  reviewId: number | null;
  requirementName: string;
  comment: string;
  status: Extract<RequirementStatus, "partial" | "unmet">;
  overcome: boolean;
  scoreKind: "rubric" | "estimated";
  /**
   * reviewedAt of the review that last set this item partial / unmet. Newer than the learner's
   * 「理解した」 means it was flagged again: shown as a label only, the item stays where it is (#623).
   */
  flaggedAt: string;
  /** The review that last set this item partial / unmet: its submission is what the list opens. */
  flaggedReviewId: number;
  /**
   * Every flag and every switch to achieved, oldest first. The release-time rule
   * (resolveReviewItemState) replays it up to review_list_manual_status_since(); flaggedAt alone
   * cannot say what the item looked like then once it is flagged again after release.
   */
  history: ReviewItemEvent[];
};

type ItemIdentity = string;

function rubricIdentity(contentId: number, key: string): ItemIdentity {
  return `rubric:${contentId}:${key}`;
}

function estimatedIdentity(contentId: number, key: string): ItemIdentity {
  return `estimated:${contentId}:${key}`;
}

function isReviewableKind(scoreKind: ScoreKind): scoreKind is "rubric" | "estimated" {
  return scoreKind === "rubric" || scoreKind === "estimated";
}

function compareReviews(a: ReviewListSourceReview, b: ReviewListSourceReview): number {
  const timeCompare = a.reviewedAt.localeCompare(b.reviewedAt);
  if (timeCompare !== 0) return timeCompare;
  return a.id - b.id;
}

type UsableReview = ReviewListSourceReview & { reviewJson: ReviewJson };

/**
 * Shared filter → parse → drop-null → sort so item derivation and orphan name lookup use the
 * same review set.
 */
function toUsableReviews(reviews: readonly ReviewListSourceReview[]): UsableReview[] {
  return reviews
    .filter((review) => isReviewableKind(review.scoreKind))
    .map((review) => {
      const reviewJson = asReviewJson(review.reviewJson);
      return reviewJson ? { ...review, reviewJson } : null;
    })
    .filter((review): review is UsableReview => Boolean(review))
    .sort(compareReviews);
}

function deriveReviewListItemsFromUsable(usable: readonly UsableReview[]): DerivedReviewItem[] {
  const contentsWithRubric = new Set<number>();
  for (const review of usable) {
    if (review.scoreKind === "rubric") {
      contentsWithRubric.add(review.contentId);
    }
  }

  const items = new Map<ItemIdentity, DerivedReviewItem>();

  for (const review of usable) {
    if (review.scoreKind === "estimated" && contentsWithRubric.has(review.contentId)) {
      continue;
    }

    const keysInReview = new Set(
      review.reviewJson.requirements.map((requirement) => requirement.key)
    );

    for (const requirement of review.reviewJson.requirements) {
      const scoreKind = review.scoreKind === "estimated" ? "estimated" : "rubric";
      const identity =
        scoreKind === "rubric"
          ? rubricIdentity(review.contentId, requirement.key)
          : estimatedIdentity(review.contentId, requirement.key);

      if (requirement.status === "partial" || requirement.status === "unmet") {
        const previous = items.get(identity);
        items.set(identity, {
          contentId: review.contentId,
          requirementKey: requirement.key,
          reviewId: scoreKind === "estimated" ? review.id : null,
          requirementName: requirement.name ?? requirement.key,
          comment: requirement.comment,
          status: requirement.status,
          overcome: false,
          scoreKind,
          flaggedAt: review.reviewedAt,
          flaggedReviewId: review.id,
          history: [...(previous?.history ?? []), { at: review.reviewedAt, achieved: false }],
        });
        continue;
      }

      if (requirement.status === "met") {
        // Newer estimated or rubric can mark the same (contentId, key) met.
        for (const [id, item] of items) {
          if (item.contentId === review.contentId && item.requirementKey === requirement.key) {
            items.set(id, {
              ...item,
              overcome: true,
              history: item.overcome
                ? item.history
                : [...item.history, { at: review.reviewedAt, achieved: true }],
            });
          }
        }
      }
    }

    if (review.scoreKind === "rubric") {
      // Key gone from a newer rubric review: overcome (rubric version change).
      for (const [id, item] of items) {
        if (
          item.contentId === review.contentId &&
          item.scoreKind === "rubric" &&
          !item.overcome &&
          !keysInReview.has(item.requirementKey)
        ) {
          items.set(id, {
            ...item,
            overcome: true,
            history: [...item.history, { at: review.reviewedAt, achieved: true }],
          });
        }
      }
    } else {
      // Estimated: drop open items not from this (latest) estimated review. Missing keys are
      // replaced, not overcome — treating disappearances as overcome falsely clears the list
      // whenever the AI renames keys on resubmit.
      for (const [id, item] of items) {
        if (
          item.contentId === review.contentId &&
          item.scoreKind === "estimated" &&
          !item.overcome &&
          item.reviewId !== review.id
        ) {
          items.delete(id);
        }
      }
    }
  }

  // Drop estimated leftovers if a rubric review exists for the content (defensive; the loop already
  // skips creating them once a rubric is known for the content).
  return [...items.values()].filter(
    (item) => !(item.scoreKind === "estimated" && contentsWithRubric.has(item.contentId))
  );
}

/**
 * Derives review-list items from the learner's completed AI reviews. Pure: no I/O, no table copy.
 * Rules (issue #309):
 * - Only score_kind rubric / estimated with a recognisable review_json contribute.
 * - Rubric: opens on partial / unmet; overcomes when a newer review marks the same (contentId, key)
 *   as met, or the key disappears from a newer rubric review (version change).
 * - Estimated: only the latest estimated review per content contributes open items (older open
 *   estimated items are replaced, not overcome — AI keys rename freely). Overcome only when a
 *   newer review (estimated or rubric) marks the same key met, or when a rubric review exists and
 *   estimated items are hidden.
 * - Identity is (contentId, key) for both kinds. When any rubric review exists for the content,
 *   estimated-derived items are omitted entirely.
 * - legacy / none / incomplete never contribute.
 */
export function deriveReviewListItems(
  reviews: readonly ReviewListSourceReview[]
): DerivedReviewItem[] {
  return deriveReviewListItemsFromUsable(toUsableReviews(reviews));
}

/** Count of items not achieved by a later met / disappeared key (not the 要復習 count). */
export function countUnovercomeReviewItems(items: readonly DerivedReviewItem[]): number {
  return items.reduce((sum, item) => sum + (item.overcome ? 0 : 1), 0);
}

/** Map key for review_notes lookups: `${contentId}:${requirementKey}`. */
export function reviewNoteKey(contentId: number, requirementKey: string): string {
  return `${contentId}:${requirementKey}`;
}

/** The learner's own choice for one item, from review_notes. */
export type ReviewNoteState = { understoodAt: string | null; reopenedAt: string | null };

/** review_notes rows with a requirement key and a choice, keyed by reviewNoteKey(). */
export function buildReviewNoteStateByKey(
  notes: readonly {
    content_id: number;
    requirement_key: string | null;
    understood_at: string | null;
    reopened_at?: string | null;
  }[]
): Map<string, ReviewNoteState> {
  const map = new Map<string, ReviewNoteState>();
  for (const note of notes) {
    if (note.requirement_key === null) continue;
    const reopenedAt = note.reopened_at ?? null;
    if (note.understood_at === null && reopenedAt === null) continue;
    map.set(reviewNoteKey(note.content_id, note.requirement_key), {
      understoodAt: note.understood_at,
      reopenedAt,
    });
  }
  return map;
}

function isBefore(a: string, b: string): boolean {
  const left = Date.parse(a);
  const right = Date.parse(b);
  return !Number.isNaN(left) && !Number.isNaN(right) && left < right;
}

export type ReviewItemState = {
  /** 復習済み. Only the learner's buttons move it (#623); the one exception is the release rule. */
  reviewed: boolean;
  /** When it became 復習済み (the 「理解した」 time, or when it was achieved before the release). */
  reviewedAt: string | null;
  /** Label 「再提出で達成済み」: a later submission met it. Never moves the item. */
  achieved: boolean;
  /** Label 「また指摘されました」: flagged again after it became 復習済み. Never moves the item. */
  flaggedAgain: boolean;
};

/**
 * 要復習 / 復習済み from the learner's choice only. Reviews change labels, not the list (#623).
 * Before review_list_manual_status_since() an achieved item moved to 克服済み by itself, so such an
 * item counts as 復習済み until the learner moves it back; otherwise release day would turn every
 * old 克服済み item into 要復習. Timestamps are compared as instants: review_json times and
 * timestamptz strings use different offset formats.
 */
export function resolveReviewItemState(
  item: Pick<DerivedReviewItem, "overcome" | "flaggedAt" | "history">,
  note: ReviewNoteState | undefined,
  manualStatusSince: string
): ReviewItemState {
  // Replay only what had happened by the release: later flags must not change that snapshot.
  const beforeRelease = item.history.filter((event) => isBefore(event.at, manualStatusSince));
  const lastBeforeRelease = beforeRelease.at(-1);
  const lastFlagBeforeRelease = beforeRelease.findLast((event) => !event.achieved);
  // 克服済み at release; the event marks when that achieved stretch began.
  const overcomeAtRelease = lastBeforeRelease?.achieved === true ? lastBeforeRelease : undefined;
  // Before release a later flag cancelled 「理解した」, so such a note was already 要復習 then.
  const understoodStaleAtRelease =
    note?.understoodAt != null &&
    lastFlagBeforeRelease !== undefined &&
    isBefore(note.understoodAt, lastFlagBeforeRelease.at);

  let reviewedAt: string | null = null;
  if (note?.understoodAt && !understoodStaleAtRelease) {
    reviewedAt = note.understoodAt;
  } else if (!note?.reopenedAt && overcomeAtRelease) {
    reviewedAt = overcomeAtRelease.at;
  }
  const reviewed = reviewedAt !== null;
  return {
    reviewed,
    reviewedAt,
    achieved: item.overcome,
    flaggedAgain:
      reviewed && !item.overcome && reviewedAt !== null && isBefore(reviewedAt, item.flaggedAt),
  };
}

/**
 * Items still to review (要復習). The single count used by the list tab, the home line and the
 * weekly digest so the three never disagree. An achieved item still counts until the learner
 * marks it understood: the count follows the learner's own list, not their progress.
 */
export function countToReviewItems(
  items: readonly DerivedReviewItem[],
  stateByKey: ReadonlyMap<string, ReviewNoteState>,
  manualStatusSince: string
): number {
  return items.reduce((sum, item) => {
    const note = stateByKey.get(reviewNoteKey(item.contentId, item.requirementKey));
    return sum + (resolveReviewItemState(item, note, manualStatusSince).reviewed ? 0 : 1);
  }, 0);
}

/**
 * Drop items whose content is not in the published/visible set (same filter as the review-list
 * page). Counts that skip this diverge from the list when content is unpublished or deleted.
 */
export function filterReviewItemsToVisibleContents<T extends { contentId: number }>(
  items: readonly T[],
  visibleContentIds: ReadonlySet<number>
): T[] {
  return items.filter((item) => visibleContentIds.has(item.contentId));
}

/**
 * Home / digest count from already-fetched reviews + notes + visible content IDs (same filter as
 * the list). Keeps derive → filter → count in one place so callers do not re-inline the pipeline.
 */
export function countVisibleToReview(
  reviews: readonly ReviewListSourceReview[],
  visibleContentIds: ReadonlySet<number>,
  stateByKey: ReadonlyMap<string, ReviewNoteState>,
  manualStatusSince: string
): number {
  return countToReviewItems(
    filterReviewItemsToVisibleContents(deriveReviewListItems(reviews), visibleContentIds),
    stateByKey,
    manualStatusSince
  );
}

/**
 * Latest known requirement display name per (contentId, key) across usable reviews.
 * Used for orphan memos after estimated key rename — keys alone are AI ids, not learner-facing.
 */
function buildRequirementNameByContentKeyFromUsable(
  usable: readonly UsableReview[]
): Map<string, string> {
  const names = new Map<string, string>();
  for (const review of usable) {
    for (const requirement of review.reviewJson.requirements) {
      const name = requirement.name?.trim() || requirement.key;
      names.set(`${review.contentId}:${requirement.key}`, name);
    }
  }
  return names;
}

/**
 * One parse/sort for the list page that needs both derived items and orphan requirement names.
 */
export function deriveReviewListWithRequirementNames(reviews: readonly ReviewListSourceReview[]): {
  items: DerivedReviewItem[];
  requirementNames: Map<string, string>;
} {
  const usable = toUsableReviews(reviews);
  return {
    items: deriveReviewListItemsFromUsable(usable),
    requirementNames: buildRequirementNameByContentKeyFromUsable(usable),
  };
}

/**
 * Notes keyed to a requirement that is no longer in the derived open/overcome set (e.g. estimated
 * key renamed on resubmit). Rows stay in DB; the list surfaces them so memos are not stranded.
 * Only notes with non-empty memo text (matches UI copy: written memos remain).
 */
export function findOrphanRequirementNotes<
  T extends {
    content_id: number;
    requirement_key: string | null;
    memo: string | null;
    understood_at: string | null;
  },
>(
  notes: readonly T[],
  activeItems: readonly { contentId: number; requirementKey: string }[]
): Array<T & { requirement_key: string; memo: string }> {
  const activeKeys = new Set(activeItems.map((item) => `${item.contentId}:${item.requirementKey}`));
  return notes.filter((note): note is T & { requirement_key: string; memo: string } => {
    if (note.requirement_key === null) return false;
    if (activeKeys.has(`${note.content_id}:${note.requirement_key}`)) return false;
    return note.memo != null && note.memo.trim() !== "";
  });
}

/**
 * Sort by learning order (theme → content), then requirement key. Unknown contentIds sort last.
 * `contentOrder` maps contentId → rank (0-based).
 */
export function sortReviewItemsByLearningOrder<
  T extends { contentId: number; requirementKey: string },
>(items: readonly T[], contentOrder: ReadonlyMap<number, number>): T[] {
  return [...items].sort((a, b) => {
    const orderA = contentOrder.get(a.contentId);
    const orderB = contentOrder.get(b.contentId);
    if (orderA === undefined && orderB === undefined) {
      const contentCompare = a.contentId - b.contentId;
      if (contentCompare !== 0) return contentCompare;
      return a.requirementKey.localeCompare(b.requirementKey);
    }
    if (orderA === undefined) return 1;
    if (orderB === undefined) return -1;
    if (orderA !== orderB) return orderA - orderB;
    return a.requirementKey.localeCompare(b.requirementKey);
  });
}
