import type { PostgrestError } from "@supabase/supabase-js";
import type { CodeLanguage } from "@/app/components/code-editor-utils";
import { resolveWeeklyFunnelWeeks, WEEKLY_FUNNEL_WEEKS } from "@/app/constants/analytics";
import { isQuizQuestionType } from "@/app/constants/quiz";
import { SLIDES_BUCKET } from "@/app/constants/storage";
import { planOfBillingInterval, type SubscriptionPlan } from "@/app/constants/stripe";
import { USER_ROLE, USER_STATUS } from "@/app/constants/user";
import {
  buildContentEngagement,
  type ContentEngagementResult,
  type ProgressAggRow,
  type SubmissionAggRow,
} from "@/app/lib/content-engagement";
import { contentTypeStoresTextContent } from "@/app/lib/content-filtering";
import {
  getSiblingTailId,
  resolveSiblingRenumber,
  resolveSiblingResequence,
  type SiblingOrderRow,
} from "@/app/lib/content-grouping";
import {
  getGradingRubricVersion,
  getRubricMaxKeyNumber,
  reusedRequirementKeys,
  toRubricFormRows,
} from "@/app/lib/grading";
import {
  clearedGradingRubric,
  type GradingRubricInput,
  nextGradingRubric,
  parseStoredGradingRubric,
} from "@/app/lib/grading-schema";
import { PREVIEW_EXERCISE_ONLY_MESSAGE, previewSettingsError } from "@/app/lib/html-preview";
import type { QuizQuestionData } from "@/app/lib/quiz";
import { toSlideObjectKey } from "@/app/lib/slide-object-key";
import {
  parseSubmissionFileSlots,
  resolveSubmissionFileSlots,
} from "@/app/lib/submission-file-slots";
import { WEEKLY_FUNNEL_FETCH_ERROR, type WeeklyFunnelRow } from "@/app/lib/weekly-funnel";
import {
  fetchStripeSubscriptionByUserId,
  NON_CURRENT_SUBSCRIPTION_STATUSES,
} from "@/app/services/api/stripe-server";
import { checkContentPermissions } from "@/app/services/auth/permissions";
import { getServerAuth } from "@/app/services/auth/server-auth";
import type {
  ContentSiblingCandidateRow,
  ContentType,
  LearningContent,
  LearningPhase,
  LearningTheme,
  ManageContentListItem,
  ManagePhaseListItem,
  ManageThemeListItem,
  ManageUserListItem,
  MembershipType,
  UserType,
} from "@/app/types";
import { createAdminSupabaseClient, createServerSupabaseClient } from "./supabase-server";

type SiblingTable = "learning_themes" | "learning_phases" | "learning_contents";
type SiblingParentFilter = { column: "theme_id" | "phase_id"; value: number } | null;

type AdminSupabaseClient = Awaited<ReturnType<typeof createAdminSupabaseClient>>;

const SLIDE_CLEANUP_CHUNK_SIZE = 100;

/**
 * Deletes orphaned PDFs from the `slides` bucket (issue #145).
 * learning_contents rows stay soft-deleted and only Storage objects are removed: hard-deleting
 * rows would cascade-delete user_progress / submissions / ai_reviews history.
 * Object keys (`<folder>/slide-NN.pdf`) are independent of content ID and several contents may
 * share one pdf_url, so always confirm no live reference (`is_deleted = false`) remains before
 * deleting.
 * A Storage failure does not fail the whole DB operation; it is reported via `storageRemoved`
 * (same precedent as thumbnail DELETE).
 * At most 2 round trips per SLIDE_CLEANUP_CHUNK_SIZE chunk (bulk-fetch live references, then
 * bulk-delete unreferenced keys; issue #246). Chunking keeps the PostgREST `in.(...)` query
 * string short for themes with many slides and localizes failures. A chunk whose reference lookup
 * fails is not deleted (to avoid removing a referenced key) and makes the overall result false;
 * other chunks continue.
 */
async function removeUnreferencedSlideObjects(
  supabase: AdminSupabaseClient,
  pdfUrls: (string | null | undefined)[]
): Promise<boolean> {
  const keys = [
    ...new Set(
      pdfUrls.map((url) => toSlideObjectKey(url)).filter((key): key is string => key !== null)
    ),
  ];
  let storageRemoved = true;
  for (let i = 0; i < keys.length; i += SLIDE_CLEANUP_CHUNK_SIZE) {
    const removed = await removeUnreferencedSlideObjectChunk(
      supabase,
      keys.slice(i, i + SLIDE_CLEANUP_CHUNK_SIZE)
    );
    storageRemoved &&= removed;
  }
  return storageRemoved;
}

/** One chunk of the orphan cleanup (`keys` are normalized and de-duplicated). */
async function removeUnreferencedSlideObjectChunk(
  supabase: AdminSupabaseClient,
  keys: string[]
): Promise<boolean> {
  try {
    const { data, error } = await supabase
      .from("learning_contents")
      .select("pdf_url")
      .in("pdf_url", keys)
      .eq("is_deleted", false);
    if (error) {
      console.error("スライド参照確認エラー:", error.message);
      return false;
    }
    // Keep keys still referenced by other live contents.
    const referencedKeys = new Set(
      ((data ?? []) as { pdf_url: string | null }[]).map((row) => row.pdf_url)
    );
    const unreferencedKeys = keys.filter((key) => !referencedKeys.has(key));
    if (unreferencedKeys.length === 0) {
      return true;
    }
    const { error: removeError } = await supabase.storage
      .from(SLIDES_BUCKET)
      .remove(unreferencedKeys);
    if (removeError) {
      console.error("スライド削除エラー:", removeError.message);
      return false;
    }
    return true;
  } catch (cleanupError) {
    console.error("スライド削除エラー:", cleanupError);
    return false;
  }
}

/** Includes soft-deleted rows. Returns null on fetch failure. */
async function fetchPdfUrlsByContentIds(
  supabase: AdminSupabaseClient,
  ids: number[]
): Promise<string[] | null> {
  if (ids.length === 0) {
    return [];
  }
  const { data, error } = await supabase.from("learning_contents").select("pdf_url").in("id", ids);
  if (error) {
    console.error("スライド参照取得エラー:", error.message);
    return null;
  }
  const rows = (data ?? []) as { pdf_url: string | null }[];
  return rows.map((row) => row.pdf_url).filter((url): url is string => url !== null);
}

/** Live contents only. Returns null on fetch failure. */
async function fetchPdfUrlsByPhaseIds(
  supabase: AdminSupabaseClient,
  phaseIds: number[]
): Promise<string[] | null> {
  if (phaseIds.length === 0) {
    return [];
  }
  const { data, error } = await supabase
    .from("learning_contents")
    .select("pdf_url")
    .in("phase_id", phaseIds)
    .eq("is_deleted", false);
  if (error) {
    console.error("スライド参照取得エラー:", error.message);
    return null;
  }
  const rows = (data ?? []) as { pdf_url: string | null }[];
  return rows.map((row) => row.pdf_url).filter((url): url is string => url !== null);
}

/**
 * Nested select is the minimum needed for the list and hierarchy sort. With a theme/phase filter
 * the nesting must be `!inner`: PostgREST embedded filters only drop parent rows with an inner
 * join, which excludes unclassified contents (no phase).
 */
function manageContentListSelect(innerJoin: boolean): string {
  const phaseRel = innerJoin ? "phase:learning_phases!inner" : "phase:learning_phases";
  const themeRel = innerJoin ? "theme:learning_themes!inner" : "theme:learning_themes";
  return `
    id, title, content_type, display_order, is_published, is_open_to_trial, phase_id,
    grading_rubric_version:grading_rubric->version,
    grading_rubric_first_requirement:grading_rubric->requirements->0,
    ${phaseRel}(
      id, name, display_order, theme_id,
      ${themeRel}(id, name, display_order)
    )
  `
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Parses a URL query ID strictly as an integer. Avoids conversions like Number("01") -> 1 or
 * Number("2.0") -> 2 that disagree with the old JS string comparison; invalid values yield
 * undefined.
 */
export function parseStrictFilterId(value: string | undefined): number | undefined {
  if (value === undefined || value === "") {
    return undefined;
  }
  const parsed = Number.parseInt(value, 10);
  if (!Number.isInteger(parsed) || String(parsed) !== value) {
    return undefined;
  }
  return parsed;
}

const MANAGE_THEME_LIST_SELECT =
  "id, name, description, image_url, display_order, is_published, is_coming_soon";

const MANAGE_PHASE_LIST_SELECT = `
  id, name, description, display_order, is_published, is_appendix, theme_id,
  theme:learning_themes(id, name, display_order)
`
  .replace(/\s+/g, " ")
  .trim();

const CONTENT_SIBLING_CANDIDATE_SELECT = "id, title, display_order, is_published, phase_id";

const MANAGE_USER_LIST_SELECT =
  "id, display_name, email, notification_email, role, status, membership_type, created_at, email_opt_out_at";

/** Structural filters for /manage/contents. The title search `q` is not included (done in JS). */
export interface FetchContentsFilters {
  themeId?: string;
  phaseId?: string;
  contentType?: ContentType;
}

/**
 * Siblings under the same parent, not deleted (excluding `excludeId` when given). Common starting
 * point for the createXxx / updateXxx resequencing.
 */
async function fetchSiblings(
  supabase: Awaited<ReturnType<typeof createServerSupabaseClient>>,
  table: SiblingTable,
  parentFilter: SiblingParentFilter,
  excludeId?: number
): Promise<{ data: SiblingOrderRow[] | null; error: PostgrestError | null }> {
  let query = supabase.from(table).select("id, display_order").eq("is_deleted", false);
  if (parentFilter) {
    query = query.eq(parentFilter.column, parentFilter.value);
  }
  if (excludeId !== undefined) {
    query = query.neq("id", excludeId);
  }
  return query;
}

/**
 * Bulk-UPDATEs only rows whose display_order changed through an RPC (no-op when empty): one RPC
 * regardless of sibling count instead of N round trips (#196). It is an UPDATE-only RPC rather
 * than upsert, so it is not treated as an INSERT and the `updated_at` trigger fires normally.
 */
async function applySiblingUpdates(
  supabase: Awaited<ReturnType<typeof createServerSupabaseClient>>,
  table: SiblingTable,
  updates: SiblingOrderRow[]
): Promise<PostgrestError | null> {
  if (updates.length === 0) {
    return null;
  }
  const { error } = await supabase.rpc("bulk_update_sibling_display_order", {
    p_table: table,
    p_updates: updates,
  });
  return error;
}

/**
 * Shared insert-position resequencing for createTheme / createPhase / createContent
 * (SELECT siblings, resolveSiblingResequence, UPDATE changed rows). `parentFilter` is null only
 * for themes (no parent).
 * Callers must check the returned `error` is null before using `displayOrder` in the INSERT.
 * InvalidInsertAfterIdError from resolveSiblingResequence propagates when `insertAfterId` is not
 * a live sibling under the same parent.
 */
async function resequenceSiblingsForInsert(
  supabase: Awaited<ReturnType<typeof createServerSupabaseClient>>,
  table: SiblingTable,
  parentFilter: SiblingParentFilter,
  insertAfterId: number | null | "tail"
): Promise<{ displayOrder: number; error: null } | { displayOrder: null; error: PostgrestError }> {
  const { data: siblings, error: siblingsError } = await fetchSiblings(
    supabase,
    table,
    parentFilter
  );
  if (siblingsError) {
    return { displayOrder: null, error: siblingsError };
  }

  // "tail" resolves against the siblings just fetched, so bulk creation needs no second fetch.
  const { displayOrder, updates } = resolveSiblingResequence(
    siblings ?? [],
    insertAfterId === "tail" ? getSiblingTailId(siblings ?? []) : insertAfterId
  );

  const updateError = await applySiblingUpdates(supabase, table, updates);
  if (updateError) {
    return { displayOrder: null, error: updateError };
  }

  return { displayOrder, error: null };
}

/**
 * Shared resequencing for updateTheme / updatePhase / updateContent (issue #189);
 * covers only the destination parent.
 * The caller must call renumberSourceSiblingsAfterMove AFTER the main UPDATE (parent change)
 * succeeds. Compacting the source first would, if the main UPDATE then fails, leave the item
 * itself and the compacted siblings with duplicate display_order and reorder existing siblings.
 * Compacting afterwards leaves only gaps on failure and preserves order.
 * - `insertAfterId` omitted and parent unchanged (`parentChanged: false`): no-op, returns
 *   `displayOrder: undefined` (caller must not update display_order).
 * - Otherwise resequence the destination siblings excluding the item itself (same
 *   resolveSiblingResequence as inserts; passing the item's own ID as `insertAfterId` therefore
 *   raises InvalidInsertAfterIdError). If `insertAfterId` is omitted and the parent changed,
 *   default to the destination tail (getSiblingTailId).
 */
async function resequenceDestinationForUpdate(
  supabase: Awaited<ReturnType<typeof createServerSupabaseClient>>,
  table: SiblingTable,
  selfId: number,
  destinationParentFilter: SiblingParentFilter,
  parentChanged: boolean,
  insertAfterId: number | null | undefined
): Promise<{ displayOrder: number | undefined; error: PostgrestError | null }> {
  if (insertAfterId === undefined && !parentChanged) {
    return { displayOrder: undefined, error: null };
  }

  const { data: destinationSiblings, error: destinationError } = await fetchSiblings(
    supabase,
    table,
    destinationParentFilter,
    selfId
  );
  if (destinationError) {
    return { displayOrder: undefined, error: destinationError };
  }

  const effectiveInsertAfterId =
    insertAfterId !== undefined ? insertAfterId : getSiblingTailId(destinationSiblings ?? []);

  const { displayOrder, updates } = resolveSiblingResequence(
    destinationSiblings ?? [],
    effectiveInsertAfterId
  );
  const destinationUpdateError = await applySiblingUpdates(supabase, table, updates);
  if (destinationUpdateError) {
    return { displayOrder: undefined, error: destinationUpdateError };
  }

  return { displayOrder, error: null };
}

/**
 * After a parent change, compacts gaps among the siblings left in the source parent into 1..N
 * (the item itself has already left). Call only AFTER the main UPDATE succeeds (see
 * resequenceDestinationForUpdate).
 */
async function renumberSourceSiblingsAfterMove(
  supabase: Awaited<ReturnType<typeof createServerSupabaseClient>>,
  table: SiblingTable,
  selfId: number,
  sourceParentFilter: SiblingParentFilter
): Promise<PostgrestError | null> {
  const { data: sourceSiblings, error: sourceError } = await fetchSiblings(
    supabase,
    table,
    sourceParentFilter,
    selfId
  );
  if (sourceError) {
    return sourceError;
  }
  return applySiblingUpdates(supabase, table, resolveSiblingRenumber(sourceSiblings ?? []));
}

export async function fetchAllThemes(): Promise<{
  data: ManageThemeListItem[] | null;
  error: PostgrestError | null;
}> {
  const supabase = await createServerSupabaseClient();

  const { data, error } = await supabase
    .from("learning_themes")
    .select(MANAGE_THEME_LIST_SELECT)
    .eq("is_deleted", false)
    .order("display_order");

  if (error) {
    console.error("テーマ一覧取得エラー:", error.message);
    return { data: null, error };
  }

  return { data, error: null };
}

export async function fetchThemeById(id: number): Promise<{
  data: LearningTheme | null;
  error: PostgrestError | null;
}> {
  const supabase = await createServerSupabaseClient();
  const { data, error } = await supabase
    .from("learning_themes")
    .select("*")
    .eq("id", id)
    .eq("is_deleted", false)
    .single();
  if (error) {
    console.error("テーマ取得エラー:", error.message);
    return { data: null, error };
  }
  return { data, error: null };
}

/**
 * `insertAfterId` (null = first, number = right after that theme) determines display_order
 * server-side; all themes (no parent) are renumbered from 1 before the INSERT (see
 * resolveSiblingResequence). Throws InvalidInsertAfterIdError if it is not a live theme (the API
 * route must map it to 400).
 */
export async function createTheme(theme: {
  name: string;
  description?: string | null;
  insertAfterId: number | null;
  is_published?: boolean;
  is_coming_soon?: boolean;
  ai_review_code_examples?: boolean;
  image_url?: string | null;
  theme_color?: string | null;
}): Promise<{ data: LearningTheme | null; error: PostgrestError | null }> {
  const supabase = await createServerSupabaseClient();

  const resequenced = await resequenceSiblingsForInsert(
    supabase,
    "learning_themes",
    null,
    theme.insertAfterId
  );
  if (resequenced.error) {
    console.error("テーマ作成エラー（再採番）:", resequenced.error.message);
    return { data: null, error: resequenced.error };
  }
  const { displayOrder } = resequenced;

  const { data, error } = await supabase
    .from("learning_themes")
    .insert({
      name: theme.name,
      description: theme.description,
      is_published: theme.is_published,
      is_coming_soon: theme.is_coming_soon,
      ai_review_code_examples: theme.ai_review_code_examples,
      image_url: theme.image_url,
      theme_color: theme.theme_color,
      display_order: displayOrder,
    })
    .select()
    .single();

  if (error) {
    console.error("テーマ作成エラー:", error.message);
    return { data: null, error };
  }

  return { data, error: null };
}

/**
 * `insertAfterId` omitted means display order is unchanged. When given, all other themes are
 * renumbered via resequenceDestinationForUpdate (themes have no parent, so no parent-change
 * branch).
 */
export async function updateTheme(
  id: number,
  theme: Partial<LearningTheme> & { insertAfterId?: number | null }
): Promise<{ error: PostgrestError | null }> {
  const supabase = await createServerSupabaseClient();
  const { insertAfterId, ...patch } = theme;

  const resequenced = await resequenceDestinationForUpdate(
    supabase,
    "learning_themes",
    id,
    null,
    false,
    insertAfterId
  );
  if (resequenced.error) {
    console.error("テーマ更新エラー（再採番）:", resequenced.error.message);
    return { error: resequenced.error };
  }

  const updatePayload =
    resequenced.displayOrder !== undefined
      ? { ...patch, display_order: resequenced.displayOrder }
      : patch;

  const { error } = await supabase.from("learning_themes").update(updatePayload).eq("id", id);

  if (error) {
    console.error("テーマ更新エラー:", error.message);
    return { error };
  }

  return { error: null };
}

export async function deleteTheme(
  id: number
): Promise<{ error: PostgrestError | null; storageRemoved: boolean }> {
  const supabase = await createAdminSupabaseClient();
  let storageRemoved = true;
  // pdf_urls of all contents under the theme (Storage cleanup targets). Stays null on fetch
  // failure so the final Storage cleanup is skipped and storageRemoved: false is reported.
  let targetPdfUrls: string[] | null = null;

  const { data: phases, error: phaseFetchError } = await supabase
    .from("learning_phases")
    .select("id")
    .eq("theme_id", id)
    .eq("is_deleted", false);
  if (phaseFetchError) {
    console.error("フェーズ取得エラー:", phaseFetchError.message);
    return { error: phaseFetchError, storageRemoved };
  }

  const phaseIds = phases?.map((p) => p.id) ?? [];

  if (phaseIds.length > 0) {
    // Fetch pdf_urls before the soft delete. On failure the targets are unknown, so skip Storage
    // cleanup and report storageRemoved: false (never treat as success).
    targetPdfUrls = await fetchPdfUrlsByPhaseIds(supabase, phaseIds);
    if (targetPdfUrls === null) {
      storageRemoved = false;
    }

    const { error: contentError } = await supabase
      .from("learning_contents")
      .update({ is_deleted: true })
      .in("phase_id", phaseIds)
      .eq("is_deleted", false);
    if (contentError) {
      console.error("コンテンツ削除エラー:", contentError.message);
      return { error: contentError, storageRemoved };
    }

    const { error: phaseError } = await supabase
      .from("learning_phases")
      .update({ is_deleted: true })
      .eq("theme_id", id)
      .eq("is_deleted", false);
    if (phaseError) {
      console.error("フェーズ削除エラー:", phaseError.message);
      return { error: phaseError, storageRemoved };
    }
  }

  const { error } = await supabase
    .from("learning_themes")
    .update({ is_deleted: true })
    .eq("id", id);
  if (error) {
    console.error("テーマ削除エラー:", error.message);
    return { error, storageRemoved };
  }

  // Remove unreferenced Storage objects only after every DB write succeeded, so a later failure
  // cannot leave "DB failed but PDF gone". Rows stay soft-deleted.
  if (targetPdfUrls !== null && targetPdfUrls.length > 0) {
    storageRemoved = await removeUnreferencedSlideObjects(supabase, targetPdfUrls);
  }

  return { error: null, storageRemoved };
}

/**
 * Sorted by the phase's own display_order. Callers needing theme -> phase hierarchy order
 * (/manage/phases) must pass the result through sortPhasesByHierarchy.
 */
export async function fetchAllPhases(): Promise<{
  data: ManagePhaseListItem[] | null;
  error: PostgrestError | null;
}> {
  const supabase = await createServerSupabaseClient();

  const { data, error } = await supabase
    .from("learning_phases")
    .select(MANAGE_PHASE_LIST_SELECT)
    .eq("is_deleted", false)
    .order("display_order");

  if (error) {
    console.error("フェーズ一覧取得エラー:", error.message);
    return { data: null, error };
  }

  return { data: data as unknown as ManagePhaseListItem[], error: null };
}

export async function fetchPhaseById(id: number): Promise<{
  data: LearningPhase | null;
  error: PostgrestError | null;
}> {
  const supabase = await createServerSupabaseClient();
  const { data, error } = await supabase
    .from("learning_phases")
    .select("*")
    .eq("id", id)
    .eq("is_deleted", false)
    .single();
  if (error) {
    console.error("フェーズ取得エラー:", error.message);
    return { data: null, error };
  }
  return { data, error: null };
}

/**
 * Same approach as createTheme, renumbering siblings under the same theme_id (see
 * resolveSiblingResequence).
 */
export async function createPhase(phase: {
  theme_id: number;
  name: string;
  description?: string | null;
  insertAfterId: number | null;
  is_published?: boolean;
  is_appendix?: boolean;
}): Promise<{ data: LearningPhase | null; error: PostgrestError | null }> {
  const supabase = await createServerSupabaseClient();

  const resequenced = await resequenceSiblingsForInsert(
    supabase,
    "learning_phases",
    { column: "theme_id", value: phase.theme_id },
    phase.insertAfterId
  );
  if (resequenced.error) {
    console.error("フェーズ作成エラー（再採番）:", resequenced.error.message);
    return { data: null, error: resequenced.error };
  }
  const { displayOrder } = resequenced;

  const { data, error } = await supabase
    .from("learning_phases")
    .insert({
      theme_id: phase.theme_id,
      name: phase.name,
      description: phase.description,
      is_published: phase.is_published,
      is_appendix: phase.is_appendix,
      display_order: displayOrder,
    })
    .select()
    .single();

  if (error) {
    console.error("フェーズ作成エラー:", error.message);
    return { data: null, error };
  }

  return { data, error: null };
}

/**
 * If `insertAfterId` is omitted and theme_id is unchanged, display order is untouched. Otherwise
 * renumber the destination (new theme_id) first, run the main UPDATE, and after it succeeds
 * renumber the source parent if the parent changed (order rationale:
 * resequenceDestinationForUpdate).
 */
export async function updatePhase(
  id: number,
  phase: Partial<LearningPhase> & { insertAfterId?: number | null }
): Promise<{ error: PostgrestError | null }> {
  const supabase = await createServerSupabaseClient();
  const { insertAfterId, ...patch } = phase;

  let destinationFilter: SiblingParentFilter = null;
  let sourceFilter: SiblingParentFilter = null;
  let parentChanged = false;

  if (insertAfterId !== undefined || patch.theme_id !== undefined) {
    const { data: current, error: currentError } = await supabase
      .from("learning_phases")
      .select("theme_id")
      .eq("id", id)
      .eq("is_deleted", false)
      .single();
    if (currentError) {
      console.error("フェーズ更新エラー（現在値取得）:", currentError.message);
      return { error: currentError };
    }
    const destinationThemeId = patch.theme_id ?? current.theme_id;
    parentChanged = destinationThemeId !== current.theme_id;
    destinationFilter = { column: "theme_id", value: destinationThemeId };
    sourceFilter = { column: "theme_id", value: current.theme_id };
  }

  const resequenced = await resequenceDestinationForUpdate(
    supabase,
    "learning_phases",
    id,
    destinationFilter,
    parentChanged,
    insertAfterId
  );
  if (resequenced.error) {
    console.error("フェーズ更新エラー（再採番）:", resequenced.error.message);
    return { error: resequenced.error };
  }

  const updatePayload =
    resequenced.displayOrder !== undefined
      ? { ...patch, display_order: resequenced.displayOrder }
      : patch;

  const { error } = await supabase.from("learning_phases").update(updatePayload).eq("id", id);

  if (error) {
    console.error("フェーズ更新エラー:", error.message);
    return { error };
  }

  if (parentChanged) {
    const sourceError = await renumberSourceSiblingsAfterMove(
      supabase,
      "learning_phases",
      id,
      sourceFilter
    );
    if (sourceError) {
      console.error("フェーズ更新エラー（移動元の再採番）:", sourceError.message);
      return { error: sourceError };
    }
  }

  return { error: null };
}

/**
 * Toggles only is_published. Contents keep their own flags, so republishing a phase restores what
 * learners saw before. Runs on the user client so the learning_phases UPDATE policy still applies.
 */
export async function bulkUpdatePhasesPublished(
  ids: number[],
  isPublished: boolean
): Promise<{ error: PostgrestError | null; updated: number }> {
  const supabase = await createServerSupabaseClient();

  const { data, error } = await supabase
    .from("learning_phases")
    .update({ is_published: isPublished })
    .in("id", ids)
    .eq("is_deleted", false)
    .select("id");

  if (error) {
    console.error("フェーズ一括更新エラー:", error.message);
    return { error, updated: 0 };
  }

  return { error: null, updated: data?.length ?? 0 };
}

export async function deletePhase(
  id: number
): Promise<{ error: PostgrestError | null; storageRemoved: boolean }> {
  const supabase = await createAdminSupabaseClient();

  // Fetch pdf_urls before the soft delete; on failure report storageRemoved: false (never treat
  // as success).
  const targetPdfUrls = await fetchPdfUrlsByPhaseIds(supabase, [id]);
  let storageRemoved = targetPdfUrls !== null;

  const { error: contentError } = await supabase
    .from("learning_contents")
    .update({ is_deleted: true })
    .eq("phase_id", id)
    .eq("is_deleted", false);
  if (contentError) {
    console.error("コンテンツ削除エラー:", contentError.message);
    return { error: contentError, storageRemoved };
  }

  const { error } = await supabase
    .from("learning_phases")
    .update({ is_deleted: true })
    .eq("id", id);
  if (error) {
    console.error("フェーズ削除エラー:", error.message);
    return { error, storageRemoved };
  }

  // Remove unreferenced Storage objects only after all DB writes succeed.
  if (targetPdfUrls !== null && targetPdfUrls.length > 0) {
    storageRemoved = await removeUnreferencedSlideObjects(supabase, targetPdfUrls);
  }

  return { error: null, storageRemoved };
}

/**
 * Management list (#196); body columns are excluded. Theme/phase/type filters run in SQL;
 * the title search stays in the caller's JS.
 */
export async function fetchAllContents(filters: FetchContentsFilters = {}): Promise<{
  data: ManageContentListItem[] | null;
  error: PostgrestError | null;
}> {
  const themeId = parseStrictFilterId(filters.themeId);
  const phaseId = parseStrictFilterId(filters.phaseId);

  // An integer-invalid query string yields "no match" instead of a PostgREST 400 (same as the old
  // JS string comparison, which never matched such input).
  if ((filters.themeId && themeId === undefined) || (filters.phaseId && phaseId === undefined)) {
    return { data: [], error: null };
  }

  // The list reads grading_rubric->version. That column is absent from the anon/authenticated
  // grant, and staff share the authenticated role, so the user client cannot select it.
  // service_role bypasses RLS, so the role check has to live here: a member caller would
  // otherwise see every unpublished row.
  const { userRole } = await getServerAuth();
  if (!checkContentPermissions(userRole)) {
    return { data: [], error: null };
  }
  const supabase = await createAdminSupabaseClient();
  const needsInnerJoin = themeId !== undefined || phaseId !== undefined;

  let query = supabase
    .from("learning_contents")
    .select(manageContentListSelect(needsInnerJoin))
    .eq("is_deleted", false);

  if (filters.contentType) {
    query = query.eq("content_type", filters.contentType);
  }
  if (themeId !== undefined) {
    query = query.eq("phase.theme_id", themeId);
  }
  if (phaseId !== undefined) {
    query = query.eq("phase_id", phaseId);
  }

  const { data, error } = await query.order("display_order");

  if (error) {
    console.error("コンテンツ一覧取得エラー:", error.message);
    return { data: null, error };
  }

  // This cast depends on the select returning the nested shape down to the theme
  // (phase.theme). If you change the select, keep phase.theme, which the hierarchy sort
  // in content-grouping.ts reads.
  // A deleted rubric (empty requirements, #344) keeps its version but is shown as "not set".
  const rows = (
    data as unknown as Array<ManageContentListItem & { grading_rubric_first_requirement: unknown }>
  ).map(({ grading_rubric_first_requirement, ...row }) => ({
    ...row,
    grading_rubric_version:
      grading_rubric_first_requirement != null ? row.grading_rubric_version : null,
  }));
  return { data: rows as ManageContentListItem[], error: null };
}

/**
 * Whether at least one non-deleted content exists (head count). Filter options come from the phase
 * list, so this is only for the empty-state check (#196 review).
 */
export async function hasAnyManageContents(): Promise<{
  data: boolean | null;
  error: PostgrestError | null;
}> {
  const supabase = await createServerSupabaseClient();
  const { count, error } = await supabase
    .from("learning_contents")
    .select("id", { count: "exact", head: true })
    .eq("is_deleted", false);

  if (error) {
    console.error("コンテンツ件数取得エラー:", error.message);
    return { data: null, error };
  }

  return { data: (count ?? 0) > 0, error: null };
}

/**
 * Sibling candidates for the insert-position picker in the content form (#196). No body or
 * nesting; filterable by `phase_id`. Without `phaseId` all phases are returned and the form
 * filters when the phase changes.
 */
export async function fetchContentSiblingCandidates(phaseId?: number): Promise<{
  data: ContentSiblingCandidateRow[] | null;
  error: PostgrestError | null;
}> {
  const supabase = await createServerSupabaseClient();

  let query = supabase
    .from("learning_contents")
    .select(CONTENT_SIBLING_CANDIDATE_SELECT)
    .eq("is_deleted", false);

  if (phaseId !== undefined) {
    query = query.eq("phase_id", phaseId);
  }

  const { data, error } = await query.order("display_order");

  if (error) {
    console.error("コンテンツ兄弟候補取得エラー:", error.message);
    return { data: null, error };
  }

  return { data, error: null };
}

export async function fetchContentByIdForAdmin(
  contentId: number
): Promise<{ data: LearningContent | null; error: PostgrestError | null }> {
  const supabase = await createAdminSupabaseClient();

  const { data, error } = await supabase
    .from("learning_contents")
    .select("*")
    .eq("id", contentId)
    .eq("is_deleted", false)
    .single();

  if (error) {
    console.error("コンテンツ取得エラー:", error.message);
    return { data: null, error };
  }

  return { data, error: null };
}

/**
 * Same approach as createTheme, renumbering siblings under the same phase_id (see
 * resolveSiblingResequence).
 * Unlike the other three, sibling fetch/renumber uses createAdminSupabaseClient() because
 * createContent already used service_role. The AGENTS.md service_role restriction covers
 * student-facing delivery paths, not this admin-only create path.
 */
type CreateContentInput = {
  phase_id: number;
  title: string;
  content_type: ContentType;
  video_url?: string | null;
  text_content?: string | null;
  description?: string | null;
  exercise_instructions?: string | null;
  hint?: string | null;
  reference_answer?: string | null;
  starter_files?: LearningContent["starter_files"];
  submission_file_slots?: LearningContent["submission_file_slots"];
  preview_base_html?: string | null;
  show_preview?: boolean | null;
  show_console?: boolean | null;
  allowed_submission_types?: "code" | "url" | "both";
  code_language?: CodeLanguage;
  pdf_url?: string | null;
  gradingRubric?: GradingRubricInput | null;
  insertAfterId: number | null;
  is_published?: boolean;
  is_open_to_trial?: boolean;
  quizQuestions?: QuizQuestionData[];
};

/**
 * `publishFailed`: the content (and its quiz questions) was created but could not be switched to
 * published afterwards, so it exists as a draft. Callers report it as created-but-unpublished, not
 * as a failure, or a retry would create a duplicate.
 */
type CreateContentResult = {
  data: LearningContent | null;
  error: PostgrestError | null;
  publishFailed?: boolean;
  /** Explicit preview/console flags the file layout cannot show. */
  previewNotAllowed?: string;
};

export async function createContent(content: CreateContentInput): Promise<CreateContentResult> {
  return createContentWith(await createAdminSupabaseClient(), content);
}

async function createContentWith(
  supabase: AdminSupabaseClient,
  content: Omit<CreateContentInput, "insertAfterId"> & { insertAfterId: number | null | "tail" }
): Promise<CreateContentResult> {
  const resequenced = await resequenceSiblingsForInsert(
    supabase,
    "learning_contents",
    { column: "phase_id", value: content.phase_id },
    content.insertAfterId
  );
  if (resequenced.error) {
    console.error("コンテンツ作成エラー（再採番）:", resequenced.error.message);
    return { data: null, error: resequenced.error };
  }
  const { displayOrder } = resequenced;

  // A quiz is inserted unpublished and published only after its questions are saved: if the
  // questions fail and the rollback below also fails, what remains is a hidden draft rather than
  // a published quiz with no questions.
  const quizQuestions = content.content_type === "quiz" ? content.quizQuestions : undefined;
  // Non-exercise rows cannot store slots (CHECK). The first slot's language is code_language
  // so AI review's single-file fallback matches the layout the learner submits.
  const exercise = content.content_type === "exercise";
  const submissionFileSlots = exercise ? (content.submission_file_slots ?? null) : null;
  const previewBaseHtml = exercise ? (content.preview_base_html ?? null) : null;
  const showPreview = exercise ? (content.show_preview ?? null) : null;
  const showConsole = exercise ? (content.show_console ?? null) : null;
  if (exercise) {
    const previewMessage = previewSettingsError({
      contentType: "exercise",
      files: resolveSubmissionFileSlots({
        submissionFileSlots,
        starterFiles: Array.isArray(content.starter_files)
          ? (content.starter_files as { filename: string; language: string }[])
          : null,
        codeLanguage: content.code_language,
      }),
      showPreview,
      showConsole,
      previewBaseHtml,
    });
    if (previewMessage) {
      return { data: null, error: null, previewNotAllowed: previewMessage };
    }
  }
  const firstSlotLanguage = parseSubmissionFileSlots(submissionFileSlots)?.[0]?.language;

  const { data, error } = await supabase
    .from("learning_contents")
    .insert({
      phase_id: content.phase_id,
      title: content.title,
      content_type: content.content_type,
      video_url: content.video_url,
      // Same rule as the form and bulk set_type: an article exists only on text and slide.
      text_content: contentTypeStoresTextContent(content.content_type)
        ? content.text_content
        : null,
      description: content.description,
      exercise_instructions: content.exercise_instructions,
      hint: content.hint,
      reference_answer: content.reference_answer,
      starter_files: content.starter_files,
      submission_file_slots: submissionFileSlots,
      preview_base_html: previewBaseHtml,
      show_preview: showPreview,
      show_console: showConsole,
      allowed_submission_types: content.allowed_submission_types,
      code_language: firstSlotLanguage ?? content.code_language,
      pdf_url: content.pdf_url,
      // Rubrics belong to exercises only; version always starts at 1 for a new content row.
      grading_rubric:
        content.content_type === "exercise" && content.gradingRubric
          ? nextGradingRubric(null, content.gradingRubric)
          : null,
      is_published: quizQuestions ? false : content.is_published,
      is_open_to_trial: content.is_open_to_trial,
      display_order: displayOrder,
    })
    .select()
    .single();

  if (error) {
    console.error("コンテンツ作成エラー:", error.message);
    return { data: null, error };
  }

  if (quizQuestions) {
    const quizError = await replaceQuizQuestions(supabase, data.id, quizQuestions);
    if (quizError) {
      // Leaving the row would publish a quiz with no questions. Nothing can reference a row created
      // a moment ago, so remove it outright (a soft-deleted half-made row would linger in lists)
      // and close the display_order gap the insert opened.
      const { error: rollbackError } = await supabase
        .from("learning_contents")
        .delete()
        .eq("id", data.id);
      if (rollbackError) {
        console.error("コンテンツ作成エラー（設問保存失敗後の取り消し）:", rollbackError.message);
      } else {
        const renumberError = await renumberSourceSiblingsAfterMove(
          supabase,
          "learning_contents",
          data.id,
          { column: "phase_id", value: content.phase_id }
        );
        if (renumberError) {
          console.error("コンテンツ作成エラー（取り消し後の再採番）:", renumberError.message);
        }
      }
      return { data: null, error: quizError };
    }

    if (content.is_published) {
      const { data: published, error: publishError } = await supabase
        .from("learning_contents")
        .update({ is_published: true })
        .eq("id", data.id)
        .select()
        .single();
      if (publishError) {
        // The quiz and its questions exist; only publishing failed. Return the draft so the caller
        // reports it as created, otherwise a retry would add a second copy.
        console.error("コンテンツ作成エラー（設問保存後の公開）:", publishError.message);
        return { data, error: null, publishFailed: true };
      }
      return { data: published, error: null };
    }
  }

  return { data, error: null };
}

/**
 * Creates contents one by one in array order, each at the end of its phase (bulk registration).
 * Not atomic: on the first failure it stops and reports what was already created, so the caller
 * can tell the admin which items to retry.
 */
export async function createContentsAtTail(
  items: Omit<CreateContentInput, "insertAfterId">[]
): Promise<{
  created: { id: number; title: string; isPublished: boolean }[];
  error: PostgrestError | null;
  failedIndex: number | null;
}> {
  const supabase = await createAdminSupabaseClient();
  const created: { id: number; title: string; isPublished: boolean }[] = [];

  for (const [index, item] of items.entries()) {
    let result: Awaited<ReturnType<typeof createContentWith>>;
    try {
      result = await createContentWith(supabase, { ...item, insertAfterId: "tail" });
    } catch (thrown) {
      // Report like any other failure so the already-created items are not lost from the response.
      console.error("コンテンツ一括作成エラー:", thrown);
      return {
        created,
        error: { message: String(thrown) } as PostgrestError,
        failedIndex: index,
      };
    }
    if (result.previewNotAllowed) {
      return {
        created,
        error: {
          message: result.previewNotAllowed,
          code: "23514",
          details: "",
          hint: "",
        } as PostgrestError,
        failedIndex: index,
      };
    }
    const { data, error } = result;
    if (error || !data) {
      return {
        created,
        error: error ?? ({ message: "no row returned" } as PostgrestError),
        failedIndex: index,
      };
    }
    created.push({ id: data.id, title: data.title, isPublished: Boolean(data.is_published) });
  }

  return { created, error: null, failedIndex: null };
}

/**
 * Replaces all questions of a quiz in one transaction (replace_quiz_questions RPC), so a failure
 * never leaves a partial set. Order follows the array.
 */
async function replaceQuizQuestions(
  supabase: AdminSupabaseClient,
  contentId: number,
  questions: QuizQuestionData[]
): Promise<PostgrestError | null> {
  const { error } = await supabase.rpc("replace_quiz_questions", {
    p_content_id: contentId,
    p_questions: questions,
  });
  if (error) {
    console.error("クイズ設問の保存エラー:", error.message);
  }
  return error;
}

/** Questions including answers, for the admin edit form only (service_role). */
export async function fetchQuizQuestionsForAdmin(
  contentId: number
): Promise<{ data: QuizQuestionData[] | null; error: PostgrestError | null }> {
  return selectQuizQuestions(await createAdminSupabaseClient(), contentId);
}

async function selectQuizQuestions(
  supabase: AdminSupabaseClient,
  contentId: number
): Promise<{ data: QuizQuestionData[] | null; error: PostgrestError | null }> {
  const { data, error } = await supabase
    .from("quiz_questions")
    .select("question_type, question, choices, correct_choices, model_answer, explanation, hint")
    .eq("content_id", contentId)
    .order("display_order", { ascending: true });

  if (error) {
    console.error("クイズ設問の取得エラー:", error.message);
    return { data: null, error };
  }

  return {
    data: data
      .filter((row) => isQuizQuestionType(row.question_type))
      .map((row) => ({
        ...row,
        question_type: row.question_type as QuizQuestionData["question_type"],
      })),
    error: null,
  };
}

/**
 * Same approach as updatePhase: display order is untouched if `insertAfterId` is omitted and
 * phase_id is unchanged; otherwise renumber the destination first and the source only after the
 * main UPDATE succeeds (see resequenceDestinationForUpdate). Uses createAdminSupabaseClient() for
 * sibling work for the same reason as createContent.
 */
type ContentUpdateResult = {
  error: PostgrestError | null;
  storageRemoved: boolean;
  /** Another save changed the rubric between the read and this write. */
  conflict?: boolean;
  /** Incoming keys reuse a number this rubric already issued. */
  keyReuse?: string[];
  /** Slots were sent without content_type onto a row that is not an exercise. */
  slotsNotAllowed?: boolean;
  /** show_preview / show_console cannot be stored for this layout or content type. */
  previewNotAllowed?: string;
  /**
   * Version stored by this save. Present only after the rubric write commits, so the editor can
   * keep locking the rows still on screen. null means the rubric was cleared.
   */
  gradingRubricVersion?: number | null;
};

/**
 * Rejects an explicit preview/console that the resolved layout cannot show. A title-only
 * update does not read the row. A partial body that omits the layout or the flags does.
 */
async function rejectIllegalPreviewSettings(
  supabase: AdminSupabaseClient,
  id: number,
  patch: Partial<LearningContent>
): Promise<string | null | "missing"> {
  const setsFlags = patch.show_preview !== undefined || patch.show_console !== undefined;
  const changesLayout =
    patch.submission_file_slots !== undefined ||
    patch.starter_files !== undefined ||
    patch.code_language !== undefined;
  // Clearing the scaffold while show_preview stays true must be rejected (#351).
  const changesScaffold = patch.preview_base_html !== undefined;
  if (!setsFlags && !changesLayout && !changesScaffold) {
    return null;
  }

  let contentType = patch.content_type;
  let slots = patch.submission_file_slots;
  let starter = patch.starter_files;
  let language = patch.code_language;
  let showPreview = patch.show_preview;
  let showConsole = patch.show_console;
  let previewBaseHtml = patch.preview_base_html;
  // Skip the row read only when every layout input, scaffold, and both flags are in the patch.
  // A partial layout (e.g. code_language alone) must merge omitted slots/starter/flags/scaffold
  // from the row, or an illegal true can be stored against the real DB layout.
  const complete =
    contentType === "exercise" &&
    patch.submission_file_slots !== undefined &&
    patch.starter_files !== undefined &&
    patch.code_language !== undefined &&
    patch.preview_base_html !== undefined &&
    patch.show_preview !== undefined &&
    patch.show_console !== undefined;
  if (!complete) {
    const { data, error } = await supabase
      .from("learning_contents")
      .select(
        "content_type, submission_file_slots, starter_files, code_language, preview_base_html, show_preview, show_console"
      )
      .eq("id", id)
      .eq("is_deleted", false)
      .maybeSingle();
    if (error || !data) {
      console.error("コンテンツ更新エラー（プレビュー設定）:", error?.message ?? "no row");
      return "missing";
    }
    // Prefer the type this request is moving to (video→exercise with flags only must not 400).
    const resolvedType = contentType ?? data.content_type;
    if (resolvedType !== "exercise") {
      return patch.show_preview != null || patch.show_console != null
        ? PREVIEW_EXERCISE_ONLY_MESSAGE
        : null;
    }
    contentType = "exercise";
    if (slots === undefined) {
      slots = data.submission_file_slots;
    }
    if (starter === undefined) {
      starter = data.starter_files;
    }
    if (language === undefined) {
      language = data.code_language;
    }
    if (previewBaseHtml === undefined) {
      previewBaseHtml = data.preview_base_html;
    }
    if (showPreview === undefined) {
      showPreview = data.show_preview;
    }
    if (showConsole === undefined) {
      showConsole = data.show_console;
    }
  }

  if (showPreview !== true && showConsole !== true) {
    return null;
  }
  return previewSettingsError({
    contentType: "exercise",
    files: resolveSubmissionFileSlots({
      submissionFileSlots: slots ?? null,
      starterFiles: Array.isArray(starter)
        ? (starter as { filename: string; language: string }[])
        : null,
      codeLanguage: language,
    }),
    showPreview: showPreview ?? null,
    showConsole: showConsole ?? null,
    previewBaseHtml: previewBaseHtml ?? null,
  });
}

export async function updateContent(
  id: number,
  content: Omit<Partial<LearningContent>, "grading_rubric"> & {
    insertAfterId?: number | null;
    quizQuestions?: QuizQuestionData[];
    /** undefined = leave as is, null = clear, object = save (version derived here). */
    gradingRubric?: GradingRubricInput | null;
    /**
     * Version the editor loaded. undefined = the caller has no form (lock against the row just
     * read). null or a number = that loaded version, so a stale form cannot overwrite a newer one.
     */
    loadedRubricVersion?: number | null;
  }
): Promise<ContentUpdateResult> {
  const supabase = await createAdminSupabaseClient();
  const { insertAfterId, quizQuestions, gradingRubric, loadedRubricVersion, ...patch } = content;
  // Zod only rejects slots / scaffold on a non-exercise when this request also sends content_type.
  // A slots-only or scaffold-only PUT would otherwise hit the exercise-only CHECK and come back as 500.
  if (
    (patch.submission_file_slots != null || patch.preview_base_html != null) &&
    patch.content_type === undefined
  ) {
    const { data: currentType, error: typeError } = await supabase
      .from("learning_contents")
      .select("content_type")
      .eq("id", id)
      .eq("is_deleted", false)
      .single();
    if (typeError || !currentType) {
      console.error("コンテンツ更新エラー（現在値取得）:", typeError?.message ?? "no row");
      return {
        error: typeError ?? {
          message: "コンテンツの現在値を取得できませんでした",
          details: "",
          hint: "",
          code: "PGRST116",
        },
        storageRemoved: true,
      };
    }
    if (currentType.content_type !== "exercise") {
      if (patch.submission_file_slots != null) {
        return { error: null, storageRemoved: true, slotsNotAllowed: true };
      }
      // preview_base_html-only PUT on a non-exercise would hit the CHECK as 500 (#351 review).
      return {
        error: null,
        storageRemoved: true,
        previewNotAllowed: "プレビューの土台 HTML は演習だけに指定できます",
      };
    }
  }
  if (patch.content_type !== undefined && patch.content_type !== "exercise") {
    patch.submission_file_slots = null;
    patch.preview_base_html = null;
    patch.show_preview = null;
    patch.show_console = null;
  } else {
    const previewRejection = await rejectIllegalPreviewSettings(supabase, id, patch);
    if (previewRejection === "missing") {
      return {
        error: {
          message: "コンテンツの現在値を取得できませんでした",
          details: "",
          hint: "",
          code: "PGRST116",
        } as PostgrestError,
        storageRemoved: true,
      };
    }
    if (previewRejection) {
      return { error: null, storageRemoved: true, previewNotAllowed: previewRejection };
    }
  }
  const firstSlotLanguage = parseSubmissionFileSlots(patch.submission_file_slots)?.[0]?.language;
  if (firstSlotLanguage) {
    patch.code_language = firstSlotLanguage;
  }

  if (patch.content_type !== "quiz" || !quizQuestions) {
    return updateContentRow(supabase, id, patch, insertAfterId, gradingRubric, loadedRubricVersion);
  }

  const { data: previous, error: previousError } = await selectQuizQuestions(supabase, id);
  if (previousError || !previous) {
    return { error: previousError, storageRemoved: true };
  }
  // The edit form always sends the questions. Replacing unchanged ones would renumber their ids,
  // and a learner answering at that moment would be graded against ids that no longer exist.
  if (sameQuizQuestions(previous, quizQuestions)) {
    return updateContentRow(supabase, id, patch, insertAfterId, gradingRubric, loadedRubricVersion);
  }

  // Questions go first so a failure here never leaves a quiz row with stale or no questions. If
  // the row update then fails, the previous questions are written back (best effort: the restore
  // can itself fail, which is only logged). replace_quiz_questions updates rows in place by
  // position, so neither the replace nor the restore renumbers the question ids.
  const quizError = await replaceQuizQuestions(supabase, id, quizQuestions);
  if (quizError) {
    return { error: quizError, storageRemoved: true };
  }
  const restorePrevious = async () => {
    const restoreError = await replaceQuizQuestions(supabase, id, previous);
    if (restoreError) {
      console.error("コンテンツ更新エラー（設問の復元）:", restoreError.message);
    }
  };
  try {
    const result = await updateContentRow(
      supabase,
      id,
      patch,
      insertAfterId,
      gradingRubric,
      loadedRubricVersion
    );
    // conflict and keyReuse leave the row unchanged but carry error: null. The questions were
    // already replaced, so those outcomes have to restore them too or the quiz and the row diverge.
    if (result.error || result.conflict || result.keyReuse) {
      await restorePrevious();
    }
    return result;
  } catch (thrown) {
    await restorePrevious();
    throw thrown;
  }
}

function sameQuizQuestions(a: QuizQuestionData[], b: QuizQuestionData[]): boolean {
  const normalize = (questions: QuizQuestionData[]) =>
    JSON.stringify(
      questions.map((q) => [
        q.question_type,
        q.question,
        q.choices,
        q.correct_choices,
        q.model_answer ?? null,
        q.explanation ?? null,
        q.hint ?? null,
      ])
    );
  return normalize(a) === normalize(b);
}

function writtenRowUpdatedAt(data: unknown): string | null {
  if (!Array.isArray(data) || data.length === 0) {
    return null;
  }
  const row = data[0];
  if (!row || typeof row !== "object" || !("updated_at" in row)) {
    return null;
  }
  const updatedAt = (row as { updated_at: unknown }).updated_at;
  return typeof updatedAt === "string" && updatedAt.length > 0 ? updatedAt : null;
}

async function updateContentRow(
  supabase: AdminSupabaseClient,
  id: number,
  basePatch: Omit<Partial<LearningContent>, "grading_rubric">,
  insertAfterId: number | null | undefined,
  gradingRubric: GradingRubricInput | null | undefined,
  loadedRubricVersion: number | null | undefined
): Promise<ContentUpdateResult> {
  const patch: Partial<LearningContent> = { ...basePatch };
  // A type change away from text/slide must clear the article. Leaving it set would restore the
  // old article the next time the row becomes a slide or text.
  if (patch.content_type !== undefined && !contentTypeStoresTextContent(patch.content_type)) {
    patch.text_content = null;
  }
  const movesAwayFromExercise =
    patch.content_type !== undefined && patch.content_type !== "exercise";
  // null clears, an object saves, and leaving exercise drops the rubric. undefined leaves it.
  const touchesRubric = movesAwayFromExercise || gradingRubric !== undefined;

  let destinationFilter: SiblingParentFilter = null;
  let sourceFilter: SiblingParentFilter = null;
  let parentChanged = false;

  // The pre-update values needed for the move decision (phase_id) and for deleting the old object
  // when pdf_url changes are fetched in one SELECT (issue #246). If it was fetched only for
  // pdf_url, a failure does not abort the update: continue with the old key unknown and report
  // storageRemoved: false (same as deleteContent).
  const needsCurrentPhase = insertAfterId !== undefined || patch.phase_id !== undefined;
  const needsCurrentPdf = patch.pdf_url !== undefined;
  let previousPdfUrl: string | null = null;
  let pdfFetchFailed = false;
  // Set whenever this write changes grading_rubric, including a clear. The UPDATE matches that
  // version (a deleted rubric keeps its version as a tombstone; NULL only if the row never had a
  // rubric) so a stale form cannot overwrite a newer rubric or republish an old key.
  let expectedRubricVersion: number | null | undefined;
  // The versioned write commits before resequence. If a later step fails, put these back;
  // otherwise a quiz keeps the new type and a wiped rubric while its questions are restored.
  // submission_file_slots is set only when this save nulls it in that same UPDATE: restoring the
  // type without the layout would drop a file list that has no starter_files to rebuild it.
  let rubricSnapshot: {
    grading_rubric: LearningContent["grading_rubric"];
    content_type: LearningContent["content_type"];
    submission_file_slots?: LearningContent["submission_file_slots"];
    preview_base_html?: LearningContent["preview_base_html"];
    show_preview?: LearningContent["show_preview"];
    show_console?: LearningContent["show_console"];
  } | null = null;
  let rubricWriteCommitted = false;
  let committedRubricVersion: number | null | undefined;
  let committedRubricValue: LearningContent["grading_rubric"] = null;
  // The rubric UPDATE's updated_at. Only needed when the row had no rubric before this save and
  // the committed value is NULL: IS NULL alone would also match a later save that left it NULL.
  let committedRubricUpdatedAt: string | null = null;
  if (needsCurrentPhase || needsCurrentPdf || touchesRubric) {
    const { data: current, error: currentError } = await supabase
      .from("learning_contents")
      .select(
        "phase_id, pdf_url, grading_rubric, content_type, submission_file_slots, preview_base_html, show_preview, show_console"
      )
      .eq("id", id)
      .eq("is_deleted", false)
      .single();
    if (currentError || !current) {
      console.error("コンテンツ更新エラー（現在値取得）:", currentError?.message ?? "no row");
      // The rubric version can't be derived without the stored rubric, so fail rather than guess.
      if (needsCurrentPhase || touchesRubric) {
        return {
          error: currentError ?? {
            message: "コンテンツの現在値を取得できませんでした",
            details: "",
            hint: "",
            code: "PGRST116",
          },
          storageRemoved: true,
        };
      }
      pdfFetchFailed = true;
    } else {
      previousPdfUrl = current.pdf_url;
      if (touchesRubric) {
        // A rubric belongs to exercises only: judge the type the row will have after this update,
        // so switching a stored video to exercise keeps the rubric sent with it.
        const stored = parseStoredGradingRubric(current.grading_rubric);
        // zod can reject a row the CHECK allows (too many requirements, a duplicate key). The
        // version is still in the JSON; treating that as NULL makes `IS NULL` match nothing and
        // every later save 409s.
        const lockVersion = getGradingRubricVersion(current.grading_rubric);
        if (current.grading_rubric != null && lockVersion == null) {
          return {
            error: {
              message: "保存済みの採点基準を読み取れませんでした",
              details: "",
              hint: "",
              code: "PGRST116",
            } as PostgrestError,
            storageRemoved: true,
          };
        }
        // The version just read only closes the gap until this UPDATE. A form opened on an older
        // version would otherwise be applied on top of the newer row.
        if (loadedRubricVersion !== undefined && loadedRubricVersion !== lockVersion) {
          return { error: null, storageRemoved: true, conflict: true };
        }
        const resultingType = patch.content_type ?? current.content_type;
        // zod can reject a CHECK-valid row. Reuse still has to see those keys, or a removed
        // r{n} can name a different requirement while old reviews still point at it.
        // The form projection drops non-string keys and turns a non-string description into "".
        // Using it as the "unchanged" baseline would keep the old version while replacing the
        // criteria that past reviews stored under that version.
        const unparsedBasis =
          stored == null && lockVersion != null
            ? {
                version: lockVersion,
                requirements: toRubricFormRows(current.grading_rubric),
                max_key_number: getRubricMaxKeyNumber(current.grading_rubric),
              }
            : null;
        const basis = stored ?? unparsedBasis;
        if (gradingRubric && resultingType === "exercise") {
          const reused = basis
            ? reusedRequirementKeys(
                basis,
                gradingRubric.requirements.map((requirement) => requirement.key)
              )
            : [];
          if (reused.length > 0) {
            return { error: null, storageRemoved: true, keyReuse: reused };
          }
          const drafted = nextGradingRubric(basis, gradingRubric);
          patch.grading_rubric =
            unparsedBasis != null && lockVersion != null
              ? { ...drafted, version: Math.max(drafted.version, lockVersion + 1) }
              : drafted;
        } else {
          // Clearing (or leaving exercise) keeps the version and key history as a tombstone
          // instead of NULL, so the next rubric can't restart at v1 / r1 (#344).
          patch.grading_rubric = clearedGradingRubric(basis);
        }
        rubricSnapshot = {
          grading_rubric: current.grading_rubric,
          content_type: current.content_type,
        };
        if (movesAwayFromExercise) {
          rubricSnapshot.submission_file_slots = current.submission_file_slots ?? null;
          rubricSnapshot.preview_base_html = current.preview_base_html ?? null;
          rubricSnapshot.show_preview = current.show_preview ?? null;
          rubricSnapshot.show_console = current.show_console ?? null;
        }
        expectedRubricVersion = lockVersion;
      }
      if (needsCurrentPhase) {
        const destinationPhaseId = patch.phase_id ?? current.phase_id;
        parentChanged = destinationPhaseId !== current.phase_id;
        destinationFilter = { column: "phase_id", value: destinationPhaseId };
        sourceFilter = { column: "phase_id", value: current.phase_id };
      }
    }
  }

  // Version check before sibling display_order writes. A lost race must not leave duplicate
  // orders, and content_type moves with the rubric so the exercise-only CHECK still holds
  // (a rubric written onto a video row, or a type change that leaves a rubric behind, fails).
  if (expectedRubricVersion !== undefined) {
    const rubricPayload: Partial<LearningContent> = {
      grading_rubric: patch.grading_rubric ?? null,
    };
    if (patch.content_type !== undefined) {
      rubricPayload.content_type = patch.content_type;
      // The slots CHECK rejects a non-exercise row that still has a layout, so the clear has to
      // ride this UPDATE. A later statement would run after the type has already changed.
      if (patch.content_type !== "exercise") {
        rubricPayload.submission_file_slots = null;
        // preview_base_html is exercise-only (CHECK); clear with the type change like slots.
        rubricPayload.preview_base_html = null;
        rubricPayload.show_preview = null;
        rubricPayload.show_console = null;
      }
    }
    let rubricUpdate = supabase
      .from("learning_contents")
      .update(rubricPayload)
      .eq("id", id)
      .eq("is_deleted", false);
    if (expectedRubricVersion === null) {
      rubricUpdate = rubricUpdate.is("grading_rubric", null);
    } else {
      rubricUpdate = rubricUpdate.eq("grading_rubric->>version", String(expectedRubricVersion));
    }
    const { data: rubricRows, error: rubricError } = await rubricUpdate.select("id, updated_at");
    if (rubricError) {
      console.error("コンテンツ更新エラー:", rubricError.message);
      return { error: rubricError, storageRemoved: true };
    }
    if (Array.isArray(rubricRows) && rubricRows.length === 0) {
      return { error: null, storageRemoved: true, conflict: true };
    }
    if (rubricPayload.submission_file_slots === null) {
      delete patch.submission_file_slots;
    }
    if (rubricPayload.preview_base_html === null) {
      delete patch.preview_base_html;
    }
    if (rubricPayload.show_preview === null) {
      delete patch.show_preview;
      delete patch.show_console;
    }
    rubricWriteCommitted = true;
    // The editor's next save has to lock this write, not a version a later refresh might load
    // for different rows.
    committedRubricVersion = getGradingRubricVersion(rubricPayload.grading_rubric);
    committedRubricValue = rubricPayload.grading_rubric ?? null;
    committedRubricUpdatedAt = writtenRowUpdatedAt(rubricRows);
    delete patch.grading_rubric;
    delete patch.content_type;
  }

  const restoreRubricWrite = async () => {
    if (!rubricWriteCommitted || !rubricSnapshot || committedRubricVersion === undefined) {
      return;
    }
    // Only clearing a row that never had a rubric has no version (clearing a real rubric leaves a
    // tombstone with one). IS NULL also matches a later save that left the rubric empty, and the
    // snapshot would put the previous rubric back. updated_at moves on that UPDATE.
    if (committedRubricVersion === null && !committedRubricUpdatedAt) {
      console.error("コンテンツ更新エラー（採点基準の復元）: 削除の時刻が取れないため戻さない");
      return;
    }
    // Match the version this save wrote. Another save can commit a newer rubric before
    // resequence or the remaining UPDATE fails; an unconditional snapshot write replaces it.
    // The row had no rubric before this save, but writing NULL over the rubric it holds now would
    // be turned into a tombstone by the DB trigger anyway. Write that tombstone explicitly so
    // the stored value is what we expect (the version moves on; the form must reload).
    const restoreValue =
      rubricSnapshot.grading_rubric == null && committedRubricValue != null
        ? clearedGradingRubric(parseStoredGradingRubric(committedRubricValue))
        : rubricSnapshot.grading_rubric;
    let restore = supabase
      .from("learning_contents")
      .update({ ...rubricSnapshot, grading_rubric: restoreValue })
      .eq("id", id)
      .eq("is_deleted", false);
    if (committedRubricVersion === null) {
      restore = restore.is("grading_rubric", null);
    } else {
      restore = restore.eq("grading_rubric->>version", String(committedRubricVersion));
    }
    if (committedRubricUpdatedAt) {
      restore = restore.eq("updated_at", committedRubricUpdatedAt);
    }
    const { data: restoredRows, error: restoreError } = await restore.select("id");
    if (restoreError) {
      console.error("コンテンツ更新エラー（採点基準の復元）:", restoreError.message);
      return;
    }
    if (Array.isArray(restoredRows) && restoredRows.length === 0) {
      console.error(
        "コンテンツ更新エラー（採点基準の復元）: より新しい保存が先に入ったため戻さない"
      );
    }
  };

  // InvalidInsertAfterIdError is thrown, not returned, and it happens after the rubric
  // write has committed. A returned error restores above; a throw has to restore here too,
  // or the quiz catch puts the old questions back onto the new type and a wiped rubric.
  try {
    const resequenced = await resequenceDestinationForUpdate(
      supabase,
      "learning_contents",
      id,
      destinationFilter,
      parentChanged,
      insertAfterId
    );
    if (resequenced.error) {
      console.error("コンテンツ更新エラー（再採番）:", resequenced.error.message);
      await restoreRubricWrite();
      return { error: resequenced.error, storageRemoved: true };
    }

    const updatePayload =
      resequenced.displayOrder !== undefined
        ? { ...patch, display_order: resequenced.displayOrder }
        : patch;

    // The rubric (and content_type, when this save changes it) was already written under the
    // version predicate. Filtering this update on the old version would match 0 rows.
    if (Object.keys(updatePayload).length > 0) {
      const { data: updatedRows, error } = await supabase
        .from("learning_contents")
        .update(updatePayload)
        .eq("id", id)
        .select("updated_at");
      if (error) {
        console.error("コンテンツ更新エラー:", error.message);
        await restoreRubricWrite();
        return { error, storageRemoved: true };
      }
      // A throw after this UPDATE still has to match the row this save last wrote.
      const stamped = writtenRowUpdatedAt(updatedRows);
      if (stamped) {
        committedRubricUpdatedAt = stamped;
      }
    }

    if (parentChanged) {
      const sourceError = await renumberSourceSiblingsAfterMove(
        supabase,
        "learning_contents",
        id,
        sourceFilter
      );
      if (sourceError) {
        console.error("コンテンツ更新エラー（移動元の再採番）:", sourceError.message);
        return { error: sourceError, storageRemoved: true };
      }
    }

    // Delete the old object (if unreferenced elsewhere) only when the normalized pdf_url key
    // actually changed. PUT always sends pdf_url (null for non-slides), so updates that keep the
    // same key (title edits, overwriting the same folder/number) must not delete anything. If the
    // pre-fetch failed the old key is unknown, so skip deletion and report false.
    let storageRemoved = true;
    if (needsCurrentPdf) {
      if (pdfFetchFailed) {
        storageRemoved = false;
      } else {
        const previousKey = toSlideObjectKey(previousPdfUrl);
        const nextKey = toSlideObjectKey(patch.pdf_url ?? null);
        if (previousKey !== null && previousKey !== nextKey) {
          storageRemoved = await removeUnreferencedSlideObjects(supabase, [previousKey]);
        }
      }
    }

    return {
      error: null,
      storageRemoved,
      ...(committedRubricVersion !== undefined
        ? { gradingRubricVersion: committedRubricVersion }
        : {}),
    };
  } catch (thrown) {
    await restoreRubricWrite();
    throw thrown;
  }
}

/**
 * Applies one update to many contents. `.eq("is_deleted", false)` prevents re-operating on
 * deleted rows.
 * For bulk `is_deleted: true`, unreferenced Storage objects are removed after the rows are
 * soft-deleted (issue #145).
 */
export async function bulkUpdateContents(
  ids: number[],
  patch: Partial<LearningContent>
): Promise<{ error: PostgrestError | null; updated: number; storageRemoved: boolean }> {
  const supabase = await createAdminSupabaseClient();

  const isBulkDelete = patch.is_deleted === true;
  // On fetch failure (null) the targets are unknown, so report storageRemoved: false.
  const targetPdfUrls = isBulkDelete ? await fetchPdfUrlsByContentIds(supabase, ids) : [];
  let storageRemoved = targetPdfUrls !== null;

  const { data, error } = await supabase
    .from("learning_contents")
    .update(patch)
    .in("id", ids)
    .eq("is_deleted", false)
    .select("id");

  if (error) {
    console.error("コンテンツ一括更新エラー:", error.message);
    return { error, updated: 0, storageRemoved };
  }

  const updated = data?.length ?? 0;
  if (isBulkDelete && targetPdfUrls !== null && targetPdfUrls.length > 0) {
    storageRemoved = await removeUnreferencedSlideObjects(supabase, targetPdfUrls);
  }

  return { error: null, updated, storageRemoved };
}

export async function deleteContent(
  id: number
): Promise<{ error: PostgrestError | null; storageRemoved: boolean }> {
  const supabase = await createAdminSupabaseClient();

  // On fetch failure (null) the targets are unknown, so report storageRemoved: false.
  const targetPdfUrls = await fetchPdfUrlsByContentIds(supabase, [id]);
  let storageRemoved = targetPdfUrls !== null;

  const { error } = await supabase
    .from("learning_contents")
    .update({ is_deleted: true })
    .eq("id", id);

  if (error) {
    console.error("コンテンツ削除エラー:", error.message);
    return { error, storageRemoved };
  }

  if (targetPdfUrls !== null && targetPdfUrls.length > 0) {
    storageRemoved = await removeUnreferencedSlideObjects(supabase, targetPdfUrls);
  }

  return { error: null, storageRemoved };
}

export async function fetchAllUsers(): Promise<{
  data: ManageUserListItem[] | null;
  error: PostgrestError | null;
}> {
  const supabase = await createAdminSupabaseClient();

  const { data, error } = await supabase
    .from("users")
    .select(MANAGE_USER_LIST_SELECT)
    .eq("is_deleted", false)
    .order("created_at", { ascending: false });

  if (error) {
    console.error("ユーザー一覧取得エラー:", error.message);
    return { data: null, error };
  }

  return { data: data as ManageUserListItem[], error: null };
}

/**
 * Users with a current Stripe subscription row and the plan of that contract (for the badge in
 * /admin/users; plan is null when the mirror has no billing_interval yet).
 * stripe_subscriptions has one row per user that survives cancellation, so rows with no recorded
 * subscription (NON_CURRENT_SUBSCRIPTION_STATUSES: terminal states and Checkout in progress) are
 * excluded.
 */
export async function fetchStripeSubscribedUsers(): Promise<{
  data: { userId: number; plan: SubscriptionPlan | null }[] | null;
  error: PostgrestError | null;
}> {
  const supabase = await createAdminSupabaseClient();

  const { data, error } = await supabase
    .from("stripe_subscriptions")
    .select("user_id, billing_interval")
    .not("status", "in", `(${NON_CURRENT_SUBSCRIPTION_STATUSES.join(",")})`);

  if (error) {
    console.error("サブスク契約ユーザー一覧取得エラー:", error.message);
    return { data: null, error };
  }

  return {
    data: data.map((row) => ({
      userId: row.user_id,
      plan: planOfBillingInterval(row.billing_interval),
    })),
    error: null,
  };
}

/**
 * Single-user version of the subscription check used to lock approval / membership-type changes.
 * Same NON_CURRENT_SUBSCRIPTION_STATUSES rule as fetchStripeSubscribedUsers(), using
 * fetchStripeSubscriptionByUserId() (stripe-server.ts) to query one user. Admin can read other
 * users' rows via RLS (stripe_subscriptions SELECT policy).
 */
export async function isUserCurrentlySubscribed(userId: number): Promise<{
  data: boolean | null;
  error: PostgrestError | null;
}> {
  const { data, error } = await fetchStripeSubscriptionByUserId(userId);

  if (error) {
    return { data: null, error };
  }

  return {
    data: data !== null && !NON_CURRENT_SUBSCRIPTION_STATUSES.includes(data.status),
    error: null,
  };
}

/**
 * Approves the user and sets the membership type (community / general).
 * Re-approving an already active user is rejected: it also overwrites the membership type, so a
 * stale screen would reset a configured type to the default (change it via
 * changeMembershipType()). A pre-SELECT check would race between concurrent requests and fail
 * open on SELECT errors, so the condition is folded into the UPDATE to make it atomic.
 * The service_role client bypasses RLS, so `is_deleted = false` must be explicit.
 * @returns updated: whether a row changed. false means already active, missing, or deleted.
 *   approvedAt: the approval time written to `updated_at`, used as the dedup key of the approval
 *   email.
 */
export async function approveUser(
  userId: number,
  membershipType: MembershipType
): Promise<
  | { error: PostgrestError | null; updated: false; approvedAt: null }
  | { error: null; updated: true; approvedAt: string }
> {
  const supabase = await createAdminSupabaseClient();
  const approvedAt = new Date().toISOString();

  const { data, error } = await supabase
    .from("users")
    .update({
      status: USER_STATUS.ACTIVE,
      membership_type: membershipType,
      updated_at: approvedAt,
    })
    .eq("id", userId)
    .eq("is_deleted", false)
    .neq("status", USER_STATUS.ACTIVE)
    .select("id");

  if (error) {
    console.error("ユーザー承認エラー:", error.message);
    return { error, updated: false, approvedAt: null };
  }

  if ((data?.length ?? 0) === 0) {
    return { error: null, updated: false, approvedAt: null };
  }
  return { error: null, updated: true, approvedAt };
}

/**
 * Rejects the user; rejected users have no membership type, so it is reset to NULL.
 * Admins cannot be rejected (same admin protection as change_role). A pre-SELECT would race and
 * fail open on SELECT errors, so the condition is folded into the UPDATE (same approach as
 * approveUser()).
 * The service_role client bypasses RLS, so `is_deleted = false` must be explicit. Returns
 * updated: false if the target is an admin, missing, or deleted.
 */
export async function rejectUser(
  userId: number
): Promise<{ error: PostgrestError | null; updated: boolean }> {
  const supabase = await createAdminSupabaseClient();

  const { data, error } = await supabase
    .from("users")
    .update({
      status: USER_STATUS.REJECTED,
      membership_type: null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", userId)
    .eq("is_deleted", false)
    .neq("role", USER_ROLE.ADMIN)
    .select("id");

  if (error) {
    console.error("ユーザー却下エラー:", error.message);
    return { error, updated: false };
  }

  return { error: null, updated: (data?.length ?? 0) > 0 };
}

/**
 * Changes the role; admins cannot be changed (prevents demotion/mistakes). The condition is
 * folded into the UPDATE for atomicity, for the same reason as rejectUser(). Only active users
 * are eligible (docs/specification.md 2.7).
 */
export async function changeUserRole(
  userId: number,
  role: "member" | "maintainer" | "admin"
): Promise<{ error: PostgrestError | null; updated: boolean }> {
  const supabase = await createAdminSupabaseClient();

  const { data, error } = await supabase
    .from("users")
    .update({ role, updated_at: new Date().toISOString() })
    .eq("id", userId)
    .eq("is_deleted", false)
    .eq("status", USER_STATUS.ACTIVE)
    .neq("role", USER_ROLE.ADMIN)
    .select("id");

  if (error) {
    console.error("ユーザーロール変更エラー:", error.message);
    return { error, updated: false };
  }

  return { error: null, updated: (data?.length ?? 0) > 0 };
}

/**
 * Changes the membership type of an active user; `status` is not touched (independent of
 * approveUser(), whose design makes re-approval after rejection re-pick the type). The condition
 * is folded into the UPDATE for atomicity (see changeUserRole()). Only active users are eligible
 * (docs/specification.md 2.7). Whether a Stripe-subscribed user may be changed is decided by the
 * caller (API route).
 */
export async function changeMembershipType(
  userId: number,
  membershipType: MembershipType
): Promise<{ error: PostgrestError | null; updated: boolean }> {
  const supabase = await createAdminSupabaseClient();

  const { data, error } = await supabase
    .from("users")
    .update({ membership_type: membershipType, updated_at: new Date().toISOString() })
    .eq("id", userId)
    .eq("is_deleted", false)
    .eq("status", USER_STATUS.ACTIVE)
    .select("id");

  if (error) {
    console.error("ユーザー会員種別変更エラー:", error.message);
    return { error, updated: false };
  }

  return { error: null, updated: (data?.length ?? 0) > 0 };
}

interface StudentProgress {
  /** Manage UI hides PII; email stays on /admin/users only (#414). */
  user: Pick<UserType, "id" | "display_name">;
  totalContents: number;
  completedContents: number;
  lastActivity: string | null;
}

/**
 * Return row type of RPC get_students_progress_summary(). Generated types mark `last_activity`
 * non-null, but completed_at is nullable so it can actually be null (e.g. every row has no
 * completion time); overridden explicitly here.
 */
interface StudentProgressSummaryRow {
  user_id: number;
  completed_count: number;
  last_activity: string | null;
}

export async function fetchStudentsProgress(): Promise<{
  data: StudentProgress[] | null;
  error: PostgrestError | null;
}> {
  const supabase = await createServerSupabaseClient();

  const [usersResult, contentsCountResult] = await Promise.all([
    supabase
      .from("users")
      .select("id, display_name")
      .eq("status", USER_STATUS.ACTIVE)
      .eq("is_deleted", false)
      .order("display_name"),
    supabase
      .from("learning_contents")
      .select("id", { count: "exact", head: true })
      .eq("is_published", true)
      .eq("is_deleted", false),
  ]);

  const { data: users, error: usersError } = usersResult;
  const { count: totalContents, error: contentsCountError } = contentsCountResult;

  if (usersError) {
    console.error("ユーザー一覧取得エラー:", usersError.message);
    return { data: null, error: usersError };
  }

  // Keep the student list even if the total cannot be fetched: log only (totalContents treated as
  // 0).
  if (contentsCountError) {
    console.error("公開コンテンツ総数取得エラー:", contentsCountError.message);
  }

  // Per-user completion counts and last activity come from RPC get_students_progress_summary
  // (GROUP BY user_id in the DB; see migrations) (#83). On failure return completedCount 0 and
  // keep the student list.
  // RPC results are also subject to PostgREST db-max-rows (default 1000), so page with range like
  // the old user_progress implementation (stable order via the RPC's ORDER BY user_id and
  // .order()).
  const progressByUser = new Map<number, { completedCount: number; lastActivity: string | null }>();
  if ((users ?? []).length > 0) {
    const pageSize = 1000;
    let offset = 0;
    let hasMore = true;
    while (hasMore) {
      // completed_at is nullable and max() returns NULL when all are NULL, so last_activity can
      // be null (generated types say non-null). .overrideTypes() breaks postgrest-js type
      // inference when used alongside other .from().select() calls in this function and fails the
      // build, so cast the awaited result directly.
      const { data: progressSummary, error: progressError } = (await supabase
        .rpc("get_students_progress_summary")
        .order("user_id")
        .range(offset, offset + pageSize - 1)) as unknown as {
        data: StudentProgressSummaryRow[] | null;
        error: PostgrestError | null;
      };

      if (progressError) {
        console.error("受講生進捗取得エラー:", progressError.message);
        progressByUser.clear();
        break;
      }

      const rows = progressSummary ?? [];
      for (const row of rows) {
        progressByUser.set(row.user_id, {
          completedCount: row.completed_count,
          lastActivity: row.last_activity,
        });
      }

      // Stop conditions (#196 + review):
      // - empty page: stop (mainly to avoid fetching past the last page)
      // - full pageSize: continue (avoid missing rows beyond 1000)
      // - short page but progressByUser.size < users.length: continue (guards db-max-rows lowered
      //   below pageSize; students with zero progress are absent from the RPC, so only then one
      //   empty page can occur)
      offset += rows.length;
      const activeUserCount = (users ?? []).length;
      hasMore =
        rows.length > 0 && (rows.length >= pageSize || progressByUser.size < activeUserCount);
    }
  }

  const studentsProgress: StudentProgress[] = (users ?? []).map((user) => {
    const progress = progressByUser.get(user.id);
    return {
      user,
      totalContents: totalContents || 0,
      completedContents: progress?.completedCount ?? 0,
      lastActivity: progress?.lastActivity ?? null,
    };
  });

  return { data: studentsProgress, error: null };
}

interface ManageCounts {
  /**
   * `status = active` and `is_deleted = false` (same denominator as content engagement).
   * Role is not filtered — matches the pre-#468 dashboard definition.
   */
  students: number;
  submissions: number;
  /** Non-deleted rows, published or not: these describe the structure admins maintain. */
  themes: number;
  phases: number;
  contents: number;
}

/**
 * Summary strip for /manage (#468). Head + count only; a failed count is 0 so the dashboard
 * still renders. Students and submissions use service_role: maintainers no longer SELECT `users`
 * (#414), and submissions embed users for other screens. Structure counts use the user JWT.
 */
export async function fetchManageCounts(): Promise<{
  data: ManageCounts;
  error: PostgrestError | null;
}> {
  const supabase = await createServerSupabaseClient();
  const admin = await createAdminSupabaseClient();

  const [themes, phases, contents, students, submissions] = await Promise.all([
    supabase
      .from("learning_themes")
      .select("id", { count: "exact", head: true })
      .eq("is_deleted", false),
    supabase
      .from("learning_phases")
      .select("id", { count: "exact", head: true })
      .eq("is_deleted", false),
    supabase
      .from("learning_contents")
      .select("id", { count: "exact", head: true })
      .eq("is_deleted", false),
    admin
      .from("users")
      .select("id", { count: "exact", head: true })
      .eq("status", USER_STATUS.ACTIVE)
      .eq("is_deleted", false),
    admin.from("submissions").select("id", { count: "exact", head: true }),
  ]);

  const firstError =
    themes.error ?? phases.error ?? contents.error ?? students.error ?? submissions.error ?? null;
  if (firstError) {
    console.error("管理ダッシュボード件数取得エラー:", firstError.message);
  }

  return {
    data: {
      themes: themes.count ?? 0,
      phases: phases.count ?? 0,
      contents: contents.count ?? 0,
      students: students.count ?? 0,
      submissions: submissions.count ?? 0,
    },
    error: firstError,
  };
}

function toFunnelCount(value: number | string | null | undefined): number {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

// createAdminSupabaseClient is SupabaseClient without the Database generic (schema becomes
// never otherwise). rpc() is then any, and noImplicitAny rejects the map callback.
interface WeeklyFunnelRpcRow {
  week_start: string;
  signups: number | string;
  activated: number | string;
  upgraded: number | string;
  ended: number | string;
  paid_total: number | string;
}

/**
 * Weekly funnel for /manage. The RPC is SECURITY INVOKER, but stripe_subscriptions
 * SELECT is self-or-admin, so a maintainer JWT would undercount upgraded/ended.
 * Check admin/maintainer first, then call with service_role. Do not widen that SELECT
 * policy: maintainers should see aggregates, not every Stripe customer id.
 * A failure returns an empty list so the rest of the dashboard still renders.
 * `weeks` must already be allowlist-resolved (`resolveWeeklyFunnelWeeks`); RPC still clamps 1–104.
 */
export async function fetchWeeklyFunnel(weeks: number = WEEKLY_FUNNEL_WEEKS): Promise<{
  data: WeeklyFunnelRow[];
  error: string | null;
}> {
  const resolvedWeeks = resolveWeeklyFunnelWeeks(String(weeks));
  try {
    const { userRole } = await getServerAuth();
    if (!checkContentPermissions(userRole)) {
      return { data: [], error: null };
    }

    const supabase = await createAdminSupabaseClient();
    const { data, error } = (await supabase.rpc("get_weekly_funnel", {
      weeks: resolvedWeeks,
    })) as unknown as {
      data: WeeklyFunnelRpcRow[] | null;
      error: PostgrestError | null;
    };
    if (error) {
      console.error("週次ファネル取得エラー:", error.message);
      return { data: [], error: WEEKLY_FUNNEL_FETCH_ERROR };
    }

    const rows = (data ?? []).map((row) => ({
      weekStart: row.week_start,
      signups: toFunnelCount(row.signups),
      activated: toFunnelCount(row.activated),
      upgraded: toFunnelCount(row.upgraded),
      ended: toFunnelCount(row.ended),
      paidTotal: toFunnelCount(row.paid_total),
    }));
    rows.sort((a, b) => a.weekStart.localeCompare(b.weekStart));
    return { data: rows, error: null };
  } catch (error) {
    console.error("週次ファネル取得エラー:", error);
    return { data: [], error: WEEKLY_FUNNEL_FETCH_ERROR };
  }
}

const ENGAGEMENT_PAGE_SIZE = 1000;

export const CONTENT_ENGAGEMENT_FETCH_ERROR = "コンテンツ別の取り組み状況を取得できませんでした";

type EngagementContentRow = {
  id: number;
  title: string;
  content_type: ContentType;
  display_order: number;
  phase: {
    id: number;
    name: string;
    display_order: number;
    theme: {
      id: number;
      name: string;
      display_order: number;
    } | null;
  } | null;
};

/**
 * Theme → phase → content engagement for /manage (#468). Denominator matches fetchManageCounts
 * (active, not deleted). Only published, non-deleted contents under published parents.
 * Progress / submissions use the user JWT (admin/maintainer RLS); student IDs use service_role.
 * Failure returns null data so other dashboard blocks still render.
 */
export async function fetchContentEngagementStats(): Promise<{
  data: ContentEngagementResult | null;
  error: string | null;
}> {
  try {
    const { userRole } = await getServerAuth();
    if (!checkContentPermissions(userRole)) {
      return { data: null, error: null };
    }

    const supabase = await createServerSupabaseClient();
    const admin = await createAdminSupabaseClient();

    const [studentsResult, contentsResult] = await Promise.all([
      admin
        .from("users")
        .select("id")
        .eq("status", USER_STATUS.ACTIVE)
        .eq("is_deleted", false)
        .order("id"),
      supabase
        .from("learning_contents")
        .select(
          "id, title, content_type, display_order, phase:learning_phases!inner(id, name, display_order, is_published, is_deleted, theme:learning_themes!inner(id, name, display_order, is_published, is_deleted))"
        )
        .eq("is_published", true)
        .eq("is_deleted", false)
        .eq("phase.is_published", true)
        .eq("phase.is_deleted", false)
        .eq("phase.theme.is_published", true)
        .eq("phase.theme.is_deleted", false)
        .order("id"),
    ]);

    if (studentsResult.error) {
      console.error("取り組み状況: 受講生取得エラー:", studentsResult.error.message);
      return { data: null, error: CONTENT_ENGAGEMENT_FETCH_ERROR };
    }
    if (contentsResult.error) {
      console.error("取り組み状況: コンテンツ取得エラー:", contentsResult.error.message);
      return { data: null, error: CONTENT_ENGAGEMENT_FETCH_ERROR };
    }

    const studentRows = [...(studentsResult.data ?? [])];
    // PostgREST max-rows: page student ids if the first page is full.
    if (studentRows.length >= ENGAGEMENT_PAGE_SIZE) {
      let offset = ENGAGEMENT_PAGE_SIZE;
      for (;;) {
        const { data: more, error } = await admin
          .from("users")
          .select("id")
          .eq("status", USER_STATUS.ACTIVE)
          .eq("is_deleted", false)
          .order("id")
          .range(offset, offset + ENGAGEMENT_PAGE_SIZE - 1);
        if (error) {
          console.error("取り組み状況: 受講生取得エラー:", error.message);
          return { data: null, error: CONTENT_ENGAGEMENT_FETCH_ERROR };
        }
        const page = more ?? [];
        studentRows.push(...page);
        if (page.length < ENGAGEMENT_PAGE_SIZE) break;
        offset += page.length;
      }
    }

    const contentRows = (contentsResult.data ?? []) as unknown as EngagementContentRow[];
    if (contentRows.length >= ENGAGEMENT_PAGE_SIZE) {
      let offset = ENGAGEMENT_PAGE_SIZE;
      for (;;) {
        const { data: more, error } = await supabase
          .from("learning_contents")
          .select(
            "id, title, content_type, display_order, phase:learning_phases!inner(id, name, display_order, is_published, is_deleted, theme:learning_themes!inner(id, name, display_order, is_published, is_deleted))"
          )
          .eq("is_published", true)
          .eq("is_deleted", false)
          .eq("phase.is_published", true)
          .eq("phase.is_deleted", false)
          .eq("phase.theme.is_published", true)
          .eq("phase.theme.is_deleted", false)
          .order("id")
          .range(offset, offset + ENGAGEMENT_PAGE_SIZE - 1);
        if (error) {
          console.error("取り組み状況: コンテンツ取得エラー:", error.message);
          return { data: null, error: CONTENT_ENGAGEMENT_FETCH_ERROR };
        }
        const page = (more ?? []) as unknown as EngagementContentRow[];
        contentRows.push(...page);
        if (page.length < ENGAGEMENT_PAGE_SIZE) break;
        offset += page.length;
      }
    }

    const studentIds = new Set(studentRows.map((row) => row.id));
    const studentTotal = studentIds.size;

    const contentsMeta = contentRows.flatMap((row) => {
      const phase = row.phase;
      const theme = phase?.theme;
      if (!phase || !theme) return [];
      return [
        {
          id: row.id,
          title: row.title,
          content_type: row.content_type,
          display_order: row.display_order,
          phase_id: phase.id,
          phase_name: phase.name,
          phase_order: phase.display_order,
          theme_id: theme.id,
          theme_name: theme.name,
          theme_order: theme.display_order,
        },
      ];
    });

    const contentIdSet = new Set(contentsMeta.map((c) => c.id));
    const exerciseIds = contentsMeta.filter((c) => c.content_type === "exercise").map((c) => c.id);

    const progressRows: ProgressAggRow[] = [];
    for (let offset = 0; ; offset += ENGAGEMENT_PAGE_SIZE) {
      const { data, error } = await supabase
        .from("user_progress")
        .select("content_id, user_id, is_completed, last_viewed_at")
        .order("content_id")
        .order("user_id")
        .range(offset, offset + ENGAGEMENT_PAGE_SIZE - 1);
      if (error) {
        console.error("取り組み状況: 進捗取得エラー:", error.message);
        return { data: null, error: CONTENT_ENGAGEMENT_FETCH_ERROR };
      }
      const page = (data ?? []) as ProgressAggRow[];
      for (const row of page) {
        if (contentIdSet.has(row.content_id)) {
          progressRows.push(row);
        }
      }
      if (page.length < ENGAGEMENT_PAGE_SIZE) break;
    }

    const submissionRows: SubmissionAggRow[] = [];
    if (exerciseIds.length > 0) {
      for (let offset = 0; ; offset += ENGAGEMENT_PAGE_SIZE) {
        const { data, error } = await supabase
          .from("submissions")
          .select("content_id, user_id, ai_reviews(passed)")
          .in("content_id", exerciseIds)
          .order("content_id")
          .order("user_id")
          .order("id")
          .range(offset, offset + ENGAGEMENT_PAGE_SIZE - 1);
        if (error) {
          console.error("取り組み状況: 提出取得エラー:", error.message);
          return { data: null, error: CONTENT_ENGAGEMENT_FETCH_ERROR };
        }
        const page = (data ?? []) as unknown as {
          content_id: number;
          user_id: number;
          ai_reviews: { passed: boolean | null } | { passed: boolean | null }[] | null;
        }[];
        for (const row of page) {
          const review = Array.isArray(row.ai_reviews) ? row.ai_reviews[0] : row.ai_reviews;
          submissionRows.push({
            content_id: row.content_id,
            user_id: row.user_id,
            passed: review?.passed ?? null,
          });
        }
        if (page.length < ENGAGEMENT_PAGE_SIZE) break;
      }
    }

    return {
      data: buildContentEngagement(
        contentsMeta,
        studentIds,
        progressRows,
        submissionRows,
        studentTotal
      ),
      error: null,
    };
  } catch (error) {
    console.error("取り組み状況取得エラー:", error);
    return { data: null, error: CONTENT_ENGAGEMENT_FETCH_ERROR };
  }
}
