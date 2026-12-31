import type { PostgrestError } from "@supabase/supabase-js";
import { USER_STATUS } from "@/app/constants/user";
import { compareGroupLevel } from "@/app/lib/content-grouping";
import {
  buildThemeContentOrder,
  type NavigationContent,
  type NavigationPhase,
} from "@/app/lib/content-navigation";
import type { ContinueLearningContent } from "@/app/lib/continue-learning";
import {
  applyMainCourseNestedThemeFilters,
  orderContentsAcrossThemes,
} from "@/app/lib/published-theme-tree";
import { checkContentPermissions } from "@/app/services/auth/permissions";
import type {
  BreadcrumbPhase,
  ContentType,
  Json,
  LearningContent,
  LearningContentWithBreadcrumb,
  LearningPhase,
  LearningPhaseWithBreadcrumb,
  LearningTheme,
  UserRoleType,
  UserStatusType,
} from "@/app/types";
import { createAdminSupabaseClient, createServerSupabaseClient } from "./supabase-server";

export {
  fetchContentRequiresReviewPass,
  fetchContentReviewPassUnachievable,
  fetchExerciseReviewPassState,
  fetchUserHasPassingReview,
} from "./review-pass-server";

/** Visible content fields used by POST /api/submissions slot and starter checks. */
export type VisibleLearningContent = {
  code_language: string;
  submission_file_slots: Json | null;
  starter_files: Json | null;
};

/**
 * Content + phase/theme published hierarchy filters shared by isContentVisible() and
 * fetchVisibleContentForSubmission(). Select strings stay separate (id-only vs slot columns).
 * Constrained to eq-capable builders; cast through a shallow eq-chain so nested !inner
 * PostgREST builder generics do not explode (TS2589). Returns Q so callers keep maybeSingle typing.
 */
function applyVisibleHierarchyFilters<Q extends { eq: unknown }>(query: Q): Q {
  type EqChain = { eq: (column: string, value: boolean) => EqChain };
  const chained = query as unknown as EqChain;
  return chained
    .eq("is_published", true)
    .eq("is_deleted", false)
    .eq("phase.is_published", true)
    .eq("phase.is_deleted", false)
    .eq("phase.theme.is_published", true)
    .eq("phase.theme.is_deleted", false) as unknown as Q;
}

/** Excludes heavy text columns (body, instructions, model answer, hints). */
export const LEARNING_CONTENT_LIST_COLUMNS =
  "id, phase_id, title, content_type, video_url, pdf_url, is_open_to_trial, is_published, is_deleted, display_order, created_at, updated_at";

/** Parent-table columns for breadcrumbs / membership checks; the DETAIL constants compose these. */
export const BREADCRUMB_THEME_COLUMNS = "id, name, is_published, is_deleted";
export const BREADCRUMB_PHASE_COLUMNS = `id, theme_id, name, is_appendix, is_published, is_deleted, theme:learning_themes(${BREADCRUMB_THEME_COLUMNS})`;

export const LEARNING_PHASE_DETAIL_COLUMNS = `*, theme:learning_themes(${BREADCRUMB_THEME_COLUMNS})`;

/**
 * Every learner-facing column except grading_rubric and reference_answer. `*` fails for
 * anon/authenticated after table SELECT is replaced by a column grant that omits these columns:
 * a column-level REVOKE does not hide them while table SELECT remains. reference_answer is read
 * after a submission through fetchExerciseReferenceAnswer(). Typed as `*` so the nested phase
 * embed does not blow the type checker's instantiation depth.
 */
export const LEARNING_CONTENT_DETAIL_COLUMN_LIST = `id, phase_id, title, content_type, video_url, pdf_url, text_content, description, exercise_instructions, hint, allowed_submission_types, code_language, starter_files, submission_file_slots, preview_base_html, show_preview, show_console, is_open_to_trial, is_published, is_deleted, display_order, created_at, updated_at, phase:learning_phases(${BREADCRUMB_PHASE_COLUMNS})`;
export const LEARNING_CONTENT_DETAIL_COLUMNS =
  LEARNING_CONTENT_DETAIL_COLUMN_LIST as unknown as "*";

/**
 * Unless admin / maintainer, restrict to is_published = true (issue #68 preview). Insert after
 * each fetcher's `.eq("is_deleted", false)`. theme/phase use select("*"), so PostgREST type
 * inference is shallow and the column constraint can be written directly.
 */
function applyPublishedFilterUnlessManager<
  Q extends { eq(column: "is_published", value: boolean): Q },
>(query: Q, userRole: UserRoleType | null): Q {
  return checkContentPermissions(userRole) ? query : query.eq("is_published", true);
}

type ServerSupabaseClient = Awaited<ReturnType<typeof createServerSupabaseClient>>;

/** Shared cancel token so theme-tree failure/empty stops in-flight progress paging. */
type ProgressPagingControl = { abandoned: boolean };

const PROGRESS_PAGE_SIZE = 1000;

type CompletedProgressIdRow = {
  content_id: number;
};

type CompletedProgressWithAtRow = {
  content_id: number;
  completed_at: string | null;
};

/**
 * Page completed user_progress rows (PostgREST max rows defaults to 1000). Stops when
 * control.abandoned is set (caller marks that when the theme tree fails or has no contents).
 * On query error returns [] so callers can still render the theme list.
 * withCompletedAt true includes completed_at for continue-learning; false is id-only for counts.
 */
async function fetchCompletedProgressPages(
  supabase: ServerSupabaseClient,
  userId: number,
  withCompletedAt: true,
  control: ProgressPagingControl,
  errorLabel: string
): Promise<CompletedProgressWithAtRow[]>;
async function fetchCompletedProgressPages(
  supabase: ServerSupabaseClient,
  userId: number,
  withCompletedAt: false,
  control: ProgressPagingControl,
  errorLabel: string
): Promise<CompletedProgressIdRow[]>;
async function fetchCompletedProgressPages(
  supabase: ServerSupabaseClient,
  userId: number,
  withCompletedAt: boolean,
  control: ProgressPagingControl,
  errorLabel: string
): Promise<CompletedProgressIdRow[] | CompletedProgressWithAtRow[]> {
  const rows: CompletedProgressWithAtRow[] = [];
  // PostgREST ParserError typing cannot discriminate a boolean-driven select string; pin the
  // wider column set and narrow the return via overloads for callers.
  const select = withCompletedAt ? "content_id, completed_at" : "content_id";
  for (let offset = 0; !control.abandoned; offset += PROGRESS_PAGE_SIZE) {
    const { data: progress, error: progressError } = await supabase
      .from("user_progress")
      .select(select as "content_id, completed_at")
      .eq("user_id", userId)
      .eq("is_completed", true)
      .order("content_id")
      .range(offset, offset + PROGRESS_PAGE_SIZE - 1);

    if (progressError) {
      console.error(`${errorLabel}:`, progressError.message);
      return [];
    }

    rows.push(...(progress ?? []));
    if (!progress || progress.length < PROGRESS_PAGE_SIZE) {
      break;
    }
  }

  // CompletedProgressWithAtRow[] is assignable to CompletedProgressIdRow[]; id-only path never
  // selected completed_at, so no need to remap rows.
  return rows;
}

/** Rows with last_viewed_at for continue-learning (#396). Paged like completed progress. */
async function fetchLastViewedProgressPages(
  supabase: ServerSupabaseClient,
  userId: number,
  control: ProgressPagingControl,
  errorLabel: string
): Promise<Map<number, number>> {
  const lastViewedAtByContentId = new Map<number, number>();
  for (let offset = 0; !control.abandoned; offset += PROGRESS_PAGE_SIZE) {
    const { data: progress, error: progressError } = await supabase
      .from("user_progress")
      .select("content_id, last_viewed_at")
      .eq("user_id", userId)
      .not("last_viewed_at", "is", null)
      .order("content_id")
      .range(offset, offset + PROGRESS_PAGE_SIZE - 1);

    if (progressError) {
      console.error(`${errorLabel}:`, progressError.message);
      return new Map();
    }

    for (const row of progress ?? []) {
      if (row.last_viewed_at) {
        lastViewedAtByContentId.set(row.content_id, Date.parse(row.last_viewed_at));
      }
    }
    if (!progress || progress.length < PROGRESS_PAGE_SIZE) {
      break;
    }
  }
  return lastViewedAtByContentId;
}

/** admin / maintainer also get unpublished themes as preview (issue #68). */
export async function fetchPublishedThemes(userRole: UserRoleType | null = null): Promise<{
  data: LearningTheme[] | null;
  error: PostgrestError | null;
}> {
  const supabase = await createServerSupabaseClient();

  const query = applyPublishedFilterUnlessManager(
    supabase.from("learning_themes").select("*").eq("is_deleted", false),
    userRole
  );
  const { data, error } = await query.order("display_order");

  if (error) {
    console.error("テーマ一覧取得エラー:", error.message);
    return { data: null, error };
  }

  return { data, error: null };
}

/**
 * Not the generated RPC type: it marks every column non-null, but description / image_url /
 * hero_image_url / display_order can be NULL. hero_image_url is optional because a DB without the
 * #680 migration does not return it.
 */
export type ComingSoonTheme = Pick<LearningTheme, "id" | "name" | "description" | "image_url"> & {
  hero_image_url?: string | null;
  display_order: number | null;
};

/**
 * Unpublished themes flagged as coming soon, headings only (#593). Goes through the
 * get_coming_soon_themes() RPC instead of widening learning_themes RLS, which would leak
 * unpublished themes into the tree / progress queries that rely on RLS for learners. Managers
 * already see these rows via fetchPublishedThemes, so callers skip this for them. Errors degrade
 * to an empty list: the section is decorative and must not break /learn.
 */
export async function fetchComingSoonThemes(): Promise<ComingSoonTheme[]> {
  const supabase = await createServerSupabaseClient();
  const { data, error } = await supabase.rpc("get_coming_soon_themes");
  if (error) {
    console.error("準備中テーマ取得エラー:", error.message);
    return [];
  }
  return data ?? [];
}

/** Phase heading of a coming-soon theme (#678). description can be NULL, unlike the RPC type. */
export type ComingSoonPhase = Pick<
  LearningPhase,
  "id" | "theme_id" | "name" | "description" | "is_appendix"
>;

/**
 * Phase headings of every coming-soon theme, already in display order (#678). An RPC for the same
 * reason as fetchComingSoonThemes(). Errors (including a DB without the function yet) degrade to an
 * empty list, which leaves the cards closed as before.
 */
export async function fetchComingSoonPhases(): Promise<ComingSoonPhase[]> {
  const supabase = await createServerSupabaseClient();
  const { data, error } = await supabase.rpc("get_coming_soon_phases");
  if (error) {
    console.error("準備中テーマのフェーズ取得エラー:", error.message);
    return [];
  }
  return data ?? [];
}

export interface ThemeProgressSummary {
  theme: LearningTheme;
  totalContents: number;
  completedContents: number;
}

export interface HomeLearningData {
  summaries: ThemeProgressSummary[];
  orderedContents: ContinueLearningContent[];
  completedContentIds: Set<number>;
  completedAtByContentId: Map<number, number>;
  lastViewedAtByContentId: Map<number, number>;
}

/** Nested tree for home: full theme row plus ordered phase/content fields. */
type HomeLearningNestedTheme = LearningTheme & {
  phases: {
    id: number;
    name: string;
    display_order: number | null;
    contents: {
      id: number;
      title: string;
      content_type: ContentType;
      display_order: number | null;
      phase_id: number;
    }[];
  }[];
};

const HOME_LEARNING_THEME_SELECT =
  "*, phases:learning_phases(id, name, display_order, contents:learning_contents(id, title, content_type, display_order, phase_id))";

/**
 * Home-page only: one nested theme tree (ordered contents) + one user_progress page walk with
 * completed_at. Derives both theme progress summaries and continue-learning inputs so the two
 * cannot drift. Count-only callers must use fetchThemeProgressSummaries() instead — that path
 * selects content ids only and skips buildThemeContentOrder(). Uses the user session (RLS), never
 * service_role. Admin/maintainer still only see published contents so cards match the progress
 * denominators. A failed progress query returns empty completions so the theme list still renders.
 */
export async function fetchHomeLearningData(userId: number): Promise<{
  data: HomeLearningData | null;
  error: PostgrestError | null;
}> {
  const supabase = await createServerSupabaseClient();

  // Completed rows without a content_id `.in()` filter: the numerator is settled by per-theme Set
  // matching, and serializing every content ID into the query string would exceed URL length limits
  // as the catalog grows. Paged via fetchCompletedProgressPages. Independent of the theme tree, so
  // it starts together with it and is awaited only when the tree has contents. It never rejects (a
  // failure falls back to empty so the theme list still renders), so leaving it unawaited is safe.
  // control.abandoned is set when the tree query fails or is empty, so paging stops.
  const progressControl: ProgressPagingControl = { abandoned: false };
  const viewsControl: ProgressPagingControl = { abandoned: false };
  const progressPromise = (async () => {
    try {
      const rows = await fetchCompletedProgressPages(
        supabase,
        userId,
        true,
        progressControl,
        "ホーム学習データの進捗取得エラー"
      );
      const completedContentIds = new Set<number>();
      const completedAtByContentId = new Map<number, number>();
      for (const row of rows) {
        completedContentIds.add(row.content_id);
        if (row.completed_at) {
          completedAtByContentId.set(row.content_id, Date.parse(row.completed_at));
        }
      }
      return { completedContentIds, completedAtByContentId };
    } catch (error) {
      console.error("ホーム学習データの進捗取得エラー:", error);
      return { completedContentIds: new Set<number>(), completedAtByContentId: new Map() };
    }
  })();
  const viewsPromise = (async () => {
    try {
      return await fetchLastViewedProgressPages(
        supabase,
        userId,
        viewsControl,
        "ホーム学習データの閲覧取得エラー"
      );
    } catch (error) {
      console.error("ホーム学習データの閲覧取得エラー:", error);
      return new Map<number, number>();
    }
  })();

  const { data: themes, error: themesError } = await applyMainCourseNestedThemeFilters(
    supabase.from("learning_themes").select(HOME_LEARNING_THEME_SELECT)
  ).order("display_order");

  if (themesError) {
    progressControl.abandoned = true;
    viewsControl.abandoned = true;
    console.error("ホーム学習データのテーマ取得エラー:", themesError.message);
    return { data: null, error: themesError };
  }

  const nestedThemes = (themes ?? []) as unknown as HomeLearningNestedTheme[];

  const themeContents = nestedThemes.map(({ phases, ...theme }) => ({
    theme,
    contentIds: phases.flatMap((phase) => phase.contents.map((content) => content.id)),
  }));

  const orderedContents: ContinueLearningContent[] = orderContentsAcrossThemes(nestedThemes).map(
    ({ themeId, themeName, content, raw }) => ({
      id: content.id,
      title: content.title,
      contentType: raw.content_type,
      themeId,
      themeName,
      phaseId: content.phaseId,
    })
  );

  const hasContents = themeContents.some((t) => t.contentIds.length > 0);

  // An empty tree has nothing to count: stop paging instead of reading pages nobody uses.
  if (!hasContents) {
    progressControl.abandoned = true;
    viewsControl.abandoned = true;
  }
  const [progress, lastViewedAtByContentId] = hasContents
    ? await Promise.all([progressPromise, viewsPromise])
    : [
        { completedContentIds: new Set<number>(), completedAtByContentId: new Map() },
        new Map<number, number>(),
      ];

  const summaries = themeContents.map(({ theme, contentIds }) => ({
    theme,
    totalContents: contentIds.length,
    completedContents: contentIds.filter((id) => progress.completedContentIds.has(id)).length,
  }));

  return {
    data: {
      summaries,
      orderedContents,
      completedContentIds: progress.completedContentIds,
      completedAtByContentId: progress.completedAtByContentId,
      lastViewedAtByContentId,
    },
    error: null,
  };
}

/** Theme row from a nested select (phase -> content IDs). */
type ThemeWithNestedContents = LearningTheme & {
  phases: { id: number; contents: { id: number }[] }[];
};

/**
 * One theme's published-content counts for certificate issuance. Prefer this over
 * fetchThemeProgressSummaries() on the progress / review hot path so intermediate completions do
 * not page every theme and every completed row. Uses the same published nested filters; completion
 * is a COUNT on that theme's content ids only (a single theme stays well under URL length limits).
 */
export async function fetchThemeProgressSummary(
  userId: number,
  themeId: number
): Promise<{
  data: ThemeProgressSummary | null;
  error: PostgrestError | null;
}> {
  const supabase = await createServerSupabaseClient();
  const { data: themeRow, error: themeError } = await applyMainCourseNestedThemeFilters(
    supabase
      .from("learning_themes")
      .select("*, phases:learning_phases(id, contents:learning_contents(id))")
      .eq("id", themeId)
  ).maybeSingle();

  if (themeError) {
    console.error("テーマ進捗サマリー（単一）取得エラー:", themeError.message);
    return { data: null, error: themeError };
  }
  if (!themeRow) {
    return { data: null, error: null };
  }

  const { phases, ...theme } = themeRow as ThemeWithNestedContents;
  const contentIds = phases.flatMap((phase) => phase.contents.map((content) => content.id));
  if (contentIds.length === 0) {
    return { data: { theme, totalContents: 0, completedContents: 0 }, error: null };
  }

  const { count, error: progressError } = await supabase
    .from("user_progress")
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId)
    .eq("is_completed", true)
    .in("content_id", contentIds);

  if (progressError) {
    console.error("テーマ進捗サマリー（単一）の完了数取得エラー:", progressError.message);
    return { data: null, error: progressError };
  }

  return {
    data: {
      theme,
      totalContents: contentIds.length,
      completedContents: count ?? 0,
    },
    error: null,
  };
}

/**
 * Count-only theme progress for /learn, /certificates, and issueCertificateIfEligible(). Selects
 * content ids only — not the home tree (titles, types, display_order, completed_at, ordered
 * contents). Home must call fetchHomeLearningData() instead. Hot-path issuance for one theme uses
 * fetchThemeProgressSummary() instead.
 */
export async function fetchThemeProgressSummaries(userId: number): Promise<{
  data: ThemeProgressSummary[] | null;
  error: PostgrestError | null;
}> {
  const supabase = await createServerSupabaseClient();

  // Completed content IDs without a content_id `.in()` filter: the numerator is settled by
  // per-theme Set matching, and serializing every content ID into the query string would exceed
  // URL length limits as the catalog grows. Paged via fetchCompletedProgressPages(withCompletedAt: false).
  // Independent of the theme tree, so it starts together with it and is awaited only when the
  // tree has contents. It never rejects (a failure falls back to an empty set so the theme list
  // still renders), so leaving it unawaited is safe. control.abandoned stops paging when the tree
  // fails or is empty.
  const progressControl: ProgressPagingControl = { abandoned: false };
  const progressPromise = (async () => {
    try {
      const rows = await fetchCompletedProgressPages(
        supabase,
        userId,
        false,
        progressControl,
        "テーマ進捗サマリーの進捗取得エラー"
      );
      return new Set(rows.map((row) => row.content_id));
    } catch (error) {
      console.error("テーマ進捗サマリーの進捗取得エラー:", error);
      return new Set<number>();
    }
  })();

  const { data: themes, error: themesError } = await applyMainCourseNestedThemeFilters(
    supabase
      .from("learning_themes")
      .select("*, phases:learning_phases(id, contents:learning_contents(id))")
  ).order("display_order");

  if (themesError) {
    progressControl.abandoned = true;
    console.error("テーマ進捗サマリー取得エラー:", themesError.message);
    return { data: null, error: themesError };
  }

  const themeContents = (themes as ThemeWithNestedContents[]).map(({ phases, ...theme }) => ({
    theme,
    contentIds: phases.flatMap((phase) => phase.contents.map((content) => content.id)),
  }));

  const hasContents = themeContents.some((t) => t.contentIds.length > 0);

  // An empty tree has nothing to count: stop paging instead of reading pages nobody uses.
  if (!hasContents) {
    progressControl.abandoned = true;
  }
  const completedIds = hasContents ? await progressPromise : new Set<number>();

  const data = themeContents.map(({ theme, contentIds }) => ({
    theme,
    totalContents: contentIds.length,
    completedContents: contentIds.filter((id) => completedIds.has(id)).length,
  }));

  return { data, error: null };
}

/** admin / maintainer also get unpublished themes as preview (issue #68). */
export async function fetchThemeById(
  themeId: number,
  userRole: UserRoleType | null = null
): Promise<{
  data: LearningTheme | null;
  error: PostgrestError | null;
}> {
  const supabase = await createServerSupabaseClient();

  const query = applyPublishedFilterUnlessManager(
    supabase.from("learning_themes").select("*").eq("id", themeId).eq("is_deleted", false),
    userRole
  );
  // Not single(): learners open coming-soon themes (#678), whose row RLS hides, and that normal
  // visit must not be logged as an error.
  const { data, error } = await query.maybeSingle();

  if (error) {
    console.error("テーマ詳細取得エラー:", error.message);
    return { data: null, error };
  }

  return { data, error: null };
}

/** admin / maintainer also get unpublished phases as preview (issue #68). */
export async function fetchPhasesByThemeId(
  themeId: number,
  userRole: UserRoleType | null = null
): Promise<{
  data: LearningPhase[] | null;
  error: PostgrestError | null;
}> {
  const supabase = await createServerSupabaseClient();

  const query = applyPublishedFilterUnlessManager(
    supabase.from("learning_phases").select("*").eq("theme_id", themeId).eq("is_deleted", false),
    userRole
  );
  const { data, error } = await query.order("display_order");

  if (error) {
    console.error("テーマ別フェーズ一覧取得エラー:", error.message);
    return { data: null, error };
  }

  return { data, error: null };
}

export async function fetchPublishedPhases(): Promise<{
  data: LearningPhase[] | null;
  error: PostgrestError | null;
}> {
  const supabase = await createServerSupabaseClient();

  const { data, error } = await supabase
    .from("learning_phases")
    .select("*")
    .eq("is_published", true)
    .eq("is_deleted", false)
    .order("display_order");

  if (error) {
    console.error("フェーズ一覧取得エラー:", error.message);
    return { data: null, error };
  }

  return { data, error: null };
}

/** admin / maintainer also get unpublished phases as preview (issue #68). */
export async function fetchPhaseById(
  phaseId: number,
  userRole: UserRoleType | null = null
): Promise<{
  data: LearningPhase | null;
  error: PostgrestError | null;
}> {
  const supabase = await createServerSupabaseClient();

  const query = applyPublishedFilterUnlessManager(
    supabase.from("learning_phases").select("*").eq("id", phaseId).eq("is_deleted", false),
    userRole
  );
  const { data, error } = await query.single();

  if (error) {
    console.error("フェーズ詳細取得エラー:", error.message);
    return { data: null, error };
  }

  return { data, error: null };
}

/**
 * Minimal content summary for the locked view (no body columns). Fetched with service_role so
 * titles of trial-locked contents are available. is_published drives the unpublished badge for
 * admin / maintainer preview.
 */
export type ContentVisibilitySummary = Pick<
  LearningContent,
  "id" | "title" | "content_type" | "display_order" | "is_open_to_trial" | "is_published"
> & { phase_id: number };

/**
 * Shared lock decision for trial users (status='trial') on the course tree (phase page) and the
 * content detail page.
 */
export function isContentLockedForUser(
  userStatus: UserStatusType | null,
  isOpenToTrial: boolean
): boolean {
  return userStatus === USER_STATUS.TRIAL && !isOpenToTrial;
}

/**
 * Whether the content is visible to the given client (caller's auth context); used by the
 * progress / quiz / AI review APIs (specification 4.1/5.1). Lightweight id-only select — starter
 * JSON is not needed here.
 * Checks `is_published = true AND is_deleted = false` for the content AND its phase and
 * theme. The learning_contents SELECT RLS allows admin / maintainer unconditionally, so checking
 * only the content row would let them record progress, submit, or request AI review for
 * soft-deleted contents or contents under unpublished parents. False if any level is unpublished
 * or deleted, regardless of role (issue #68 default).
 */
export async function isContentVisible(
  supabase: Awaited<ReturnType<typeof createServerSupabaseClient>>,
  contentId: number
): Promise<boolean> {
  // Select string must be a literal for the Supabase client's type parser (no template concat).
  const { data, error } = await applyVisibleHierarchyFilters(
    supabase
      .from("learning_contents")
      .select("id, phase:learning_phases!inner(theme:learning_themes!inner(id))")
      .eq("id", contentId)
  ).maybeSingle();

  if (error) {
    // Stay fail-closed (treat as invisible) but let logs distinguish a DB failure from truly
    // invisible.
    console.error("コンテンツ可視性チェックエラー:", error.message);
  }

  return !!data;
}

/**
 * Visibility check plus the columns POST /api/submissions needs to resolve the file layout, in
 * one round-trip. Same published hierarchy filters as isContentVisible(); returns null when
 * invisible. submission_file_slots is a learner column; it is not part of the service_role
 * summary allowlist.
 */
export async function fetchVisibleContentForSubmission(
  supabase: Awaited<ReturnType<typeof createServerSupabaseClient>>,
  contentId: number
): Promise<VisibleLearningContent | null> {
  const { data, error } = await applyVisibleHierarchyFilters(
    supabase
      .from("learning_contents")
      .select(
        "code_language, submission_file_slots, starter_files, phase:learning_phases!inner(theme:learning_themes!inner(id))"
      )
      .eq("id", contentId)
  ).maybeSingle();

  if (error) {
    console.error("コンテンツ可視性チェックエラー:", error.message);
  }

  if (!data) {
    return null;
  }

  return {
    code_language: data.code_language,
    submission_file_slots: data.submission_file_slots,
    starter_files: data.starter_files,
  };
}

export interface VisibleContentForChat {
  id: number;
  title: string;
  content_type: ContentType;
  text_content: string | null;
  exercise_instructions: string | null;
  hint: string | null;
  starter_files: Json | null;
  phaseName: string | null;
  themeName: string | null;
}

/**
 * Same published-hierarchy filters as isContentVisible() (null = invisible), with the columns the
 * シンラビ chat may put in its prompt. Normal client only: reference_answer / grading_rubric are
 * not granted to learners and must never reach the chat (#569).
 */
export async function fetchVisibleContentForChat(
  supabase: Awaited<ReturnType<typeof createServerSupabaseClient>>,
  contentId: number
): Promise<VisibleContentForChat | null> {
  const { data, error } = await applyVisibleHierarchyFilters(
    supabase
      .from("learning_contents")
      .select(
        "id, title, content_type, text_content, exercise_instructions, hint, starter_files, phase:learning_phases!inner(name, theme:learning_themes!inner(name))"
      )
      .eq("id", contentId)
  ).maybeSingle();

  if (error) {
    console.error("コンテンツ可視性チェックエラー:", error.message);
  }
  if (!data) {
    return null;
  }

  // The embed is many-to-one, but the type parser types !inner embeds as arrays.
  const phase = data.phase as unknown as { name: string; theme: { name: string } | null } | null;
  return {
    id: data.id,
    title: data.title,
    content_type: data.content_type as ContentType,
    text_content: data.text_content,
    exercise_instructions: data.exercise_instructions,
    hint: data.hint,
    starter_files: data.starter_files,
    phaseName: phase?.name ?? null,
    themeName: phase?.theme?.name ?? null,
  };
}

export interface VisibleContentForReviewList {
  id: number;
  content_type: ContentType;
  text_content: string | null;
  exercise_instructions: string | null;
  code_language: string;
}

/**
 * Same published-hierarchy filters as isContentVisible() (null = invisible), with what the review
 * list opens in place (#624). Normal client: RLS also hides trial-locked contents, and the model
 * answer / rubric columns are not granted to learners (the answer goes through its RPC).
 */
export async function fetchVisibleContentForReviewList(
  supabase: Awaited<ReturnType<typeof createServerSupabaseClient>>,
  contentId: number
): Promise<VisibleContentForReviewList | null> {
  const { data, error } = await applyVisibleHierarchyFilters(
    supabase
      .from("learning_contents")
      .select(
        "id, content_type, text_content, exercise_instructions, code_language, phase:learning_phases!inner(theme:learning_themes!inner(id))"
      )
      .eq("id", contentId)
  ).maybeSingle();

  if (error) {
    console.error("コンテンツ可視性チェックエラー:", error.message);
  }
  if (!data) {
    return null;
  }

  return {
    id: data.id,
    content_type: data.content_type as ContentType,
    text_content: data.text_content,
    exercise_instructions: data.exercise_instructions,
    code_language: data.code_language,
  };
}

/**
 * Whether the content and its phase / theme are all published and not deleted. Used in
 * admin / maintainer preview for the "unpublished" badge and for showing the complete button /
 * submission form (a published content under an unpublished or deleted parent counts as preview;
 * issue #68).
 * fetchContentById() does not filter parents' is_deleted (`.eq("is_deleted", false)` applies only
 * to the content), so check here explicitly. Otherwise the UI shows the complete button while
 * isContentVisible() always returns 403. The argument is only the published flags: learner detail
 * does not select grading_rubric, so requiring the full row would claim that column is present.
 */
export function isContentFullyPublished(
  content: Pick<LearningContentWithBreadcrumb, "is_published" | "phase">
): boolean {
  return content.is_published && isPhaseHierarchyPublished(content.phase);
}

/**
 * Whether phase and theme are all published and not deleted. Also false when RLS nulls an
 * embedded parent (unpublished for students).
 * On the content detail page, check this for member / trial users BEFORE the lock decision (issue
 * #242): the locked-view summary comes from the service_role path and only checks the content
 * row's is_published, so checking later would leak titles and breadcrumbs under an unpublished
 * theme.
 */
export function isPhaseHierarchyPublished(phase: BreadcrumbPhase | null | undefined): boolean {
  const theme = phase?.theme;

  return (
    phase?.is_published === true &&
    phase?.is_deleted === false &&
    theme?.is_published === true &&
    theme?.is_deleted === false
  );
}

/**
 * Column allowlist for the student-facing service_role path (invariant in AGENTS.md /
 * specification 2.6): only `id, title, content_type, display_order, is_open_to_trial, phase_id`,
 * without `is_published`. Extending it would expose extra columns because service_role bypasses
 * RLS; keep it separate from the admin / maintainer path.
 */
const CONTENT_VISIBILITY_SUMMARY_COLUMNS =
  "id, title, content_type, display_order, is_open_to_trial, phase_id";

/** PostgREST default per-request limit; page with range so truncation does not drop rows. */
const POSTGREST_MAX_ROWS = 1000;

async function collectPagedRows<T>(
  fetchPage: (
    from: number,
    to: number
  ) => Promise<{ data: T[] | null; error: PostgrestError | null }>
): Promise<{ data: T[] | null; error: PostgrestError | null }> {
  const rows: T[] = [];
  for (let offset = 0; ; offset += POSTGREST_MAX_ROWS) {
    const { data, error } = await fetchPage(offset, offset + POSTGREST_MAX_ROWS - 1);
    if (error) {
      return { data: null, error };
    }
    const page = data ?? [];
    rows.push(...page);
    if (page.length < POSTGREST_MAX_ROWS) {
      break;
    }
  }
  return { data: rows, error: null };
}

/**
 * Summaries (title, type, order, trial flag) of published contents for the given phase IDs.
 * Uses service_role because RLS hides trial-closed contents from the normal client. Used for the
 * course-tree lock view and the content detail existence check (404 vs locked; specification
 * 2.6). service_role bypasses RLS, so is_published / is_deleted MUST be filtered and body columns
 * (text_content etc.) never selected. Select only CONTENT_VISIBILITY_SUMMARY_COLUMNS and fill
 * `is_published` with a constant `true` (paired with the `.eq("is_published", true)` below;
 * revisit both together).
 * Order is display_order then id (same tie-break as compareGroupLevel). Page with range past
 * PostgREST's 1000-row limit: otherwise cutting the whole theme by display_order can drop the
 * current phase's rows and the detail page 404s with `summary` not found.
 */
export async function fetchContentVisibilitySummariesByPhaseIds(phaseIds: number[]): Promise<{
  data: ContentVisibilitySummary[] | null;
  error: PostgrestError | null;
}> {
  if (phaseIds.length === 0) {
    return { data: [], error: null };
  }

  const supabase = await createAdminSupabaseClient();
  const { data, error } = await collectPagedRows(async (from, to) => {
    const result = await supabase
      .from("learning_contents")
      .select(CONTENT_VISIBILITY_SUMMARY_COLUMNS)
      .in("phase_id", phaseIds)
      .eq("is_published", true)
      .eq("is_deleted", false)
      .order("display_order")
      .order("id")
      .range(from, to);
    return { data: result.data, error: result.error };
  });

  if (error) {
    console.error("コンテンツ可視性サマリー取得エラー:", error.message);
    return { data: null, error };
  }

  const summaries = (data ?? []).map((content) => ({ ...content, is_published: true as const }));
  return { data: summaries, error: null };
}

/**
 * Summaries including unpublished ones via the normal client; admin / maintainer preview only
 * (issue #68). RLS (is_published = true OR admin/maintainer role) means only they actually get
 * unpublished rows.
 * No service_role here, so `is_published` (for the badge) may be selected; the service_role
 * allowlist does not apply. is_deleted must still be filtered because the admin / maintainer
 * SELECT RLS ignores it.
 */
async function fetchContentSummariesByPhaseIdsForManager(phaseIds: number[]): Promise<{
  data: ContentVisibilitySummary[] | null;
  error: PostgrestError | null;
}> {
  if (phaseIds.length === 0) {
    return { data: [], error: null };
  }

  const supabase = await createServerSupabaseClient();
  const { data, error } = await collectPagedRows(async (from, to) => {
    const result = await supabase
      .from("learning_contents")
      .select("id, title, content_type, display_order, is_open_to_trial, is_published, phase_id")
      .in("phase_id", phaseIds)
      .eq("is_deleted", false)
      .order("display_order")
      .order("id")
      .range(from, to);
    return { data: result.data, error: result.error };
  });

  if (error) {
    console.error("コンテンツサマリー取得エラー（管理者向け）:", error.message);
    return { data: null, error };
  }

  return { data: data as ContentVisibilitySummary[], error: null };
}

/**
 * admin / maintainer read via the normal client including unpublished contents; everyone else
 * (member / trial) stays on the service_role path with published only, keeping the AGENTS.md
 * service_role conditions.
 */
export async function fetchContentSummariesByPhaseIds(
  phaseIds: number[],
  userRole: UserRoleType | null = null
): Promise<{
  data: ContentVisibilitySummary[] | null;
  error: PostgrestError | null;
}> {
  if (checkContentPermissions(userRole)) {
    return fetchContentSummariesByPhaseIdsForManager(phaseIds);
  }
  return fetchContentVisibilitySummariesByPhaseIds(phaseIds);
}

const THEME_NAVIGATION_PHASE_COLUMNS = "id, name, display_order, is_appendix";

export interface ThemeNavigationIndex {
  orderedContents: NavigationContent[];
  currentPhaseContents: ContentVisibilitySummary[];
  /** Published contents of the theme that are not open to trial (and how many are exercises). */
  paidOnlyCount: number;
  paidOnlyExerciseCount: number;
}

/**
 * Returns the theme-wide ordered list and the current phase's summaries for prev/next navigation
 * on the content detail page.
 * Two queries:
 * 1. Phases of the theme via the normal client (RLS). Never service_role.
 * 2. One call to fetchContentSummariesByPhaseIds() (students: the existing single service_role
 *   call; do not add new service_role call sites).
 * Pitfall: always union `currentPhaseId` into the content `phaseIds`. If the phase query fails or
 * the current phase drops out of the ordered list (e.g. an unpublished phase), its summary is
 * still fetched so 404 / lock decisions match current behavior; without the union the edge case
 * wrongly 404s.
 * On phase query failure, console.error and continue with an empty phase list (only navigation
 * disappears; rendering and 404/lock decisions rely on currentPhaseContents). On content query
 * failure return `{ data: null, error }`.
 * Content summaries are range-paged inside fetchContentSummariesByPhaseIds() (like
 * fetchThemeProgressSummaries()); cutting the whole theme by display_order without paging would
 * drop the current phase's rows and 404.
 */
export async function fetchThemeNavigationIndex(
  themeId: number,
  currentPhaseId: number,
  userRole: UserRoleType | null = null
): Promise<{
  data: ThemeNavigationIndex | null;
  error: PostgrestError | null;
}> {
  const supabase = await createServerSupabaseClient();

  let phaseQuery = supabase
    .from("learning_phases")
    .select(THEME_NAVIGATION_PHASE_COLUMNS)
    .eq("theme_id", themeId)
    .eq("is_deleted", false);

  phaseQuery = applyPublishedFilterUnlessManager(phaseQuery, userRole);

  const { data: phaseRows, error: phasesError } = await phaseQuery;

  let phases: NavigationPhase[] = [];
  if (phasesError) {
    console.error("テーマ内ナビ用フェーズ一覧取得エラー:", phasesError.message);
  } else {
    phases = (phaseRows ?? []).map((row) => ({
      id: row.id,
      name: row.name,
      display_order: row.display_order,
      is_appendix: row.is_appendix,
    }));
  }

  const phaseIds = [...new Set([...phases.map((phase) => phase.id), currentPhaseId])];
  const { data: contents, error: contentsError } = await fetchContentSummariesByPhaseIds(
    phaseIds,
    userRole
  );

  if (contentsError) {
    return { data: null, error: contentsError };
  }

  const summaries = contents ?? [];
  const orderedContents = buildThemeContentOrder(phases, summaries);
  // Reuse the summaries already fetched for navigation so the lock screen adds no service_role
  // call; restrict to the ordered list so the current-phase union doesn't count foreign phases.
  const orderedIds = new Set(orderedContents.map((content) => content.id));
  const paidOnly = summaries.filter(
    (content) => orderedIds.has(content.id) && !content.is_open_to_trial
  );
  return {
    data: {
      orderedContents,
      currentPhaseContents: summaries.filter((content) => content.phase_id === currentPhaseId),
      paidOnlyCount: paidOnly.length,
      paidOnlyExerciseCount: paidOnly.filter((content) => content.content_type === "exercise")
        .length,
    },
    error: null,
  };
}

/**
 * Contents of a phase, ordered by compareGroupLevel (id tie-break on equal display_order), the
 * same rule as prev/next navigation on the detail page. admin / maintainer also get unpublished
 * contents (issue #68).
 */
export async function fetchContentSummariesByPhaseId(
  phaseId: number,
  userRole: UserRoleType | null = null
): Promise<{
  data: ContentVisibilitySummary[] | null;
  error: PostgrestError | null;
}> {
  const { data, error } = await fetchContentSummariesByPhaseIds([phaseId], userRole);
  if (error) {
    return { data: null, error };
  }
  const sorted = [...(data ?? [])].sort((a, b) =>
    compareGroupLevel(a.display_order, b.display_order, a.id, b.id)
  );
  return { data: sorted, error: null };
}

/** admin / maintainer also get unpublished phases as preview (issue #68). */
export async function fetchPhaseWithBreadcrumbById(
  phaseId: number,
  userRole: UserRoleType | null = null
): Promise<{
  data: LearningPhaseWithBreadcrumb | null;
  error: PostgrestError | null;
}> {
  const supabase = await createServerSupabaseClient();

  const query = applyPublishedFilterUnlessManager(
    supabase
      .from("learning_phases")
      .select(LEARNING_PHASE_DETAIL_COLUMNS)
      .eq("id", phaseId)
      .eq("is_deleted", false),
    userRole
  );
  const { data, error } = await query.single();

  if (error) {
    console.error("フェーズ詳細取得エラー:", error.message);
    return { data: null, error };
  }

  return { data: data as LearningPhaseWithBreadcrumb | null, error: null };
}

/**
 * Learner detail row. grading_rubric and reference_answer are not selected, so the type must not
 * claim they are present.
 */
export type LearnerContentDetail = Omit<
  LearningContentWithBreadcrumb,
  "grading_rubric" | "reference_answer"
>;

/**
 * Model answer via the get_exercise_reference_answer RPC with the caller's JWT. Learners have no
 * column grant on reference_answer; the RPC returns it only after the caller has submitted, so
 * never swap this for a service_role read.
 */
export async function fetchExerciseReferenceAnswer(
  contentId: number
): Promise<{ data: string | null; error: PostgrestError | null }> {
  const supabase = await createServerSupabaseClient();
  const { data, error } = await supabase.rpc("get_exercise_reference_answer", {
    p_content_id: contentId,
  });

  if (error) {
    console.error("模範回答の取得エラー:", error.message);
    return { data: null, error };
  }

  return { data: data?.[0]?.reference_answer ?? null, error: null };
}

/** admin / maintainer also get unpublished contents as preview (issue #68). */
export async function fetchContentById(
  contentId: number,
  userRole: UserRoleType | null = null
): Promise<{
  data: LearnerContentDetail | null;
  error: PostgrestError | null;
}> {
  const supabase = await createServerSupabaseClient();

  const query = applyPublishedFilterUnlessManager(
    supabase
      .from("learning_contents")
      .select(LEARNING_CONTENT_DETAIL_COLUMNS)
      .eq("id", contentId)
      .eq("is_deleted", false),
    userRole
  );
  // Zero rows is expected (invisible via RLS, missing, concurrent fetch while locked), hence
  // maybeSingle. .single() logs PGRST116 as an error, which would be a false alarm with the
  // parallelized detail page.
  const { data, error } = await query.maybeSingle();

  if (error) {
    console.error("コンテンツ詳細取得エラー:", error.message);
    return { data: null, error };
  }

  return { data: data as LearnerContentDetail | null, error: null };
}

export async function fetchUserProgressByContentIds(
  userId: number,
  contentIds: number[]
): Promise<{
  data: Map<number, boolean>;
  error: PostgrestError | null;
}> {
  const supabase = await createServerSupabaseClient();

  if (contentIds.length === 0) {
    return { data: new Map(), error: null };
  }

  const { data, error } = await supabase
    .from("user_progress")
    .select("content_id, is_completed")
    .eq("user_id", userId)
    .in("content_id", contentIds);

  if (error) {
    console.error("進捗取得エラー:", error.message);
    return { data: new Map(), error };
  }

  const progressMap = new Map<number, boolean>();
  for (const item of data || []) {
    progressMap.set(item.content_id, item.is_completed);
  }

  return { data: progressMap, error: null };
}

export async function fetchUserProgressByContentId(
  userId: number,
  contentId: number
): Promise<{
  isCompleted: boolean;
  retryStartedAt: string | null;
  error: PostgrestError | null;
}> {
  const supabase = await createServerSupabaseClient();

  const { data, error } = await supabase
    .from("user_progress")
    .select("is_completed, retry_started_at")
    .eq("user_id", userId)
    .eq("content_id", contentId)
    .maybeSingle();

  if (error) {
    console.error("進捗取得エラー:", error.message);
    return { isCompleted: false, retryStartedAt: null, error };
  }

  return {
    isCompleted: data?.is_completed ?? false,
    retryStartedAt: data?.retry_started_at ?? null,
    error: null,
  };
}
