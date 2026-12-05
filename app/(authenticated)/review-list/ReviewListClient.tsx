"use client";

import { Plus, Search } from "lucide-react";
import Link from "next/link";
import { useCallback, useRef, useState } from "react";
import { AiChatPanel } from "@/app/components/ai-chat/AiChatPanel";
import {
  deleteLearnerNote,
  LearnerNoteDialog,
  type LearnerNoteDialogMode,
} from "@/app/components/learner-notes/LearnerNoteDialog";
import {
  putReviewNote,
  ReviewNoteMemoField,
  UnderstoodCheckbox,
} from "@/app/components/ReviewNoteEditor";
import type { AiChatKind } from "@/app/constants/ai-chat";
import { REVIEW_LIST_FILTER_MIN_RECORDS } from "@/app/constants/review-list";
import { buildReviewItemQuestion } from "@/app/lib/ai-chat-client";
import {
  type SavedChatNoteRow,
  type SavedChatNoteView,
  type SavedChatTurn,
  savedChatNoteTurns,
  savedChatNoteViewFromRow,
} from "@/app/lib/ai-chat-saved-notes";
import {
  LEARNER_NOTE_OTHER_THEME_NAME,
  type LearnerNoteTarget,
  type LearnerNoteView,
  learnerNoteViewFromRow,
  sortLearnerNoteViews,
} from "@/app/lib/learner-notes";
import type {
  OrphanMemoView,
  ReviewListItemView,
  ReviewListThemeOption,
} from "@/app/services/api/review-list-server";
import type { ContentType } from "@/app/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ReviewListDetailCacheProvider } from "./ReviewListDetailPanel";
import {
  type RecordCard,
  RecordCardDialog,
  RecordCardTile,
  type RecordKind,
  RecordTag,
  type ReviewListActions,
} from "./ReviewListEntries";
import { ReviewListGuide } from "./ReviewListGuide";

/** Kept as `?tab=` so links from the chat (「復習リストで見る」) still land on their records. */
export type ReviewListTab = RecordKind;
type KindFilter = "all" | RecordKind;

const EMPTY_MESSAGES: Record<KindFilter, { title: string; body: string }> = {
  all: {
    title: "復習リストはまだ空です",
    body: "演習を提出するとAIの指摘が自動で入ります。記事・演習の「復習リストに追加」や、シンラビの回答の「復習リストに残す」でも増やせます。",
  },
  ai: {
    title: "要復習の指摘はありません",
    body: "演習を提出すると、AIレビューで足りなかったところがここに自動で入ります。",
  },
  memo: {
    title: "自分のメモはまだありません",
    body: "「メモを追加」を押すか、記事・スライド・演習の画面の「復習リストに追加」から書き残せます。",
  },
  chat: {
    title: "シンラビに聞いたことはまだありません",
    body: "記事や演習の右下「シンラビに相談」で質問し、回答の下の「復習リストに残す」を押すと、ここに入ります。",
  },
};

const NO_MATCH = {
  title: "条件に合う記録はありません",
  body: "キーワードやテーマを変えてみてください。",
};

/** Theme filter value: "" = all, OTHER_THEME_FILTER = notes in その他, else a theme id. */
const OTHER_THEME_FILTER = "other";

function matches(
  item: { themeId: number | null },
  texts: readonly (string | null | undefined)[],
  query: string,
  themeFilter: string
): boolean {
  if (themeFilter === OTHER_THEME_FILTER && item.themeId !== null) return false;
  if (
    themeFilter !== "" &&
    themeFilter !== OTHER_THEME_FILTER &&
    String(item.themeId) !== themeFilter
  ) {
    return false;
  }
  if (query === "") return true;
  return texts.some((text) => text?.toLowerCase().includes(query));
}

type Ranked = { rank: number; seen: number };
type ThemeSection = { key: string; themeName: string; cards: RecordCard[] };

const byRank = (a: Ranked, b: Ranked) => a.rank - b.rank || a.seen - b.seen;

/**
 * One list for all three kinds (#632): theme → content in learning order, a card per content
 * with everything recorded about it. Theme-wide notes lead their theme, その他 comes last.
 * Records whose content is not in `targets` keep the order they came in, after the known ones.
 */
export function buildRecordSections(
  flags: readonly ReviewListItemView[],
  notes: readonly LearnerNoteView[],
  chats: readonly SavedChatNoteView[],
  targets: readonly LearnerNoteTarget[]
): ThemeSection[] {
  const themeRank = new Map(targets.map((target, index) => [target.themeId, index]));
  const contentRank = new Map<number, number>();
  for (const target of targets) {
    for (const content of target.contents) contentRank.set(content.contentId, contentRank.size);
  }

  const sections = new Map<string, ThemeSection & Ranked & { cards: (RecordCard & Ranked)[] }>();
  const cards = new Map<string, RecordCard & Ranked>();
  let seen = 0;
  function cardFor(
    themeId: number | null,
    themeName: string,
    contentId: number | null,
    title: string | null,
    href: string | null
  ): RecordCard {
    const sectionKey = themeId === null ? "other" : `theme:${themeId}`;
    let section = sections.get(sectionKey);
    if (!section) {
      section = {
        key: sectionKey,
        themeName,
        cards: [],
        rank:
          themeId === null
            ? Number.MAX_SAFE_INTEGER
            : (themeRank.get(themeId) ?? Number.MAX_SAFE_INTEGER - 1),
        seen: seen++,
      };
      sections.set(sectionKey, section);
    }
    const cardKey = contentId === null ? `${sectionKey}:whole` : `content:${contentId}`;
    let card = cards.get(cardKey);
    if (!card) {
      card = {
        key: cardKey,
        contentId,
        title,
        href,
        flags: [],
        notes: [],
        chats: [],
        rank: contentId === null ? -1 : (contentRank.get(contentId) ?? Number.MAX_SAFE_INTEGER),
        seen: seen++,
      };
      cards.set(cardKey, card);
      section.cards.push(card);
    }
    return card;
  }

  for (const item of flags) {
    cardFor(item.themeId, item.themeName, item.contentId, item.contentTitle, item.href).flags.push(
      item
    );
  }
  for (const note of notes) {
    cardFor(
      note.themeId,
      note.themeName,
      note.contentId,
      note.contentId !== null ? note.contentTitle : note.themeId !== null ? "テーマ全体" : null,
      note.href
    ).notes.push(note);
  }
  for (const note of chats) {
    cardFor(note.themeId, note.themeName, note.contentId, note.contentTitle, note.href).chats.push(
      note
    );
  }

  return [...sections.values()].sort(byRank).map((section) => ({
    key: section.key,
    themeName: section.themeName,
    cards: [...section.cards].sort(byRank),
  }));
}

/** What 「シンラビに聞く」 / 「続けて聞く」 opens on this page (#624). */
type ChatTarget = {
  /** Same key = same entry: opening it again shows the conversation already there. */
  key: string;
  contentId: number;
  kind: AiChatKind;
  meta: { title: string; themeId: number; themeName: string; href: string };
  question?: string;
  turns?: SavedChatTurn[];
};

const UNSAVED_CHAT_CONFIRM =
  "今の会話は、まだ復習リストに残していません。別のチャットを開くと消えますが、開きますか？";

function EmptyState({ title, body }: { title: string; body: string }) {
  return (
    <div className="rounded-lg border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">
      <p className="mb-1 font-medium text-foreground">{title}</p>
      <p>{body}</p>
    </div>
  );
}

function KindChip({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-3 py-1 text-sm ${
        active
          ? "border-primary bg-primary/10 text-foreground"
          : "border-border text-muted-foreground hover:text-foreground"
      }`}
    >
      {children}
    </button>
  );
}

export function ReviewListClient({
  items,
  orphanMemos,
  learnerNotes = { notes: [], targets: [], loadFailed: false },
  savedChatNotes,
  canAskChat = false,
  themes = [],
  contentTypes = {},
  stripeEnabled = false,
  initialTab,
}: {
  items: ReviewListItemView[];
  orphanMemos: OrphanMemoView[];
  learnerNotes?: { notes: LearnerNoteView[]; targets: LearnerNoteTarget[]; loadFailed: boolean };
  /** null hides saved answers entirely (chat off and nothing saved). */
  savedChatNotes: { notes: SavedChatNoteView[]; loadFailed: boolean } | null;
  /** Chat on for this learner: shows 「シンラビに聞く」 / 「続けて聞く」. */
  canAskChat?: boolean;
  themes?: ReviewListThemeOption[];
  /** Visible contents' types: what a card can open in place (#624). */
  contentTypes?: Record<number, ContentType>;
  /** For the chat's upgrade link when a trial learner runs out. */
  stripeEnabled?: boolean;
  /** `?tab=`: opens with that kind picked. Omitted = all kinds. */
  initialTab?: ReviewListTab;
}) {
  const [kindFilter, setKindFilter] = useState<KindFilter>(
    initialTab === undefined || (initialTab === "chat" && !savedChatNotes) ? "all" : initialTab
  );
  const [showReviewed, setShowReviewed] = useState(false);
  const [openCardKey, setOpenCardKey] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [themeFilter, setThemeFilter] = useState("");
  const [openItems, setOpenItems] = useState(items);
  const [chatNotes, setChatNotes] = useState(savedChatNotes?.notes ?? []);
  const [ownNotes, setOwnNotes] = useState(learnerNotes.notes);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [noteDialog, setNoteDialog] = useState<LearnerNoteDialogMode | null>(null);
  const [deletingNoteId, setDeletingNoteId] = useState<number | null>(null);
  const [deletingChatId, setDeletingChatId] = useState<number | null>(null);
  // The chat opens here instead of on the content page (#624). The session number remounts the
  // panel so another entry starts its own conversation.
  const [chat, setChat] = useState<(ChatTarget & { session: number }) | null>(null);
  const [chatOpen, setChatOpen] = useState(false);
  const chatSession = useRef(0);
  const chatUnsaved = useRef(false);
  const onChatUnsavedChange = useCallback((unsaved: boolean) => {
    chatUnsaved.current = unsaved;
  }, []);

  function openChat(target: ChatTarget) {
    if (chat && chat.key === target.key) {
      setChatOpen(true);
      return;
    }
    if (chat && chatUnsaved.current && !window.confirm(UNSAVED_CHAT_CONFIRM)) {
      return;
    }
    chatUnsaved.current = false;
    chatSession.current += 1;
    setChat({ ...target, session: chatSession.current });
    setChatOpen(true);
  }

  function askAboutItem(item: ReviewListItemView) {
    openChat({
      key: `ask:${item.contentId}:${item.requirementKey}`,
      contentId: item.contentId,
      kind: "exercise",
      meta: {
        title: item.contentTitle,
        themeId: item.themeId,
        themeName: item.themeName,
        href: item.href,
      },
      question: buildReviewItemQuestion(item),
    });
  }

  function followUp(note: SavedChatNoteView) {
    openChat({
      key: `followup:${note.id}`,
      contentId: note.contentId,
      kind: contentTypes[note.contentId] === "exercise" ? "exercise" : "text",
      meta: {
        title: note.contentTitle,
        themeId: note.themeId,
        themeName: note.themeName,
        href: note.href,
      },
      turns: savedChatNoteTurns(note),
    });
  }

  function addSavedNote(row: SavedChatNoteRow) {
    if (!chat) return;
    const view = savedChatNoteViewFromRow(row, chat.meta);
    setChatNotes((prev) => [...prev, view]);
  }

  const toReview = openItems.filter((item) => !item.reviewed);
  const reviewedCount = openItems.length - toReview.length;
  const totalRecords = openItems.length + orphanMemos.length + ownNotes.length + chatNotes.length;
  const showFilters = totalRecords >= REVIEW_LIST_FILTER_MIN_RECORDS;

  // Only themes that hold at least one record, so the filter never offers an empty choice.
  const usedThemeIds = new Set<number>([
    ...openItems.map((item) => item.themeId),
    ...orphanMemos.map((orphan) => orphan.themeId),
    ...ownNotes.flatMap((note) => (note.themeId === null ? [] : [note.themeId])),
    ...chatNotes.map((note) => note.themeId),
  ]);
  const themeOptions = themes.filter((theme) => usedThemeIds.has(theme.themeId));
  const hasOtherNotes = ownNotes.some((note) => note.themeId === null);
  const filterChoices = themeOptions.length + (hasOtherNotes ? 1 : 0);
  // A choice that is no longer offered (its last record was deleted, or the filters were hidden
  // as records went below the threshold) would hide records behind a control that cannot show
  // it, so fall back to everything.
  const themeFilterOffered =
    themeFilter === OTHER_THEME_FILTER
      ? hasOtherNotes
      : themeOptions.some((theme) => String(theme.themeId) === themeFilter);
  const activeThemeFilter =
    showFilters && filterChoices > 1 && themeFilterOffered ? themeFilter : "";
  const normalizedQuery = showFilters ? query.trim().toLowerCase() : "";

  const showKind = (kind: RecordKind) => kindFilter === "all" || kindFilter === kind;
  const visibleFlags = showKind("ai")
    ? openItems.filter(
        (item) =>
          (showReviewed || !item.reviewed) &&
          matches(
            item,
            [item.contentTitle, item.requirementName, item.comment, item.memo, item.themeName],
            normalizedQuery,
            activeThemeFilter
          )
      )
    : [];
  const visibleOrphans = showKind("ai")
    ? orphanMemos.filter((orphan) =>
        matches(
          orphan,
          [orphan.contentTitle, orphan.requirementName, orphan.memo, orphan.themeName],
          normalizedQuery,
          activeThemeFilter
        )
      )
    : [];
  const visibleOwnNotes = showKind("memo")
    ? ownNotes.filter((note) =>
        matches(
          note,
          [note.contentTitle, note.title, note.body, note.themeName],
          normalizedQuery,
          activeThemeFilter
        )
      )
    : [];
  const visibleChatNotes = showKind("chat")
    ? chatNotes.filter((note) =>
        matches(
          note,
          [
            note.contentTitle,
            note.question,
            note.answer,
            note.themeName,
            note.memo,
            ...note.followUps.flatMap((turn) => [turn.question, turn.answer]),
          ],
          normalizedQuery,
          activeThemeFilter
        )
      )
    : [];
  const sections = buildRecordSections(
    visibleFlags,
    visibleOwnNotes,
    visibleChatNotes,
    learnerNotes.targets
  );

  // The dialog shows everything about its content whatever the filters (#636): it is where the
  // learner sees the whole card. Nothing left (the last note deleted) closes it.
  const openSection =
    openCardKey === null
      ? undefined
      : buildRecordSections(openItems, ownNotes, chatNotes, learnerNotes.targets).find((section) =>
          section.cards.some((card) => card.key === openCardKey)
        );
  const openCard = openSection?.cards.find((card) => card.key === openCardKey) ?? null;
  // Forget a card that is gone, or a new record under the same key would reopen the dialog.
  if (openCardKey !== null && openCard === null) setOpenCardKey(null);

  // What the empty state is about: nothing of the picked kind at all, or nothing matching.
  const recordsOfFilter =
    (showKind("ai") ? (showReviewed ? openItems.length : toReview.length) : 0) +
    (showKind("memo") ? ownNotes.length : 0) +
    (showKind("chat") ? chatNotes.length : 0);

  function saveOwnNote(row: Parameters<typeof learnerNoteViewFromRow>[0]) {
    const view = learnerNoteViewFromRow(row, learnerNotes.targets);
    if (!view) return;
    setOwnNotes((prev) =>
      sortLearnerNoteViews(
        prev.some((note) => note.id === view.id)
          ? prev.map((note) => (note.id === view.id ? view : note))
          : [...prev, view],
        learnerNotes.targets
      )
    );
  }

  // Functional update: two quick changes on different items must both stick.
  function updateOpenItem(item: ReviewListItemView, patch: Partial<ReviewListItemView>) {
    setOpenItems((prev) =>
      prev.map((current) =>
        current.contentId === item.contentId && current.requirementKey === item.requirementKey
          ? { ...current, ...patch }
          : current
      )
    );
  }

  async function setUnderstood(item: ReviewListItemView, next: boolean) {
    setPending(`${item.contentId}:${item.requirementKey}`);
    setError(null);
    const result = await putReviewNote({
      contentId: item.contentId,
      requirementKey: item.requirementKey,
      understood: next,
    }).catch(() => ({ ok: false as const, error: "保存に失敗しました" }));
    setPending(null);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    // The learner just decided, so 「また指摘されました」 no longer applies either way.
    updateOpenItem(item, { reviewed: next, flaggedAgain: false });
  }

  async function setUnderstoodAll(list: readonly ReviewListItemView[], cardKey: string) {
    setPending(cardKey);
    setError(null);
    const results = await Promise.all(
      list.map((item) =>
        putReviewNote({
          contentId: item.contentId,
          requirementKey: item.requirementKey,
          understood: true,
        }).catch(() => ({ ok: false as const, error: "保存に失敗しました" }))
      )
    );
    setPending(null);
    // Saved ones move even when another failed: the server already holds them as 復習済み.
    list.forEach((item, index) => {
      if (results[index].ok) updateOpenItem(item, { reviewed: true, flaggedAgain: false });
    });
    const failed = results.find((result) => !result.ok);
    if (failed && !failed.ok) setError(failed.error);
  }

  async function deleteNote(id: number) {
    setDeletingNoteId(id);
    setError(null);
    const ok = await deleteLearnerNote(id);
    setDeletingNoteId(null);
    if (ok) {
      // Functional update: two quick deletes must both stick.
      setOwnNotes((prev) => prev.filter((note) => note.id !== id));
    } else {
      setError("削除に失敗しました。時間をおいてもう一度試してください。");
    }
  }

  async function deleteChat(id: number) {
    setDeletingChatId(id);
    setError(null);
    try {
      const res = await fetch("/api/ai-chat/saved-notes", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id }),
      });
      // 404 means it is already gone (deleted in another tab), which is what the learner wanted.
      if (res.ok || res.status === 404) {
        setChatNotes((prev) => prev.filter((note) => note.id !== id));
      } else {
        setError("削除に失敗しました。時間をおいてもう一度試してください。");
      }
    } catch {
      setError("削除に失敗しました。時間をおいてもう一度試してください。");
    } finally {
      setDeletingChatId(null);
    }
  }

  const actions: ReviewListActions = {
    pending,
    canAskChat,
    onUnderstood: (item, next) => void setUnderstood(item, next),
    onUnderstoodAll: (list, cardKey) => void setUnderstoodAll(list, cardKey),
    onAsk: askAboutItem,
    onFlagMemoSaved: (item, memo) => updateOpenItem(item, { memo }),
    onEditNote: (note) =>
      setNoteDialog({
        kind: "edit",
        id: note.id,
        label: `「${note.title}」`,
        title: note.title,
        body: note.body,
      }),
    onDeleteNote: (id) => void deleteNote(id),
    deletingNoteId,
    onFollowUp: followUp,
    onChatMemoSaved: (id, memo) =>
      setChatNotes((prev) => prev.map((note) => (note.id === id ? { ...note, memo } : note))),
    onDeleteChat: (id) => void deleteChat(id),
    deletingChatId,
  };

  const defaultThemeId =
    activeThemeFilter === "" || activeThemeFilter === OTHER_THEME_FILTER
      ? null
      : Number(activeThemeFilter);
  const kinds: RecordKind[] = savedChatNotes ? ["ai", "memo", "chat"] : ["ai", "memo"];
  const kindCounts: Record<RecordKind, string> = {
    ai: `要復習 ${toReview.length}`,
    memo: String(ownNotes.length),
    chat: String(chatNotes.length),
  };

  return (
    <ReviewListDetailCacheProvider>
      <div className="space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <ReviewListGuide />
          <Button
            type="button"
            size="sm"
            onClick={() =>
              setNoteDialog({ kind: "pick", targets: learnerNotes.targets, defaultThemeId })
            }
          >
            <Plus className="size-4" />
            メモを追加
          </Button>
        </div>

        <fieldset className="flex flex-wrap gap-2">
          <legend className="sr-only">記録の種類で絞り込む</legend>
          <KindChip active={kindFilter === "all"} onClick={() => setKindFilter("all")}>
            すべて
          </KindChip>
          {kinds.map((kind) => (
            <KindChip key={kind} active={kindFilter === kind} onClick={() => setKindFilter(kind)}>
              <RecordTag kind={kind} />
              {kindCounts[kind]}
            </KindChip>
          ))}
        </fieldset>

        {showFilters && (
          <div className="flex flex-wrap gap-2">
            <div className="relative min-w-[12rem] flex-1">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
                aria-hidden
              />
              <Input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="キーワードで探す"
                aria-label="キーワードで探す"
                className="pl-9"
              />
            </div>
            {filterChoices > 1 && (
              <select
                value={activeThemeFilter}
                onChange={(event) => setThemeFilter(event.target.value)}
                aria-label="テーマで絞り込む"
                className="h-9 rounded-md border border-input bg-transparent px-3 text-sm"
              >
                <option value="">すべてのテーマ</option>
                {themeOptions.map((theme) => (
                  <option key={theme.themeId} value={theme.themeId}>
                    {theme.themeName}
                  </option>
                ))}
                {hasOtherNotes && (
                  <option value={OTHER_THEME_FILTER}>{LEARNER_NOTE_OTHER_THEME_NAME}</option>
                )}
              </select>
            )}
          </div>
        )}

        {reviewedCount > 0 && showKind("ai") && (
          <label className="flex w-fit items-center gap-2 text-sm text-muted-foreground">
            <input
              type="checkbox"
              checked={showReviewed}
              onChange={(event) => setShowReviewed(event.target.checked)}
              className="size-4"
            />
            理解した指摘も表示（{reviewedCount}）
          </label>
        )}

        {error && openCard === null && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {learnerNotes.loadFailed && showKind("memo") && (
          <p role="alert" className="text-sm text-destructive">
            自分のメモの取得に失敗しました。時間をおいて再読み込みしてください。
          </p>
        )}
        {savedChatNotes?.loadFailed && showKind("chat") && (
          <p role="alert" className="text-sm text-destructive">
            シンラビに聞いたことの取得に失敗しました。時間をおいて再読み込みしてください。
          </p>
        )}

        {sections.length === 0 ? (
          <EmptyState
            {...(recordsOfFilter > 0
              ? NO_MATCH
              : // Only understood flags left: say so, not 「まだ空です」 under the toggle that shows them.
                reviewedCount > 0 && showKind("ai")
                ? EMPTY_MESSAGES.ai
                : EMPTY_MESSAGES[kindFilter])}
          />
        ) : (
          <div className="space-y-8">
            {sections.map((section) => (
              <section key={section.key}>
                <h2 className="mb-3 text-lg font-semibold">{section.themeName}</h2>
                <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {section.cards.map((card) => (
                    <RecordCardTile
                      key={card.key}
                      card={card}
                      onOpen={() => {
                        // An earlier card's failure must not read as this card's.
                        setError(null);
                        setOpenCardKey(card.key);
                      }}
                    />
                  ))}
                </ul>
              </section>
            ))}
          </div>
        )}

        {visibleOrphans.length > 0 && (
          <section className="border-t border-border pt-4">
            <h2 className="mb-1 text-base font-medium text-muted-foreground">
              メモのみ（以前のレビュー）
            </h2>
            <p className="mb-3 text-xs text-muted-foreground">
              AIレビューの項目が置き換わったあとでも、書いたメモはここに残ります。
            </p>
            <ul className="space-y-3">
              {visibleOrphans.map((orphan) => (
                <li
                  key={`${orphan.contentId}:${orphan.requirementKey}`}
                  className="space-y-3 rounded-lg border border-dashed border-border p-4"
                >
                  <div className="min-w-0">
                    <p className="mb-1 text-xs text-muted-foreground">{orphan.themeName}</p>
                    <Link href={orphan.href} className="font-medium text-primary hover:underline">
                      {orphan.contentTitle}
                    </Link>
                    <p className="mt-1 text-sm text-muted-foreground">{orphan.requirementName}</p>
                  </div>
                  <ReviewNoteMemoField
                    contentId={orphan.contentId}
                    requirementKey={orphan.requirementKey}
                    initialMemo={orphan.memo}
                  />
                  <UnderstoodCheckbox
                    contentId={orphan.contentId}
                    requirementKey={orphan.requirementKey}
                    initialUnderstood={orphan.understoodAt != null}
                  />
                </li>
              ))}
            </ul>
          </section>
        )}

        <RecordCardDialog
          card={openCard}
          error={error}
          themeName={openSection?.themeName ?? ""}
          contentType={openCard?.contentId == null ? undefined : contentTypes[openCard.contentId]}
          actions={{
            ...actions,
            // The chat sheet would open under the dialog: close it first.
            onAsk: (item) => {
              setOpenCardKey(null);
              actions.onAsk(item);
            },
            onFollowUp: (note) => {
              setOpenCardKey(null);
              actions.onFollowUp(note);
            },
          }}
          onClose={() => setOpenCardKey(null)}
        />
        <LearnerNoteDialog
          open={noteDialog !== null}
          onOpenChange={(open) => {
            if (!open) setNoteDialog(null);
          }}
          mode={noteDialog ?? { kind: "pick", targets: learnerNotes.targets, defaultThemeId }}
          onSaved={saveOwnNote}
        />
        {chat && (
          <AiChatPanel
            key={chat.session}
            contentId={chat.contentId}
            contentType={chat.kind}
            stripeEnabled={stripeEnabled}
            canSave
            initialQuestion={chat.question}
            initialTurns={chat.turns}
            embedded={{
              contentTitle: chat.meta.title,
              open: chatOpen,
              onOpenChange: setChatOpen,
              onSaved: addSavedNote,
              onUnsavedChange: onChatUnsavedChange,
              // Closed too: on a phone the sheet would hide the records it just pointed at. The
              // conversation stays and comes back with the same item's button.
              onShowSaved: () => {
                setKindFilter("chat");
                setChatOpen(false);
              },
            }}
          />
        )}
      </div>
    </ReviewListDetailCacheProvider>
  );
}
