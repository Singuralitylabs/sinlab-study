/** One learner_notes row as the list and the content page read it. */
export interface LearnerNoteRow {
  id: number;
  theme_id: number | null;
  content_id: number | null;
  title: string;
  body: string;
  created_at: string;
  updated_at: string;
}

export interface LearnerNoteContentMeta {
  title: string;
  themeId: number;
  themeName: string;
  href: string;
}

export interface LearnerNoteView {
  id: number;
  /** null = その他. */
  themeId: number | null;
  themeName: string;
  /** null = テーマ全体 (or その他). */
  contentId: number | null;
  contentTitle: string | null;
  /** Content page, theme page, or null for その他. */
  href: string | null;
  title: string;
  body: string;
  createdAt: string;
  updatedAt: string;
}

/** Heading for notes that belong to no theme. */
export const LEARNER_NOTE_OTHER_THEME_NAME = "その他";

/** Theme → contents the learner can attach a note to, in learning order. */
export interface LearnerNoteTarget {
  themeId: number;
  themeName: string;
  /** Learning order; the picker narrows them by phase, or a 15-phase theme lists 60+ contents. */
  contents: {
    contentId: number;
    title: string;
    href: string;
    phaseId: number;
    phaseName: string;
  }[];
}

/**
 * Groups visible contents by theme, in learning order. `metas` must iterate in learning order
 * (fetchReviewListContentOrder() fills it that way).
 */
export function buildLearnerNoteTargets(
  metas: ReadonlyMap<
    number,
    {
      contentId: number;
      title: string;
      themeId: number;
      themeName: string;
      phaseId: number;
      phaseName: string;
      href: string;
    }
  >
): LearnerNoteTarget[] {
  const targets: LearnerNoteTarget[] = [];
  const byTheme = new Map<number, LearnerNoteTarget>();
  for (const meta of metas.values()) {
    let target = byTheme.get(meta.themeId);
    if (!target) {
      target = { themeId: meta.themeId, themeName: meta.themeName, contents: [] };
      byTheme.set(meta.themeId, target);
      targets.push(target);
    }
    target.contents.push({
      contentId: meta.contentId,
      title: meta.title,
      href: meta.href,
      phaseId: meta.phaseId,
      phaseName: meta.phaseName,
    });
  }
  return targets;
}

/**
 * Notes in list order: themes in learning order (theme-wide notes first, then contents in learning
 * order), その他 last; oldest first within the same place. A note whose theme or content the
 * learner can no longer see is hidden, not deleted: it comes back if the content does.
 */
export function buildLearnerNoteViews(
  rows: readonly LearnerNoteRow[],
  metas: ReadonlyMap<number, LearnerNoteContentMeta>,
  order: ReadonlyMap<number, number>,
  themes: readonly { themeId: number; themeName: string }[]
): LearnerNoteView[] {
  const themeRank = new Map(themes.map((theme, index) => [theme.themeId, index]));
  const themeName = new Map(themes.map((theme) => [theme.themeId, theme.themeName]));

  const views: { view: LearnerNoteView; rank: [number, number] }[] = [];
  for (const row of rows) {
    if (row.theme_id === null) {
      views.push({
        view: {
          id: row.id,
          themeId: null,
          themeName: LEARNER_NOTE_OTHER_THEME_NAME,
          contentId: null,
          contentTitle: null,
          href: null,
          title: row.title,
          body: row.body,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        },
        rank: [Number.MAX_SAFE_INTEGER, 0],
      });
      continue;
    }
    const tRank = themeRank.get(row.theme_id);
    if (tRank === undefined) continue;
    if (row.content_id === null) {
      views.push({
        view: {
          id: row.id,
          themeId: row.theme_id,
          themeName: themeName.get(row.theme_id) ?? "",
          contentId: null,
          contentTitle: null,
          href: `/learn/${row.theme_id}`,
          title: row.title,
          body: row.body,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        },
        rank: [tRank, -1],
      });
      continue;
    }
    const meta = metas.get(row.content_id);
    const cRank = order.get(row.content_id);
    if (!meta || cRank === undefined || meta.themeId !== row.theme_id) continue;
    views.push({
      view: {
        id: row.id,
        themeId: row.theme_id,
        themeName: meta.themeName,
        contentId: row.content_id,
        contentTitle: meta.title,
        href: meta.href,
        title: row.title,
        body: row.body,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      },
      rank: [tRank, cRank],
    });
  }

  return views
    .sort(
      (a, b) =>
        a.rank[0] - b.rank[0] ||
        a.rank[1] - b.rank[1] ||
        a.view.createdAt.localeCompare(b.view.createdAt) ||
        a.view.id - b.view.id
    )
    .map((entry) => entry.view);
}

/**
 * Client-side counterpart of buildLearnerNoteViews() for a note just added or edited in the
 * browser: same view shape and the same place in the list, from the dialog's targets. Returns null
 * when the target is not in `targets` (the list would hide it on reload too).
 */
export function learnerNoteViewFromRow(
  row: LearnerNoteRow,
  targets: readonly LearnerNoteTarget[]
): LearnerNoteView | null {
  const metas = new Map<number, LearnerNoteContentMeta>();
  const order = new Map<number, number>();
  let rank = 0;
  for (const target of targets) {
    for (const content of target.contents) {
      metas.set(content.contentId, {
        title: content.title,
        themeId: target.themeId,
        themeName: target.themeName,
        href: content.href,
      });
      order.set(content.contentId, rank);
      rank += 1;
    }
  }
  const [view] = buildLearnerNoteViews([row], metas, order, targets);
  return view ?? null;
}

/** Re-sorts views the same way buildLearnerNoteViews() does, after a client-side add. */
export function sortLearnerNoteViews(
  views: readonly LearnerNoteView[],
  targets: readonly LearnerNoteTarget[]
): LearnerNoteView[] {
  const themeRank = new Map(targets.map((target, index) => [target.themeId, index]));
  const contentRank = new Map<number, number>();
  let rank = 0;
  for (const target of targets) {
    for (const content of target.contents) {
      contentRank.set(content.contentId, rank);
      rank += 1;
    }
  }
  const key = (view: LearnerNoteView): [number, number] => [
    view.themeId === null
      ? Number.MAX_SAFE_INTEGER
      : (themeRank.get(view.themeId) ?? Number.MAX_SAFE_INTEGER - 1),
    view.contentId === null ? -1 : (contentRank.get(view.contentId) ?? Number.MAX_SAFE_INTEGER),
  ];
  return [...views].sort((a, b) => {
    const [ta, ca] = key(a);
    const [tb, cb] = key(b);
    return ta - tb || ca - cb || a.createdAt.localeCompare(b.createdAt) || a.id - b.id;
  });
}
