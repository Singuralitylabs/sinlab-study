"use client";

import { type FormEvent, useEffect, useRef, useState } from "react";
import {
  LEARNER_NOTE_BODY_MAX_LENGTH,
  LEARNER_NOTE_TITLE_MAX_LENGTH,
} from "@/app/constants/review-list";
import type { LearnerNoteRow, LearnerNoteTarget } from "@/app/lib/learner-notes";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

/** Select value for 「その他」 (no theme). Theme ids are positive, so it cannot collide. */
const OTHER_THEME_VALUE = "other";

export type LearnerNoteDialogMode =
  /** Learner picks the theme (or その他) and, optionally, a content. */
  | { kind: "pick"; targets: LearnerNoteTarget[]; defaultThemeId: number | null }
  /** Fixed to one content (content detail page). */
  | { kind: "fixed"; themeId: number; contentId: number; label: string }
  | { kind: "edit"; id: number; label: string; title: string; body: string };

const selectClassName =
  "h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm disabled:opacity-50";

export function LearnerNoteDialog({
  open,
  onOpenChange,
  mode,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: LearnerNoteDialogMode;
  onSaved: (note: LearnerNoteRow) => void;
}) {
  const [themeValue, setThemeValue] = useState("");
  const [phaseValue, setPhaseValue] = useState("");
  const [contentValue, setContentValue] = useState("");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Read through a ref: callers pass a fresh mode object on every render, and resetting on each
  // one would wipe what the learner is typing.
  const modeRef = useRef(mode);
  modeRef.current = mode;

  // Reset each time it opens, so a cancelled draft does not come back in the next note.
  useEffect(() => {
    if (!open) return;
    const mode = modeRef.current;
    setError(null);
    if (mode.kind === "edit") {
      setTitle(mode.title);
      setBody(mode.body);
      return;
    }
    setTitle("");
    setBody("");
    setPhaseValue("");
    setContentValue("");
    if (mode.kind === "pick") {
      const first = mode.defaultThemeId ?? mode.targets[0]?.themeId ?? null;
      setThemeValue(first === null ? OTHER_THEME_VALUE : String(first));
    }
  }, [open]);

  const pickedTarget =
    mode.kind === "pick" && themeValue !== OTHER_THEME_VALUE
      ? mode.targets.find((target) => String(target.themeId) === themeValue)
      : undefined;
  const phases = pickedTarget ? phasesOf(pickedTarget) : [];
  const phaseContents =
    pickedTarget?.contents.filter((content) => String(content.phaseId) === phaseValue) ?? [];

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (title.trim() === "") {
      setError("タイトルを入力してください");
      return;
    }
    let request: { method: "POST" | "PATCH"; payload: Record<string, unknown> };
    if (mode.kind === "edit") {
      request = { method: "PATCH", payload: { id: mode.id, title, body } };
    } else if (mode.kind === "fixed") {
      request = {
        method: "POST",
        payload: { themeId: mode.themeId, contentId: mode.contentId, title, body },
      };
    } else {
      const themeId = themeValue === OTHER_THEME_VALUE ? null : Number(themeValue);
      const contentId = themeId === null || contentValue === "" ? null : Number(contentValue);
      request = { method: "POST", payload: { themeId, contentId, title, body } };
    }

    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/learner-notes", {
        method: request.method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request.payload),
      });
      const json = (await res.json().catch(() => ({}))) as {
        note?: LearnerNoteRow;
        error?: string;
      };
      if (!res.ok || !json.note) {
        setError(json.error ?? "保存に失敗しました。時間をおいてもう一度試してください。");
        return;
      }
      onSaved(json.note);
      onOpenChange(false);
    } catch {
      setError("保存に失敗しました。時間をおいてもう一度試してください。");
    } finally {
      setSaving(false);
    }
  }

  const headerTitle = mode.kind === "edit" ? "メモを編集" : "復習リストに追加";
  const description =
    mode.kind === "pick"
      ? "テーマを選び、決まったコンテンツのメモならフェーズとコンテンツも選んでください。どのテーマにも入らないメモは「その他」を選びます。"
      : `${mode.label} のメモです。`;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form onSubmit={(event) => void submit(event)} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{headerTitle}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>

          {mode.kind === "pick" && (
            <>
              <div className="grid gap-1.5">
                <Label htmlFor="learner-note-theme">テーマ</Label>
                <select
                  id="learner-note-theme"
                  value={themeValue}
                  onChange={(event) => {
                    setThemeValue(event.target.value);
                    setPhaseValue("");
                    setContentValue("");
                  }}
                  className={selectClassName}
                >
                  {mode.targets.map((target) => (
                    <option key={target.themeId} value={target.themeId}>
                      {target.themeName}
                    </option>
                  ))}
                  <option value={OTHER_THEME_VALUE}>その他</option>
                </select>
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="learner-note-phase">フェーズ（任意）</Label>
                <select
                  id="learner-note-phase"
                  value={phaseValue}
                  onChange={(event) => {
                    const next = event.target.value;
                    setPhaseValue(next);
                    // A phase is only a filter: picking one picks its first content, so a memo
                    // never ends up theme-wide just because the second select was left alone.
                    const first = pickedTarget?.contents.find(
                      (content) => String(content.phaseId) === next
                    );
                    setContentValue(first ? String(first.contentId) : "");
                  }}
                  disabled={!pickedTarget}
                  className={selectClassName}
                >
                  <option value="">
                    {pickedTarget ? "選ばない（テーマ全体のメモ）" : "（選べません）"}
                  </option>
                  {phases.map((phase) => (
                    <option key={phase.phaseId} value={phase.phaseId}>
                      {phase.phaseName}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="learner-note-content">コンテンツ</Label>
                <select
                  id="learner-note-content"
                  value={contentValue}
                  onChange={(event) => setContentValue(event.target.value)}
                  disabled={phaseContents.length === 0}
                  className={selectClassName}
                >
                  {phaseContents.length === 0 && (
                    <option value="">
                      {pickedTarget ? "フェーズを選ぶと選べます" : "（選べません）"}
                    </option>
                  )}
                  {phaseContents.map((content) => (
                    <option key={content.contentId} value={content.contentId}>
                      {content.title}
                    </option>
                  ))}
                </select>
              </div>
            </>
          )}

          <div className="grid gap-1.5">
            <Label htmlFor="learner-note-title">タイトル</Label>
            <Input
              id="learner-note-title"
              value={title}
              maxLength={LEARNER_NOTE_TITLE_MAX_LENGTH}
              onChange={(event) => setTitle(event.target.value)}
              placeholder="例: push と unshift の違い"
              required
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="learner-note-body">メモ（任意）</Label>
            <Textarea
              id="learner-note-body"
              value={body}
              maxLength={LEARNER_NOTE_BODY_MAX_LENGTH}
              onChange={(event) => setBody(event.target.value)}
              rows={5}
            />
            <p className="text-right text-xs text-muted-foreground">
              {body.length}/{LEARNER_NOTE_BODY_MAX_LENGTH}
            </p>
          </div>

          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              やめる
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? "保存中…" : mode.kind === "edit" ? "保存する" : "追加する"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** DELETE /api/learner-notes. 404 counts as done: it is already gone (deleted in another tab). */
export async function deleteLearnerNote(id: number): Promise<boolean> {
  try {
    const res = await fetch("/api/learner-notes", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id }),
    });
    return res.ok || res.status === 404;
  } catch {
    return false;
  }
}

/** The target's phases in learning order (its contents already are). */
function phasesOf(target: LearnerNoteTarget): { phaseId: number; phaseName: string }[] {
  const phases: { phaseId: number; phaseName: string }[] = [];
  const seen = new Set<number>();
  for (const content of target.contents) {
    if (seen.has(content.phaseId)) continue;
    seen.add(content.phaseId);
    phases.push({ phaseId: content.phaseId, phaseName: content.phaseName });
  }
  return phases;
}
