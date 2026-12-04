import type { PostgrestError } from "@supabase/supabase-js";
import { cache } from "react";
import { contentTitleWithType } from "@/app/constants/content";
import { buildReviewItemQuestion } from "@/app/lib/ai-chat-client";
import {
  buildSavedChatNoteViews,
  parseSavedChatFollowUps,
  type SavedChatNoteView,
  type SavedChatTurn,
  savedChatNoteTurns,
} from "@/app/lib/ai-chat-saved-notes";
import {
  buildLearnerNoteTargets,
  buildLearnerNoteViews,
  type LearnerNoteRow,
  type LearnerNoteTarget,
  type LearnerNoteView,
} from "@/app/lib/learner-notes";
import {
  applyPublishedNestedThemeFilters,
  type NestedThemeContentRow,
  type NestedThemeTree,
  orderContentsAcrossThemes,
} from "@/app/lib/published-theme-tree";
import {
  type DerivedReviewItem,
  deriveReviewListItems,
  deriveReviewListWithRequirementNames,
  filterReviewItemsToVisibleContents,
  findOrphanRequirementNotes,
  type ReviewListSourceReview,
  resolveReviewItemState,
  reviewNoteKey,
  sortReviewItemsByLearningOrder,
} from "@/app/lib/review-list";
import type { ContentType, ScoreKind } from "@/app/types";
import { createServerSupabaseClient } from "./supabase-server";

export type ReviewNoteRow = {
  content_id: number;
  requirement_key: string | null;
  memo: string | null;
  understood_at: string | null;
  reopened_at: string | null;
};

export type ReviewListContentMeta = {
  contentId: number;
  title: string;
  /** Decides whether the list can open the content in place (#624). */
  contentType: ContentType;
  themeId: number;
  themeName: string;
  phaseId: number;
  phaseName: string;
  href: string;
};

export type ReviewListItemView = DerivedReviewItem & {
  contentTitle: string;
  themeId: number;
  themeName: string;
  href: string;
  memo: string | null;
  /** 復習済み / labels: see resolveReviewItemState (only the learner's buttons move an item). */
  reviewed: boolean;
  achieved: boolean;
  flaggedAgain: boolean;
};

export type ReviewListThemeOption = { themeId: number; themeName: string };

/** Requirement-keyed note whose item was replaced (estimated key rename) or dropped from the list. */
export type OrphanMemoView = {
  contentId: number;
  contentTitle: string;
  themeId: number;
  themeName: string;
  href: string;
  requirementKey: string;
  requirementName: string;
  memo: string;
  understoodAt: string | null;
};

/**
 * Completed AI reviews for the learner (session client + RLS). Used only to derive the review
 * list in memory — never copied into review_notes.
 */
export async function fetchReviewListSourceReviews(
  userId: number,
  /** Limits to one content (「シンラビに聞く」 on its page); omitted = every content. */
  contentId?: number
): Promise<{
  data: ReviewListSourceReview[];
  error: PostgrestError | null;
}> {
  const supabase = await createServerSupabaseClient();
  const pageSize = 1000;
  const reviews: ReviewListSourceReview[] = [];

  for (let offset = 0; ; offset += pageSize) {
    let query = supabase
      .from("submissions")
      .select(
        "id, content_id, ai_review:ai_reviews!inner(id, status, score_kind, review_json, reviewed_at, created_at)"
      )
      .eq("user_id", userId)
      .eq("ai_review.status", "completed");
    if (contentId !== undefined) {
      query = query.eq("content_id", contentId);
    }
    const { data, error } = await query
      .order("id", { ascending: true })
      .range(offset, offset + pageSize - 1);

    if (error) {
      console.error("復習リスト用レビュー取得エラー:", error.message);
      return { data: [], error };
    }
    if (!data || data.length === 0) {
      break;
    }

    for (const row of data) {
      const aiReview = row.ai_review as unknown as {
        id: number;
        status: string;
        score_kind: string;
        review_json: unknown;
        reviewed_at: string | null;
        created_at: string;
      } | null;
      if (!aiReview) continue;
      reviews.push({
        id: aiReview.id,
        contentId: row.content_id,
        scoreKind: aiReview.score_kind as ScoreKind,
        reviewJson: aiReview.review_json,
        reviewedAt: aiReview.reviewed_at ?? aiReview.created_at,
      });
    }

    if (data.length < pageSize) {
      break;
    }
  }

  return { data: reviews, error: null };
}

export async function fetchReviewNotes(userId: number): Promise<{
  data: ReviewNoteRow[];
  error: PostgrestError | null;
}> {
  const supabase = await createServerSupabaseClient();
  const pageSize = 1000;
  const rows: ReviewNoteRow[] = [];

  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await supabase
      .from("review_notes")
      .select("content_id, requirement_key, memo, understood_at, reopened_at")
      .eq("user_id", userId)
      .order("id", { ascending: true })
      .range(offset, offset + pageSize - 1);

    if (error) {
      console.error("復習メモ取得エラー:", error.message);
      return { data: [], error };
    }
    if (!data || data.length === 0) {
      break;
    }
    rows.push(...data);
    if (data.length < pageSize) {
      break;
    }
  }

  return { data: rows, error: null };
}

export async function fetchReviewNotesForContent(
  userId: number,
  contentId: number
): Promise<{ data: ReviewNoteRow[]; error: PostgrestError | null }> {
  const supabase = await createServerSupabaseClient();
  const { data, error } = await supabase
    .from("review_notes")
    .select("content_id, requirement_key, memo, understood_at, reopened_at")
    .eq("user_id", userId)
    .eq("content_id", contentId);

  if (error) {
    console.error("復習メモ取得エラー:", error.message);
    return { data: [], error };
  }
  return { data: data ?? [], error: null };
}

/**
 * When the list became learner-controlled in this environment (#623). Fixed in the DB function at
 * migration time. If it cannot be read, "now" is used: old achieved items then stay 復習済み (as
 * before the release), which is the safe side for the 要復習 count.
 */
export const fetchReviewListManualStatusSince = cache(async (): Promise<string> => {
  const supabase = await createServerSupabaseClient();
  const { data, error } = await supabase.rpc("review_list_manual_status_since");
  if (error || typeof data !== "string") {
    if (error) {
      console.error("復習リストの基準時刻の取得エラー:", error.message);
    }
    return new Date().toISOString();
  }
  return data;
});

/**
 * Visible contents in learning order (same published filters as theme progress). Session client;
 * no service_role.
 */
/** Per-request cache: the review list and its 「シンラビに聞いたこと」 tab both need the order. */
export const fetchReviewListContentOrder = cache(
  async (): Promise<{
    metas: Map<number, ReviewListContentMeta>;
    order: Map<number, number>;
    error: PostgrestError | null;
  }> => {
    const supabase = await createServerSupabaseClient();
    const { data, error } = await applyPublishedNestedThemeFilters(
      supabase
        .from("learning_themes")
        .select(
          "id, name, display_order, phases:learning_phases(id, name, display_order, is_appendix, contents:learning_contents(id, title, content_type, display_order, phase_id))"
        )
    ).order("display_order");

    if (error) {
      console.error("復習リスト用コンテンツ順取得エラー:", error.message);
      return { metas: new Map(), order: new Map(), error };
    }

    const themes = (data ?? []) as NestedThemeTree<
      NestedThemeContentRow & { content_type: ContentType }
    >[];
    const phaseNames = new Map(
      themes.flatMap((theme) => theme.phases.map((phase) => [phase.id, phase.name] as const))
    );
    const metas = new Map<number, ReviewListContentMeta>();
    const order = new Map<number, number>();
    let rank = 0;
    for (const { themeId, themeName, content, raw } of orderContentsAcrossThemes(themes)) {
      order.set(content.id, rank);
      rank += 1;
      metas.set(content.id, {
        contentId: content.id,
        // A phase's video and slide usually share one title: without the type the list and the
        // memo picker show two entries nobody can tell apart.
        title: contentTitleWithType(content.title, raw.content_type),
        contentType: raw.content_type,
        themeId,
        themeName,
        phaseId: content.phaseId,
        phaseName: phaseNames.get(content.phaseId) ?? "",
        href: `/learn/${themeId}/${content.phaseId}/${content.id}`,
      });
    }

    return { metas, order, error: null };
  }
);

/** Visible themes in learning order, for the review list's theme filter. */
export function listThemesInOrder(
  metas: ReadonlyMap<number, ReviewListContentMeta>
): ReviewListThemeOption[] {
  const themes: ReviewListThemeOption[] = [];
  const seen = new Set<number>();
  // Map iteration follows insertion order, which fetchReviewListContentOrder() fills in learning
  // order.
  for (const meta of metas.values()) {
    if (seen.has(meta.themeId)) continue;
    seen.add(meta.themeId);
    themes.push({ themeId: meta.themeId, themeName: meta.themeName });
  }
  return themes;
}

export async function buildReviewListForUser(userId: number): Promise<{
  /** Every item in learning order; `reviewed` splits 要復習 / 復習済み (#623). */
  items: ReviewListItemView[];
  orphanMemos: OrphanMemoView[];
  themes: ReviewListThemeOption[];
  /** Every visible content's type, so memos and saved answers know what they can open (#624). */
  contentTypes: Record<number, ContentType>;
  error: PostgrestError | null;
}> {
  const [reviewsResult, notesResult, contentResult, manualStatusSince] = await Promise.all([
    fetchReviewListSourceReviews(userId),
    fetchReviewNotes(userId),
    fetchReviewListContentOrder(),
    fetchReviewListManualStatusSince(),
  ]);

  if (reviewsResult.error || notesResult.error || contentResult.error) {
    return {
      items: [],
      orphanMemos: [],
      themes: [],
      contentTypes: {},
      error: reviewsResult.error ?? notesResult.error ?? contentResult.error,
    };
  }

  const { items: derived, requirementNames } = deriveReviewListWithRequirementNames(
    reviewsResult.data
  );
  const sorted = sortReviewItemsByLearningOrder(derived, contentResult.order);

  const noteByKey = new Map<string, ReviewNoteRow>();
  for (const note of notesResult.data) {
    if (note.requirement_key === null) continue;
    noteByKey.set(reviewNoteKey(note.content_id, note.requirement_key), note);
  }

  const visibleIds = new Set(contentResult.metas.keys());
  const visibleSorted = filterReviewItemsToVisibleContents(sorted, visibleIds);

  const toView = (item: DerivedReviewItem): ReviewListItemView => {
    const meta = contentResult.metas.get(item.contentId) as ReviewListContentMeta;
    const note = noteByKey.get(reviewNoteKey(item.contentId, item.requirementKey));
    const state = resolveReviewItemState(
      item,
      note ? { understoodAt: note.understood_at, reopenedAt: note.reopened_at } : undefined,
      manualStatusSince
    );
    return {
      ...item,
      contentTitle: meta.title,
      themeId: meta.themeId,
      themeName: meta.themeName,
      href: meta.href,
      memo: note?.memo ?? null,
      reviewed: state.reviewed,
      achieved: state.achieved,
      flaggedAgain: state.flaggedAgain,
    };
  };

  const views = visibleSorted.map(toView);

  const orphanMemos: OrphanMemoView[] = [];
  for (const note of findOrphanRequirementNotes(notesResult.data, views)) {
    const meta = contentResult.metas.get(note.content_id);
    if (!meta) continue;
    orphanMemos.push({
      contentId: note.content_id,
      contentTitle: meta.title,
      themeId: meta.themeId,
      themeName: meta.themeName,
      href: meta.href,
      requirementKey: note.requirement_key,
      requirementName:
        requirementNames.get(`${note.content_id}:${note.requirement_key}`) ?? note.requirement_key,
      memo: note.memo,
      understoodAt: note.understood_at,
    });
  }
  orphanMemos.sort((a, b) => {
    const orderA = contentResult.order.get(a.contentId) ?? Number.MAX_SAFE_INTEGER;
    const orderB = contentResult.order.get(b.contentId) ?? Number.MAX_SAFE_INTEGER;
    if (orderA !== orderB) return orderA - orderB;
    return a.requirementKey.localeCompare(b.requirementKey);
  });

  return {
    items: views,
    orphanMemos,
    themes: listThemesInOrder(contentResult.metas),
    contentTypes: Object.fromEntries(
      [...contentResult.metas.values()].map((meta) => [meta.contentId, meta.contentType])
    ),
    error: null,
  };
}

/**
 * The question 「シンラビに聞く」 prefills for one review-list item on its content page, built from
 * the learner's own reviews of that content (the same derivation as the list). Null when the item
 * is gone, so a stale link just opens the page. Achieved items stay askable: the learner keeps
 * them on their list until they choose to move them (#623).
 */
export async function buildReviewItemQuestionForContent(
  userId: number,
  contentId: number,
  requirementKey: string
): Promise<string | null> {
  const { data, error } = await fetchReviewListSourceReviews(userId, contentId);
  if (error) {
    return null;
  }
  const item = deriveReviewListItems(data).find(
    (candidate) => candidate.requirementKey === requirementKey
  );
  return item ? buildReviewItemQuestion(item) : null;
}

/**
 * The learner's saved シンラビ answers (#569), session client + RLS (own rows only). Shown in their
 * own tab and never counted with the review items (home line, weekly digest).
 */
const SAVED_CHAT_NOTE_COLUMNS = "id, content_id, question, answer, follow_ups, memo, created_at";

/**
 * The turns of one saved note for 「続けて聞く」 on its content page. Session client + RLS, and the
 * content must match the page, so a crafted id cannot pull another content's conversation in.
 */
export async function fetchSavedChatTurnsForContent(
  userId: number,
  contentId: number,
  noteId: number
): Promise<SavedChatTurn[] | null> {
  const supabase = await createServerSupabaseClient();
  const { data, error } = await supabase
    .from("ai_chat_saved_notes")
    .select("question, answer, follow_ups")
    .eq("id", noteId)
    .eq("user_id", userId)
    .eq("content_id", contentId)
    .maybeSingle();
  if (error) {
    console.error("続けて聞く用の保存した会話の取得エラー:", error.message);
    return null;
  }
  if (!data) {
    return null;
  }
  return savedChatNoteTurns({
    question: data.question,
    answer: data.answer,
    followUps: parseSavedChatFollowUps(data.follow_ups),
  });
}

export async function buildSavedChatNotesForUser(userId: number): Promise<{
  notes: SavedChatNoteView[];
  error: PostgrestError | null;
}> {
  const supabase = await createServerSupabaseClient();
  const [{ data, error }, contentResult] = await Promise.all([
    supabase.from("ai_chat_saved_notes").select(SAVED_CHAT_NOTE_COLUMNS).eq("user_id", userId),
    fetchReviewListContentOrder(),
  ]);
  if (error || contentResult.error) {
    if (error) {
      console.error("シンラビに聞いたことの取得エラー:", error.message);
    }
    return { notes: [], error: error ?? contentResult.error };
  }
  return {
    notes: buildSavedChatNoteViews(data ?? [], contentResult.metas, contentResult.order),
    error: null,
  };
}

const LEARNER_NOTE_COLUMNS = "id, theme_id, content_id, title, body, created_at, updated_at";

/**
 * The learner's own notes (#607) for the 「自分のメモ」 tab, plus the theme / content choices for
 * its add dialog. Session client + RLS (own rows only).
 */
export async function buildLearnerNotesForUser(userId: number): Promise<{
  notes: LearnerNoteView[];
  targets: LearnerNoteTarget[];
  error: PostgrestError | null;
}> {
  const supabase = await createServerSupabaseClient();
  const [{ data, error }, contentResult] = await Promise.all([
    supabase.from("learner_notes").select(LEARNER_NOTE_COLUMNS).eq("user_id", userId),
    fetchReviewListContentOrder(),
  ]);
  if (error || contentResult.error) {
    if (error) {
      console.error("自分のメモの取得エラー:", error.message);
    }
    return { notes: [], targets: [], error: error ?? contentResult.error };
  }
  return {
    notes: buildLearnerNoteViews(
      data ?? [],
      contentResult.metas,
      contentResult.order,
      listThemesInOrder(contentResult.metas)
    ),
    targets: buildLearnerNoteTargets(contentResult.metas),
    error: null,
  };
}

/** The learner's notes on one content, oldest first (content detail page). */
export async function fetchLearnerNotesForContent(
  userId: number,
  contentId: number
): Promise<{ data: LearnerNoteRow[]; error: PostgrestError | null }> {
  const supabase = await createServerSupabaseClient();
  const { data, error } = await supabase
    .from("learner_notes")
    .select(LEARNER_NOTE_COLUMNS)
    .eq("user_id", userId)
    .eq("content_id", contentId)
    .order("created_at", { ascending: true })
    .order("id", { ascending: true });
  if (error) {
    console.error("自分のメモの取得エラー:", error.message);
    return { data: [], error };
  }
  return { data: data ?? [], error: null };
}
