"use client";

import {
  Check,
  MessageCircleQuestion,
  MoreHorizontal,
  Pencil,
  PencilLine,
  Trash2,
  Undo2,
} from "lucide-react";
import Link from "next/link";
import { type ReactNode, useRef, useState } from "react";
import { MarkdownRenderer } from "@/app/components/MarkdownRenderer";
import { ReviewNoteMemoField } from "@/app/components/ReviewNoteEditor";
import { AI_CHAT_SAVED_NOTE_MEMO_MAX_LENGTH } from "@/app/constants/ai-chat";
import { type SavedChatNoteView, savedChatNoteTurns } from "@/app/lib/ai-chat-saved-notes";
import { formatDate } from "@/app/lib/format-date";
import type { LearnerNoteView } from "@/app/lib/learner-notes";
import { canOpenInPlace, reviewListDetailUrl } from "@/app/lib/review-list-detail";
import type { ReviewListItemView } from "@/app/services/api/review-list-server";
import type { ContentType } from "@/app/types";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Textarea } from "@/components/ui/textarea";
import { ReviewListDetailToggle } from "./ReviewListDetailPanel";

export type RecordKind = "ai" | "memo" | "chat";

export const RECORD_KIND_LABELS: Record<RecordKind, string> = {
  ai: "AI指摘",
  memo: "メモ",
  chat: "シンラビ",
};

const TAG_CLASSES: Record<RecordKind, string> = {
  ai: "bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-100",
  memo: "bg-sky-100 text-sky-900 dark:bg-sky-900/40 dark:text-sky-100",
  chat: "bg-purple-100 text-purple-900 dark:bg-purple-900/40 dark:text-purple-100",
};

/** Same colors on the filter chips and on each record, so the chip explains the tag. */
export function RecordTag({ kind }: { kind: RecordKind }) {
  return (
    <span
      className={`inline-block shrink-0 rounded px-1.5 py-0.5 text-[11px] font-semibold leading-none ${TAG_CLASSES[kind]}`}
    >
      {RECORD_KIND_LABELS[kind]}
    </span>
  );
}

type MenuItem = { label: string; icon: ReactNode; onSelect: () => void; disabled?: boolean };

/** 「…」: the actions a record needs now and then, kept off the list itself (#632). */
function RecordMenu({ items }: { items: MenuItem[] }) {
  const [open, setOpen] = useState(false);
  const picked = useRef(false);
  if (items.length === 0) return null;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-8"
          aria-label="ほかの操作"
          title="ほかの操作"
        >
          <MoreHorizontal className="size-4" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-auto p-1"
        // Radix returns focus to the trigger on close. After a pick that would pull it away from
        // the memo field or the chat box the action just focused; on Escape it is what we want.
        onCloseAutoFocus={(event) => {
          if (picked.current) event.preventDefault();
          picked.current = false;
        }}
      >
        <div className="flex flex-col">
          {items.map((item) => (
            <Button
              key={item.label}
              type="button"
              variant="ghost"
              size="sm"
              className="justify-start"
              disabled={item.disabled}
              onClick={() => {
                picked.current = true;
                setOpen(false);
                item.onSelect();
              }}
            >
              {item.icon}
              {item.label}
            </Button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}

export type ReviewListActions = {
  /** Key of the flag or card being saved: its buttons are disabled meanwhile. */
  pending: string | null;
  canAskChat: boolean;
  onUnderstood: (item: ReviewListItemView, next: boolean) => void;
  onUnderstoodAll: (items: readonly ReviewListItemView[], cardKey: string) => void;
  onAsk: (item: ReviewListItemView) => void;
  onFlagMemoSaved: (item: ReviewListItemView, memo: string | null) => void;
  onEditNote: (note: LearnerNoteView) => void;
  onDeleteNote: (id: number) => void;
  deletingNoteId: number | null;
  onFollowUp: (note: SavedChatNoteView) => void;
  onChatMemoSaved: (id: number, memo: string | null) => void;
  onDeleteChat: (id: number) => void;
  deletingChatId: number | null;
};

/** One flagged requirement: what was flagged and the one main action, 「理解した」. */
function FlagEntry({
  item,
  cardKey,
  actions,
}: {
  item: ReviewListItemView;
  cardKey: string;
  actions: ReviewListActions;
}) {
  const [editingMemo, setEditingMemo] = useState(false);
  const key = `${item.contentId}:${item.requirementKey}`;
  const menu: MenuItem[] = [
    {
      label: item.memo ? "メモを直す" : "メモを書く",
      icon: <PencilLine className="size-4" />,
      onSelect: () => setEditingMemo(true),
    },
  ];
  if (actions.canAskChat) {
    // Prefilled only: nothing is sent (or counted) until the learner sends it (#614).
    menu.push({
      label: "シンラビに聞く",
      icon: <MessageCircleQuestion className="size-4" />,
      onSelect: () => actions.onAsk(item),
    });
  }

  return (
    <li className="space-y-2 py-3">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <RecordTag kind="ai" />
            <p className="text-sm font-medium">{item.requirementName}</p>
            {item.reviewed && <span className="text-xs text-muted-foreground">復習済み</span>}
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
          <p className="mt-1 whitespace-pre-wrap text-sm text-muted-foreground">{item.comment}</p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {item.reviewed ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={actions.pending === key}
              onClick={() => actions.onUnderstood(item, false)}
            >
              <Undo2 className="size-4" />
              要復習に戻す
            </Button>
          ) : (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={actions.pending === key || actions.pending === cardKey}
              onClick={() => actions.onUnderstood(item, true)}
            >
              <Check className="size-4" />
              理解した
            </Button>
          )}
          <RecordMenu items={menu} />
        </div>
      </div>
      {editingMemo ? (
        <ReviewNoteMemoField
          contentId={item.contentId}
          requirementKey={item.requirementKey}
          initialMemo={item.memo}
          onSaved={(memo) => actions.onFlagMemoSaved(item, memo)}
          onDone={() => setEditingMemo(false)}
          autoFocus
        />
      ) : (
        item.memo && (
          <p className="whitespace-pre-wrap rounded-md bg-muted px-3 py-2 text-sm">{item.memo}</p>
        )
      )}
    </li>
  );
}

function NoteEntry({ note, actions }: { note: LearnerNoteView; actions: ReviewListActions }) {
  return (
    <li className="space-y-1 py-3">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <RecordTag kind="memo" />
            <p className="text-sm font-medium">{note.title}</p>
          </div>
          {note.body && (
            <p className="mt-1 whitespace-pre-wrap text-sm text-muted-foreground">{note.body}</p>
          )}
          <p className="mt-1 text-xs text-muted-foreground">{formatDate(note.createdAt)} に追加</p>
        </div>
        <RecordMenu
          items={[
            {
              label: "編集",
              icon: <Pencil className="size-4" />,
              onSelect: () => actions.onEditNote(note),
            },
            {
              label: "削除",
              icon: <Trash2 className="size-4" />,
              disabled: actions.deletingNoteId === note.id,
              onSelect: () => actions.onDeleteNote(note.id),
            },
          ]}
        />
      </div>
    </li>
  );
}

/** The learner's memo on one saved answer, edited in place, cleared by saving blank. */
function ChatMemoEditor({
  noteId,
  memo,
  onSaved,
  onClose,
}: {
  noteId: number;
  memo: string | null;
  onSaved: (id: number, memo: string | null) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(memo ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(next: string) {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/ai-chat/saved-notes", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: noteId, memo: next }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        note?: { memo: string | null };
        error?: string;
      };
      if (!res.ok || !body.note) {
        setError(body.error ?? "メモの保存に失敗しました。時間をおいてもう一度試してください。");
        return;
      }
      onSaved(noteId, body.note.memo);
      onClose();
    } catch {
      setError("メモの保存に失敗しました。時間をおいてもう一度試してください。");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        void save(draft);
      }}
    >
      <Textarea
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        maxLength={AI_CHAT_SAVED_NOTE_MEMO_MAX_LENGTH}
        rows={3}
        aria-label="この回答へのメモ"
        placeholder="分かったこと、あとで試したいことなど"
        autoFocus
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" disabled={saving}>
          {saving ? "保存中…" : "保存する"}
        </Button>
        <Button type="button" variant="outline" size="sm" disabled={saving} onClick={onClose}>
          やめる
        </Button>
        {memo && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={saving}
            onClick={() => void save("")}
          >
            メモを消す
          </Button>
        )}
        <span className="ml-auto text-xs text-muted-foreground">
          {draft.length}/{AI_CHAT_SAVED_NOTE_MEMO_MAX_LENGTH}
        </span>
      </div>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </form>
  );
}

/**
 * A saved answer: the question and the start of the answer only, since answers run long and a
 * list of them buried everything else (#632). 「全文を見る」 shows the whole conversation.
 */
function ChatEntry({ note, actions }: { note: SavedChatNoteView; actions: ReviewListActions }) {
  const [expanded, setExpanded] = useState(false);
  const [editingMemo, setEditingMemo] = useState(false);
  const turns = savedChatNoteTurns(note);
  const menu: MenuItem[] = [
    {
      label: note.memo ? "メモを直す" : "メモを書く",
      icon: <PencilLine className="size-4" />,
      onSelect: () => setEditingMemo(true),
    },
  ];
  if (actions.canAskChat) {
    menu.push({
      label: "続けて聞く",
      icon: <MessageCircleQuestion className="size-4" />,
      onSelect: () => actions.onFollowUp(note),
    });
  }
  menu.push({
    label: "削除",
    icon: <Trash2 className="size-4" />,
    disabled: actions.deletingChatId === note.id,
    onSelect: () => actions.onDeleteChat(note.id),
  });

  return (
    <li className="space-y-2 py-3">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <RecordTag kind="chat" />
            <p className="whitespace-pre-wrap text-sm font-medium">Q. {note.question}</p>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            {formatDate(note.createdAt)} に保存
            {note.followUps.length > 0 && ` ・ 会話（${note.followUps.length + 1}往復）`}
          </p>
        </div>
        <RecordMenu items={menu} />
      </div>
      {expanded ? (
        <div className="space-y-3">
          {turns.map((turn, index) => (
            // Turns of a saved note never change, so the position is a stable key.
            // biome-ignore lint/suspicious/noArrayIndexKey: fixed, never reordered
            <div key={index} className="space-y-2">
              {index > 0 && (
                <p className="whitespace-pre-wrap text-sm font-medium">Q. {turn.question}</p>
              )}
              <div className="rounded-lg bg-muted px-3 py-2 text-sm">
                <MarkdownRenderer content={turn.answer} />
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="relative max-h-24 overflow-hidden rounded-lg bg-muted px-3 py-2 text-sm">
          <MarkdownRenderer content={note.answer} />
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-muted" />
        </div>
      )}
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
        className="text-xs text-primary underline-offset-2 hover:underline"
      >
        {expanded ? "たたむ" : note.followUps.length > 0 ? "やり取りをすべて見る" : "全文を見る"}
      </button>
      {editingMemo ? (
        <ChatMemoEditor
          noteId={note.id}
          memo={note.memo}
          onSaved={actions.onChatMemoSaved}
          onClose={() => setEditingMemo(false)}
        />
      ) : (
        note.memo && (
          <p className="whitespace-pre-wrap rounded-md border-l-4 border-primary bg-muted/50 px-3 py-2 text-sm">
            {note.memo}
          </p>
        )
      )}
    </li>
  );
}

/** The card's 「開く」 shows the submission of its newest flag. */
function latestFlagged(items: readonly ReviewListItemView[]): ReviewListItemView {
  return items.reduce((latest, item) =>
    item.flaggedAt > latest.flaggedAt ||
    (item.flaggedAt === latest.flaggedAt && item.flaggedReviewId > latest.flaggedReviewId)
      ? item
      : latest
  );
}

/** Everything recorded about one content (or one theme as a whole, or その他). */
export type RecordCard = {
  key: string;
  contentId: number | null;
  /** 「テーマ全体」 for a theme as a whole; null for その他, whose section heading says it all. */
  title: string | null;
  href: string | null;
  flags: ReviewListItemView[];
  notes: LearnerNoteView[];
  chats: SavedChatNoteView[];
};

export function RecordCardView({
  card,
  contentType,
  actions,
}: {
  card: RecordCard;
  contentType: ContentType | undefined;
  actions: ReviewListActions;
}) {
  const cardKey = `card:${card.key}`;
  const openFlags = card.flags.filter((item) => !item.reviewed);
  const latest = card.flags.length > 0 ? latestFlagged(card.flags) : null;
  const oneSubmission =
    latest !== null && card.flags.every((item) => item.flaggedReviewId === latest.flaggedReviewId);

  return (
    <li className="rounded-lg border border-border px-4 pt-3 pb-1">
      <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        {card.title && card.href ? (
          <Link href={card.href} className="font-medium text-primary hover:underline">
            {card.title}
          </Link>
        ) : (
          card.title && <p className="font-medium">{card.title}</p>
        )}
        {openFlags.length > 1 && (
          <button
            type="button"
            disabled={actions.pending !== null}
            onClick={() => actions.onUnderstoodAll(openFlags, cardKey)}
            className="text-xs text-primary underline-offset-2 hover:underline disabled:opacity-50"
          >
            指摘をまとめて理解した
          </button>
        )}
      </div>
      {card.contentId !== null &&
        card.href &&
        (latest ? (
          // Keyed by submission, not URL: marking a flag of the same submission must not close
          // the open panel, but a newer submission must not keep showing the old one.
          <ReviewListDetailToggle
            key={latest.flaggedReviewId}
            url={reviewListDetailUrl({
              contentId: card.contentId,
              reviewId: latest.flaggedReviewId,
              requirementKey: latest.requirementKey,
            })}
            href={card.href}
            forItem
            submissionTitle={oneSubmission ? undefined : "いちばん新しい指摘が出たときの提出"}
          />
        ) : (
          canOpenInPlace(contentType) && (
            <ReviewListDetailToggle
              url={reviewListDetailUrl({ contentId: card.contentId })}
              href={card.href}
            />
          )
        ))}
      <ul className="divide-y divide-border">
        {card.flags.map((item) => (
          <FlagEntry
            key={`${item.contentId}:${item.requirementKey}:${item.reviewId ?? "r"}`}
            item={item}
            cardKey={cardKey}
            actions={actions}
          />
        ))}
        {card.notes.map((note) => (
          <NoteEntry key={`note:${note.id}`} note={note} actions={actions} />
        ))}
        {card.chats.map((note) => (
          <ChatEntry key={`chat:${note.id}`} note={note} actions={actions} />
        ))}
      </ul>
    </li>
  );
}
