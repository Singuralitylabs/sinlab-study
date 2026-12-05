"use client";

import { MessageCircleQuestion, NotebookPen, Trash2 } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { MarkdownRenderer } from "@/app/components/MarkdownRenderer";
import { AI_CHAT_SAVED_NOTE_MEMO_MAX_LENGTH } from "@/app/constants/ai-chat";
import { type SavedChatNoteView, savedChatNoteTurns } from "@/app/lib/ai-chat-saved-notes";
import { formatDate } from "@/app/lib/format-date";
import { canOpenInPlace, inPlaceLabel, reviewListDetailUrl } from "@/app/lib/review-list-detail";
import type { ContentType } from "@/app/types";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { ReviewListDetailToggle } from "./ReviewListDetailPanel";

function groupByTheme(notes: SavedChatNoteView[]) {
  const groups: { themeId: number; themeName: string; notes: SavedChatNoteView[] }[] = [];
  for (const note of notes) {
    const last = groups[groups.length - 1];
    if (last && last.themeId === note.themeId) {
      last.notes.push(note);
    } else {
      groups.push({ themeId: note.themeId, themeName: note.themeName, notes: [note] });
    }
  }
  return groups;
}

/** The learner's memo on one saved answer: shown as text, edited in place, cleared by saving blank. */
function SavedChatNoteMemo({
  noteId,
  memo,
  onSaved,
}: {
  noteId: number;
  memo: string | null;
  onSaved: (id: number, memo: string | null) => void;
}) {
  const [editing, setEditing] = useState(false);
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
      setEditing(false);
    } catch {
      setError("メモの保存に失敗しました。時間をおいてもう一度試してください。");
    } finally {
      setSaving(false);
    }
  }

  if (!editing) {
    return (
      <div className="space-y-1">
        {memo && (
          <p className="rounded-md border-l-4 border-primary bg-muted/50 px-3 py-2 text-sm whitespace-pre-wrap">
            {memo}
          </p>
        )}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 px-2 text-xs"
          onClick={() => {
            setDraft(memo ?? "");
            setEditing(true);
          }}
        >
          <NotebookPen className="size-3.5" />
          {memo ? "メモを直す" : "メモを書く"}
        </Button>
      </div>
    );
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
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" disabled={saving}>
          {saving ? "保存中…" : "保存する"}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={saving}
          onClick={() => setEditing(false)}
        >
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
 * The list is owned by ReviewListClient: this component unmounts on a tab switch, so keeping it
 * here would bring a deleted item back on return.
 */
export function SavedChatNotesList({
  notes,
  loadFailed,
  onDeleted,
  onMemoSaved,
  canAskChat = false,
  contentTypes = {},
  onFollowUp,
}: {
  notes: SavedChatNoteView[];
  loadFailed: boolean;
  onDeleted: (id: number) => void;
  onMemoSaved: (id: number, memo: string | null) => void;
  /** Chat on: shows 「続けて聞く」. */
  canAskChat?: boolean;
  /** Visible contents' types: which saved answers can open their content in place (#624). */
  contentTypes?: Record<number, ContentType>;
  /** Opens the chat on the review list with this conversation in it (#624). */
  onFollowUp?: (note: SavedChatNoteView) => void;
}) {
  const [deleting, setDeleting] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (loadFailed) {
    return (
      <p className="text-sm text-destructive py-8 text-center">
        シンラビに聞いたことの取得に失敗しました。時間をおいて再読み込みしてください。
      </p>
    );
  }

  async function remove(id: number) {
    setDeleting(id);
    setError(null);
    try {
      const res = await fetch("/api/ai-chat/saved-notes", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id }),
      });
      // 404 means it is already gone (deleted in another tab), which is what the learner wanted.
      if (res.ok || res.status === 404) {
        onDeleted(id);
      } else {
        setError("削除に失敗しました。時間をおいてもう一度試してください。");
      }
    } catch {
      setError("削除に失敗しました。時間をおいてもう一度試してください。");
    } finally {
      setDeleting(null);
    }
  }

  return (
    <div className="space-y-8">
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {groupByTheme(notes).map((group) => (
        <section key={group.themeId}>
          <h2 className="text-lg font-semibold mb-3">{group.themeName}</h2>
          <ul className="space-y-4">
            {group.notes.map((note) => (
              <li key={note.id} className="rounded-lg border border-border p-4 space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <Link href={note.href} className="font-medium text-primary hover:underline">
                      {note.contentTitle}
                    </Link>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {formatDate(note.createdAt)} に保存
                    </p>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    disabled={deleting === note.id}
                    onClick={() => void remove(note.id)}
                    aria-label="削除"
                    title="削除"
                  >
                    <Trash2 className="size-4" />
                  </Button>
                </div>
                <p className="text-sm font-medium whitespace-pre-wrap">Q. {note.question}</p>
                {note.followUps.length > 0 && (
                  <p className="text-xs text-muted-foreground">
                    会話（{note.followUps.length + 1}往復）
                  </p>
                )}
                {/* Open by default: a folded answer hid what the learner saved it for. */}
                <details className="group" open>
                  <summary className="cursor-pointer text-sm text-muted-foreground hover:text-foreground">
                    <span className="group-open:hidden">
                      {note.followUps.length > 0 ? "やり取りを見る" : "シンラビの回答を見る"}
                    </span>
                    <span className="hidden group-open:inline">
                      {note.followUps.length > 0 ? "やり取りをたたむ" : "回答をたたむ"}
                    </span>
                  </summary>
                  <div className="mt-2 space-y-3">
                    {savedChatNoteTurns(note).map((turn, index) => (
                      // Turns of a saved note never change, so the position is a stable key.
                      // biome-ignore lint/suspicious/noArrayIndexKey: fixed, never reordered
                      <div key={index} className="space-y-2">
                        {index > 0 && (
                          <p className="text-sm font-medium whitespace-pre-wrap">
                            Q. {turn.question}
                          </p>
                        )}
                        <div className="rounded-lg bg-muted px-3 py-2 text-sm">
                          <MarkdownRenderer content={turn.answer} />
                        </div>
                      </div>
                    ))}
                  </div>
                </details>
                <SavedChatNoteMemo noteId={note.id} memo={note.memo} onSaved={onMemoSaved} />
                {canOpenInPlace(contentTypes[note.contentId]) && (
                  <ReviewListDetailToggle
                    url={reviewListDetailUrl({ contentId: note.contentId })}
                    href={note.href}
                    label={inPlaceLabel(contentTypes[note.contentId])}
                  />
                )}
                {canAskChat && onFollowUp && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => onFollowUp(note)}
                  >
                    <MessageCircleQuestion className="size-4" />
                    続けて聞く
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
