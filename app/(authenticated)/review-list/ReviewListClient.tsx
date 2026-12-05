"use client";

import { Check, CheckCheck, MessageCircleQuestion, RotateCcw, Search, Undo2 } from "lucide-react";
import Link from "next/link";
import { useCallback, useRef, useState } from "react";
import { AiChatPanel } from "@/app/components/ai-chat/AiChatPanel";
import {
  putReviewNote,
  ReviewNoteMemoField,
  UnderstoodCheckbox,
} from "@/app/components/ReviewNoteEditor";
import type { AiChatKind } from "@/app/constants/ai-chat";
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
import { reviewListDetailUrl } from "@/app/lib/review-list-detail";
import type {
  OrphanMemoView,
  ReviewListItemView,
  ReviewListThemeOption,
} from "@/app/services/api/review-list-server";
import type { ContentType } from "@/app/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { LearnerNotesList } from "./LearnerNotesList";
import { ReviewListDetailCacheProvider, ReviewListDetailToggle } from "./ReviewListDetailPanel";
import { SavedChatNotesList } from "./SavedChatNotesList";

export type ReviewListTab = "ai" | "memo" | "chat";
type AiSegment = "open" | "done";

const TAB_DESCRIPTIONS: Record<ReviewListTab, string> = {
  ai: "演習のAIレビューで足りなかった要件が、提出のたびに自動で入ります。要復習と復習済みは、自分のボタンでだけ移ります。",
  memo: "自分で書き残したメモです。ここの「メモを追加」か、記事・スライド・演習の画面の「復習リストに追加」から増やせます。",
  chat: "シンラビの回答のうち、「復習リストに残す」で保存したものです。",
};

const EMPTY_MESSAGES: Record<AiSegment | "memo" | "chat", { title: string; body: string }> = {
  open: {
    title: "要復習の指摘はありません",
    body: "演習を提出すると、AIレビューで足りなかったところがここに自動で入ります。",
  },
  done: {
    title: "復習済みの指摘はまだありません",
    body: "要復習の指摘を見直して分かったら、「理解した」を押すとここへ移ります。",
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

function groupByTheme<T extends { themeId: number; themeName: string }>(
  items: readonly T[]
): { themeId: number; themeName: string; items: T[] }[] {
  const groups: { themeId: number; themeName: string; items: T[] }[] = [];
  for (const item of items) {
    const last = groups[groups.length - 1];
    if (last && last.themeId === item.themeId) {
      last.items.push(item);
    } else {
      groups.push({ themeId: item.themeId, themeName: item.themeName, items: [item] });
    }
  }
  return groups;
}

/**
 * One card per exercise (#630): items arrive in learning order, so one content's items are
 * adjacent. Several cards with the same 「詳しく見る」 and 「もう一度解く」 were noise.
 */
function groupByContent(
  items: readonly ReviewListItemView[]
): { contentId: number; contentTitle: string; href: string; items: ReviewListItemView[] }[] {
  const cards: {
    contentId: number;
    contentTitle: string;
    href: string;
    items: ReviewListItemView[];
  }[] = [];
  for (const item of items) {
    const last = cards[cards.length - 1];
    if (last && last.contentId === item.contentId) {
      last.items.push(item);
    } else {
      cards.push({
        contentId: item.contentId,
        contentTitle: item.contentTitle,
        href: item.href,
        items: [item],
      });
    }
  }
  return cards;
}

/** The card's 「詳しく見る」 shows the submission of its newest flag. */
function latestFlagged(items: readonly ReviewListItemView[]): ReviewListItemView {
  return items.reduce((latest, item) =>
    item.flaggedAt > latest.flaggedAt ||
    (item.flaggedAt === latest.flaggedAt && item.flaggedReviewId > latest.flaggedReviewId)
      ? item
      : latest
  );
}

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

/** A note saved from the chat goes next to the notes of the same content (or theme). */
function insertSavedNote(
  notes: readonly SavedChatNoteView[],
  note: SavedChatNoteView
): SavedChatNoteView[] {
  const sameContent = notes.findLastIndex((current) => current.contentId === note.contentId);
  const sameTheme = notes.findLastIndex((current) => current.themeId === note.themeId);
  const at = sameContent >= 0 ? sameContent + 1 : sameTheme >= 0 ? sameTheme + 1 : notes.length;
  return [...notes.slice(0, at), note, ...notes.slice(at)];
}

function EmptyState({ title, body }: { title: string; body: string }) {
  return (
    <div className="rounded-lg border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">
      <p className="mb-1 font-medium text-foreground">{title}</p>
      <p>{body}</p>
    </div>
  );
}

const NO_MATCH = {
  title: "条件に合う記録はありません",
  body: "キーワードやテーマを変えてみてください。",
};

function TabButton({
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
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={`px-2 py-2 text-center text-sm font-medium border-b-2 -mb-px sm:px-3 ${
        active
          ? "border-primary text-primary"
          : "border-transparent text-muted-foreground hover:text-foreground"
      }`}
    >
      {children}
    </button>
  );
}

function SegmentButton({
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
      className={`whitespace-nowrap rounded-md px-1 py-1.5 text-xs sm:rounded-full sm:px-3 sm:text-sm ${
        active
          ? "bg-primary text-primary-foreground"
          : "text-muted-foreground hover:text-foreground"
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
  initialTab = "ai",
}: {
  items: ReviewListItemView[];
  orphanMemos: OrphanMemoView[];
  learnerNotes?: { notes: LearnerNoteView[]; targets: LearnerNoteTarget[]; loadFailed: boolean };
  /** null hides the tab (chat off and nothing saved). */
  savedChatNotes: { notes: SavedChatNoteView[]; loadFailed: boolean } | null;
  /** Chat on for this learner: shows 「シンラビに聞く」 / 「続けて聞く」. */
  canAskChat?: boolean;
  themes?: ReviewListThemeOption[];
  /** Visible contents' types: what memos and saved answers can open in place (#624). */
  contentTypes?: Record<number, ContentType>;
  /** For the chat's upgrade link when a trial learner runs out. */
  stripeEnabled?: boolean;
  initialTab?: ReviewListTab;
}) {
  const [tab, setTab] = useState<ReviewListTab>(
    initialTab === "chat" && !savedChatNotes ? "ai" : initialTab
  );
  const [segment, setSegment] = useState<AiSegment>("open");
  const [query, setQuery] = useState("");
  const [themeFilter, setThemeFilter] = useState("");
  // Owned here (not in the tab bodies): bodies unmount on a tab switch, and a moved or deleted item
  // must stay moved or deleted when the learner comes back.
  const [openItems, setOpenItems] = useState(items);
  const [chatNotes, setChatNotes] = useState(savedChatNotes?.notes ?? []);
  const [ownNotes, setOwnNotes] = useState(learnerNotes.notes);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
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
    setChatNotes((prev) => insertSavedNote(prev, view));
  }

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
  // A stored choice that is no longer offered (its last record was deleted) would hide everything
  // behind a select that cannot show it, so fall back to all themes.
  const themeFilterOffered =
    themeFilter === OTHER_THEME_FILTER
      ? hasOtherNotes
      : themeOptions.some((theme) => String(theme.themeId) === themeFilter);
  const activeThemeFilter = filterChoices > 1 && themeFilterOffered ? themeFilter : "";

  const normalizedQuery = query.trim().toLowerCase();
  const itemMatches = (item: ReviewListItemView) =>
    matches(
      item,
      [item.contentTitle, item.requirementName, item.comment, item.memo, item.themeName],
      normalizedQuery,
      activeThemeFilter
    );

  const toReview = openItems.filter((item) => !item.reviewed);
  const reviewed = openItems.filter((item) => item.reviewed);
  const segmentItems = segment === "open" ? toReview : reviewed;
  const visibleSegmentItems = segmentItems.filter(itemMatches);
  const visibleOrphans = orphanMemos.filter((orphan) =>
    matches(
      orphan,
      [orphan.contentTitle, orphan.requirementName, orphan.memo, orphan.themeName],
      normalizedQuery,
      activeThemeFilter
    )
  );
  const visibleOwnNotes = ownNotes.filter((note) =>
    matches(
      note,
      [note.contentTitle, note.title, note.body, note.themeName],
      normalizedQuery,
      activeThemeFilter
    )
  );
  const visibleChatNotes = chatNotes.filter((note) =>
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
  );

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
    const key = `${item.contentId}:${item.requirementKey}`;
    setPending(key);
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

  async function setUnderstoodAll(items: readonly ReviewListItemView[], cardKey: string) {
    setPending(cardKey);
    setError(null);
    const results = await Promise.all(
      items.map((item) =>
        putReviewNote({
          contentId: item.contentId,
          requirementKey: item.requirementKey,
          understood: true,
        }).catch(() => ({ ok: false as const, error: "保存に失敗しました" }))
      )
    );
    setPending(null);
    // Saved ones move even when another failed: the server already holds them as 復習済み.
    items.forEach((item, index) => {
      if (results[index].ok) updateOpenItem(item, { reviewed: true, flaggedAgain: false });
    });
    const failed = results.find((result) => !result.ok);
    if (failed && !failed.ok) setError(failed.error);
  }

  return (
    <ReviewListDetailCacheProvider>
      <div className="space-y-4">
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

        {/* Equal columns: on a phone the labels wrap instead of pushing a tab off-screen. */}
        <div
          role="tablist"
          className={`grid border-b border-border sm:flex sm:gap-1 ${savedChatNotes ? "grid-cols-3" : "grid-cols-2"}`}
        >
          <TabButton active={tab === "ai"} onClick={() => setTab("ai")}>
            AIレビューの指摘（{toReview.length}）
          </TabButton>
          <TabButton active={tab === "memo"} onClick={() => setTab("memo")}>
            自分のメモ（{ownNotes.length}）
          </TabButton>
          {savedChatNotes && (
            <TabButton active={tab === "chat"} onClick={() => setTab("chat")}>
              シンラビに聞いたこと（{chatNotes.length}）
            </TabButton>
          )}
        </div>
        <p className="text-sm text-muted-foreground">{TAB_DESCRIPTIONS[tab]}</p>

        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}

        {tab === "ai" && (
          <div className="space-y-6">
            <div className="grid grid-cols-2 gap-0.5 rounded-lg border border-border p-1 sm:inline-flex sm:rounded-full">
              <SegmentButton active={segment === "open"} onClick={() => setSegment("open")}>
                要復習（{toReview.length}）
              </SegmentButton>
              <SegmentButton active={segment === "done"} onClick={() => setSegment("done")}>
                復習済み（{reviewed.length}）
              </SegmentButton>
            </div>

            {visibleSegmentItems.length === 0 ? (
              <EmptyState {...(segmentItems.length === 0 ? EMPTY_MESSAGES[segment] : NO_MATCH)} />
            ) : (
              <div className="space-y-8">
                {groupByTheme(visibleSegmentItems).map((group) => (
                  <section key={group.themeId}>
                    <h2 className="mb-3 text-lg font-semibold">{group.themeName}</h2>
                    <ul className="space-y-4">
                      {groupByContent(group.items).map((card) => {
                        const cardKey = `card:${card.contentId}`;
                        const latest = latestFlagged(card.items);
                        const oneSubmission = card.items.every(
                          (item) => item.flaggedReviewId === latest.flaggedReviewId
                        );
                        const detailUrl = reviewListDetailUrl({
                          contentId: card.contentId,
                          reviewId: latest.flaggedReviewId,
                          requirementKey: latest.requirementKey,
                        });
                        return (
                          <li
                            key={card.contentId}
                            className="space-y-3 rounded-lg border border-border p-4"
                          >
                            <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                              <Link
                                href={card.href}
                                className="font-medium text-primary hover:underline"
                              >
                                {card.contentTitle}
                              </Link>
                              <span className="text-xs text-muted-foreground">
                                指摘 {card.items.length}件
                              </span>
                            </div>
                            <div className="flex flex-wrap gap-2">
                              <Button asChild variant="outline" size="sm">
                                <Link href={card.href}>
                                  <RotateCcw className="size-4" />
                                  もう一度解く
                                </Link>
                              </Button>
                              {segment === "open" && card.items.length > 1 && (
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  disabled={pending !== null}
                                  onClick={() => void setUnderstoodAll(card.items, cardKey)}
                                >
                                  <CheckCheck className="size-4" />
                                  まとめて理解した
                                </Button>
                              )}
                            </div>
                            {/* Keyed by submission, not URL: marking a row of the same submission
                                must not close the open panel, but a newer submission must not
                                keep showing the old one. */}
                            <ReviewListDetailToggle
                              key={latest.flaggedReviewId}
                              url={detailUrl}
                              href={card.href}
                              forItem
                              submissionTitle={
                                oneSubmission ? undefined : "いちばん新しい指摘が出たときの提出"
                              }
                            />
                            <ul className="divide-y divide-border border-t border-border">
                              {card.items.map((item) => {
                                const key = `${item.contentId}:${item.requirementKey}`;
                                return (
                                  <li
                                    key={`${key}:${item.reviewId ?? "r"}`}
                                    className="space-y-3 pt-3 [&:not(:last-child)]:pb-3"
                                  >
                                    <div className="min-w-0">
                                      <p className="text-sm font-medium">{item.requirementName}</p>
                                      {(item.achieved || item.flaggedAgain) && (
                                        <div className="mt-1 flex flex-wrap gap-1.5">
                                          {item.achieved && (
                                            <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200">
                                              再提出で達成済み
                                            </span>
                                          )}
                                          {item.flaggedAgain && (
                                            <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800 dark:bg-amber-900/40 dark:text-amber-200">
                                              また指摘されました
                                            </span>
                                          )}
                                        </div>
                                      )}
                                      <p className="mt-1 whitespace-pre-wrap text-sm text-muted-foreground">
                                        {item.comment}
                                      </p>
                                    </div>
                                    <ReviewNoteMemoField
                                      contentId={item.contentId}
                                      requirementKey={item.requirementKey}
                                      initialMemo={item.memo}
                                      onSaved={(memo) => updateOpenItem(item, { memo })}
                                    />
                                    <div className="flex flex-wrap gap-2">
                                      {segment === "open" ? (
                                        <Button
                                          type="button"
                                          variant="outline"
                                          size="sm"
                                          disabled={pending === key || pending === cardKey}
                                          onClick={() => void setUnderstood(item, true)}
                                        >
                                          <Check className="size-4" />
                                          理解した
                                        </Button>
                                      ) : (
                                        <Button
                                          type="button"
                                          variant="ghost"
                                          size="sm"
                                          disabled={pending === key}
                                          onClick={() => void setUnderstood(item, false)}
                                        >
                                          <Undo2 className="size-4" />
                                          要復習に戻す
                                        </Button>
                                      )}
                                      {canAskChat && (
                                        // Prefilled only: nothing is sent (or counted) until the
                                        // learner sends it (#614).
                                        <Button
                                          type="button"
                                          variant="ghost"
                                          size="sm"
                                          onClick={() => askAboutItem(item)}
                                        >
                                          <MessageCircleQuestion className="size-4" />
                                          シンラビに聞く
                                        </Button>
                                      )}
                                    </div>
                                  </li>
                                );
                              })}
                            </ul>
                          </li>
                        );
                      })}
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
                        <Link
                          href={orphan.href}
                          className="font-medium text-primary hover:underline"
                        >
                          {orphan.contentTitle}
                        </Link>
                        <p className="mt-1 text-sm text-muted-foreground">
                          {orphan.requirementName}
                        </p>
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
          </div>
        )}

        {tab === "memo" &&
          (learnerNotes.loadFailed ? (
            <p className="py-8 text-center text-sm text-destructive">
              自分のメモの取得に失敗しました。時間をおいて再読み込みしてください。
            </p>
          ) : (
            <LearnerNotesList
              notes={visibleOwnNotes}
              targets={learnerNotes.targets}
              defaultThemeId={
                activeThemeFilter === "" || activeThemeFilter === OTHER_THEME_FILTER
                  ? null
                  : Number(activeThemeFilter)
              }
              emptyState={
                <EmptyState {...(ownNotes.length === 0 ? EMPTY_MESSAGES.memo : NO_MATCH)} />
              }
              onSaved={saveOwnNote}
              // Functional update: two quick deletes must both stick.
              onDeleted={(id) => setOwnNotes((prev) => prev.filter((note) => note.id !== id))}
              contentTypes={contentTypes}
            />
          ))}

        {tab === "chat" &&
          savedChatNotes &&
          (!savedChatNotes.loadFailed && chatNotes.length === 0 ? (
            <EmptyState {...EMPTY_MESSAGES.chat} />
          ) : !savedChatNotes.loadFailed && visibleChatNotes.length === 0 ? (
            <EmptyState {...NO_MATCH} />
          ) : (
            <SavedChatNotesList
              notes={visibleChatNotes}
              loadFailed={savedChatNotes.loadFailed}
              // Functional update: two quick deletes must both stick.
              onDeleted={(id) => setChatNotes((prev) => prev.filter((note) => note.id !== id))}
              onMemoSaved={(id, memo) =>
                setChatNotes((prev) =>
                  prev.map((note) => (note.id === id ? { ...note, memo } : note))
                )
              }
              canAskChat={canAskChat}
              contentTypes={contentTypes}
              onFollowUp={followUp}
            />
          ))}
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
              // Closed too: on a phone the sheet would hide the tab it just switched to. The
              // conversation stays and comes back with the same item's button.
              onShowSaved: () => {
                setTab("chat");
                setChatOpen(false);
              },
            }}
          />
        )}
      </div>
    </ReviewListDetailCacheProvider>
  );
}
