export interface SavedChatNoteRow {
  id: number;
  content_id: number;
  question: string;
  answer: string;
  /** Turns after the first when a whole conversation was saved (raw JSONB). */
  follow_ups?: unknown;
  memo?: string | null;
  created_at: string;
}

export interface SavedChatTurn {
  question: string;
  answer: string;
}

export interface SavedChatNoteContentMeta {
  title: string;
  themeId: number;
  themeName: string;
  href: string;
}

export interface SavedChatNoteView {
  id: number;
  contentId: number;
  contentTitle: string;
  themeId: number;
  themeName: string;
  href: string;
  question: string;
  answer: string;
  /** Empty for a single saved answer. */
  followUps: SavedChatTurn[];
  memo: string | null;
  createdAt: string;
}

/**
 * Reads follow_ups defensively: the API validates it on insert, but a row edited by hand must not
 * break the whole list. Anything that is not a {question, answer} string pair is skipped.
 */
export function parseSavedChatFollowUps(value: unknown): SavedChatTurn[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.flatMap((entry) => {
    if (
      entry &&
      typeof entry === "object" &&
      typeof (entry as { question?: unknown }).question === "string" &&
      typeof (entry as { answer?: unknown }).answer === "string"
    ) {
      const { question, answer } = entry as SavedChatTurn;
      return [{ question, answer }];
    }
    return [];
  });
}

/** All turns of a saved note, oldest first: what 「続けて聞く」 puts back into the chat. */
export function savedChatNoteTurns(note: {
  question: string;
  answer: string;
  followUps: readonly SavedChatTurn[];
}): SavedChatTurn[] {
  return [{ question: note.question, answer: note.answer }, ...note.followUps];
}

export function savedChatNoteViewFromRow(
  row: SavedChatNoteRow,
  meta: SavedChatNoteContentMeta
): SavedChatNoteView {
  return {
    id: row.id,
    contentId: row.content_id,
    contentTitle: meta.title,
    themeId: meta.themeId,
    themeName: meta.themeName,
    href: meta.href,
    question: row.question,
    answer: row.answer,
    followUps: parseSavedChatFollowUps(row.follow_ups),
    memo: row.memo ?? null,
    createdAt: row.created_at,
  };
}

/**
 * Saved answers in learning order (theme → content), oldest first within a content. A note on a
 * content the learner can no longer see (unpublished, or out of the trial set) is hidden, not
 * deleted: it comes back if the content does.
 */
export function buildSavedChatNoteViews(
  rows: readonly SavedChatNoteRow[],
  metas: ReadonlyMap<number, SavedChatNoteContentMeta>,
  order: ReadonlyMap<number, number>
): SavedChatNoteView[] {
  return rows
    .flatMap((row) => {
      const meta = metas.get(row.content_id);
      if (!meta) {
        return [];
      }
      return [savedChatNoteViewFromRow(row, meta)];
    })
    .sort((a, b) => {
      const orderA = order.get(a.contentId) ?? Number.MAX_SAFE_INTEGER;
      const orderB = order.get(b.contentId) ?? Number.MAX_SAFE_INTEGER;
      if (orderA !== orderB) {
        return orderA - orderB;
      }
      return Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id - b.id;
    });
}
