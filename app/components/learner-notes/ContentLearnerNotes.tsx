"use client";

import { NotebookPen, Pencil, Trash2 } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { LEARNER_NOTE_OPEN_EVENT } from "@/app/constants/review-list";
import type { LearnerNoteRow } from "@/app/lib/learner-notes";
import { Button } from "@/components/ui/button";
import {
  deleteLearnerNote,
  LearnerNoteDialog,
  type LearnerNoteDialogMode,
} from "./LearnerNoteDialog";

/** Top-of-page shortcut; the section at the bottom owns the dialog and the list. */
export function LearnerNoteAddButton() {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={() => window.dispatchEvent(new Event(LEARNER_NOTE_OPEN_EVENT))}
    >
      <NotebookPen className="size-4" />
      復習リストに追加
    </Button>
  );
}

/** The learner's own notes on this content (#607), replacing the single 学習メモ field. */
export function ContentLearnerNotes({
  themeId,
  contentId,
  contentTitle,
  initialNotes,
}: {
  themeId: number;
  contentId: number;
  contentTitle: string;
  initialNotes: LearnerNoteRow[];
}) {
  const [notes, setNotes] = useState(initialNotes);
  const [dialogMode, setDialogMode] = useState<LearnerNoteDialogMode | null>(null);
  const [deleting, setDeleting] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const addMode: LearnerNoteDialogMode = {
    kind: "fixed",
    themeId,
    contentId,
    label: `「${contentTitle}」`,
  };

  useEffect(() => {
    const open = () => {
      document.getElementById("learner-notes")?.scrollIntoView({ block: "start" });
      setDialogMode({ kind: "fixed", themeId, contentId, label: `「${contentTitle}」` });
    };
    window.addEventListener(LEARNER_NOTE_OPEN_EVENT, open);
    return () => window.removeEventListener(LEARNER_NOTE_OPEN_EVENT, open);
  }, [themeId, contentId, contentTitle]);

  async function remove(id: number) {
    setDeleting(id);
    setError(null);
    const ok = await deleteLearnerNote(id);
    setDeleting(null);
    if (ok) {
      setNotes((prev) => prev.filter((note) => note.id !== id));
    } else {
      setError("削除に失敗しました。時間をおいてもう一度試してください。");
    }
  }

  return (
    <section id="learner-notes" className="mb-6 scroll-mt-20">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">自分のメモ</h2>
        <Button type="button" size="sm" onClick={() => setDialogMode(addMode)}>
          <NotebookPen className="size-4" />
          復習リストに追加
        </Button>
      </div>
      <p className="mb-3 text-sm text-muted-foreground">
        気づいたことや覚えておきたいことを、何件でも残せます。
        <Link href="/review-list?tab=memo" className="text-primary hover:underline">
          復習リストの「自分のメモ」
        </Link>
        にも並びます。
      </p>
      {error && (
        <p role="alert" className="mb-2 text-sm text-destructive">
          {error}
        </p>
      )}
      {notes.length > 0 && (
        <ul className="space-y-3">
          {notes.map((note) => (
            <li key={note.id} className="rounded-lg border border-border p-4">
              <div className="flex items-start justify-between gap-2">
                <p className="min-w-0 font-medium">{note.title}</p>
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
            </li>
          ))}
        </ul>
      )}
      <LearnerNoteDialog
        open={dialogMode !== null}
        onOpenChange={(open) => {
          if (!open) setDialogMode(null);
        }}
        mode={dialogMode ?? addMode}
        onSaved={(saved) =>
          setNotes((prev) =>
            prev.some((note) => note.id === saved.id)
              ? prev.map((note) => (note.id === saved.id ? saved : note))
              : [...prev, saved]
          )
        }
      />
    </section>
  );
}
