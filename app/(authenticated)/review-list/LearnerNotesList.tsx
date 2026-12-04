"use client";

import { Pencil, Plus, Trash2 } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import {
  deleteLearnerNote,
  LearnerNoteDialog,
  type LearnerNoteDialogMode,
} from "@/app/components/learner-notes/LearnerNoteDialog";
import { formatDate } from "@/app/lib/format-date";
import type { LearnerNoteRow, LearnerNoteTarget, LearnerNoteView } from "@/app/lib/learner-notes";
import { canOpenInPlace, inPlaceLabel, reviewListDetailUrl } from "@/app/lib/review-list-detail";
import type { ContentType } from "@/app/types";
import { Button } from "@/components/ui/button";
import { ReviewListDetailToggle } from "./ReviewListDetailPanel";

function groupByTheme(notes: readonly LearnerNoteView[]) {
  const groups: { key: string; themeName: string; notes: LearnerNoteView[] }[] = [];
  for (const note of notes) {
    const key = note.themeId === null ? "other" : String(note.themeId);
    const last = groups[groups.length - 1];
    if (last && last.key === key) {
      last.notes.push(note);
    } else {
      groups.push({ key, themeName: note.themeName, notes: [note] });
    }
  }
  return groups;
}

/**
 * 「自分のメモ」 tab body. The list is owned by ReviewListClient: this component unmounts on a tab
 * switch, so keeping it here would undo an add / edit / delete on return.
 */
export function LearnerNotesList({
  notes,
  targets,
  defaultThemeId,
  emptyState,
  onSaved,
  onDeleted,
  contentTypes = {},
}: {
  /** Already filtered by the search box / theme filter. */
  notes: LearnerNoteView[];
  targets: LearnerNoteTarget[];
  defaultThemeId: number | null;
  emptyState: React.ReactNode;
  onSaved: (row: LearnerNoteRow) => void;
  onDeleted: (id: number) => void;
  /** Visible contents' types: which notes can open their content in place (#624). */
  contentTypes?: Record<number, ContentType>;
}) {
  const [dialogMode, setDialogMode] = useState<LearnerNoteDialogMode | null>(null);
  const [deleting, setDeleting] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function remove(id: number) {
    setDeleting(id);
    setError(null);
    const ok = await deleteLearnerNote(id);
    setDeleting(null);
    if (ok) {
      onDeleted(id);
    } else {
      setError("削除に失敗しました。時間をおいてもう一度試してください。");
    }
  }

  return (
    <div className="space-y-6">
      <Button
        type="button"
        size="sm"
        onClick={() => setDialogMode({ kind: "pick", targets, defaultThemeId })}
      >
        <Plus className="size-4" />
        メモを追加
      </Button>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {notes.length === 0 ? (
        emptyState
      ) : (
        <div className="space-y-8">
          {groupByTheme(notes).map((group) => (
            <section key={group.key}>
              <h2 className="mb-3 text-lg font-semibold">{group.themeName}</h2>
              <ul className="space-y-3">
                {group.notes.map((note) => (
                  <li key={note.id} className="rounded-lg border border-border p-4">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        {note.href && (
                          <Link
                            href={note.href}
                            className="text-sm font-medium text-primary hover:underline"
                          >
                            {note.contentTitle ?? "テーマ全体"}
                          </Link>
                        )}
                        <p className="mt-1 font-medium">{note.title}</p>
                      </div>
                      <div className="flex shrink-0 gap-1">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          aria-label="編集"
                          title="編集"
                          onClick={() =>
                            setDialogMode({
                              kind: "edit",
                              id: note.id,
                              label: `「${note.title}」`,
                              title: note.title,
                              body: note.body,
                            })
                          }
                        >
                          <Pencil className="size-4" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          aria-label="削除"
                          title="削除"
                          disabled={deleting === note.id}
                          onClick={() => void remove(note.id)}
                        >
                          <Trash2 className="size-4" />
                        </Button>
                      </div>
                    </div>
                    {note.body && (
                      <p className="mt-1 whitespace-pre-wrap text-sm text-muted-foreground">
                        {note.body}
                      </p>
                    )}
                    <p className="mt-2 text-xs text-muted-foreground">
                      {formatDate(note.createdAt)} に追加
                    </p>
                    {note.contentId !== null &&
                      note.href &&
                      canOpenInPlace(contentTypes[note.contentId]) && (
                        <div className="mt-2">
                          <ReviewListDetailToggle
                            url={reviewListDetailUrl({ contentId: note.contentId })}
                            href={note.href}
                            label={inPlaceLabel(contentTypes[note.contentId])}
                          />
                        </div>
                      )}
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
      <LearnerNoteDialog
        open={dialogMode !== null}
        onOpenChange={(open) => {
          if (!open) setDialogMode(null);
        }}
        mode={dialogMode ?? { kind: "pick", targets, defaultThemeId }}
        onSaved={onSaved}
      />
    </div>
  );
}
