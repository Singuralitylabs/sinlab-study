"use client";

import { useEffect, useState } from "react";
import { REVIEW_NOTE_MEMO_MAX_LENGTH } from "@/app/constants/review-list";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

export async function putReviewNote(body: {
  contentId: number;
  requirementKey: string | null;
  memo?: string | null;
  understood?: boolean;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const response = await fetch("/api/review-notes", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { error?: string } | null;
    return { ok: false, error: payload?.error ?? "保存に失敗しました" };
  }
  return { ok: true };
}

export function ReviewNoteMemoField({
  contentId,
  requirementKey,
  initialMemo,
  placeholder = "一言メモ",
  className,
  onSaved,
  onDone,
  autoFocus = false,
}: {
  contentId: number;
  requirementKey: string | null;
  initialMemo: string | null;
  placeholder?: string;
  className?: string;
  /** Lets a parent that re-mounts this field (tab switch) keep the saved text. */
  onSaved?: (memo: string | null) => void;
  /** Shows 「完了」: closes only after unsaved text is saved, so a failed save stays visible. */
  onDone?: () => void;
  autoFocus?: boolean;
}) {
  const [memo, setMemo] = useState(initialMemo ?? "");
  // Compare blur against the last successful save, not mount-time props (empty → "x" → empty
  // would otherwise skip the second save and leave "x" after reload).
  const [lastSavedMemo, setLastSavedMemo] = useState(initialMemo ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedFlash, setSavedFlash] = useState(false);

  useEffect(() => {
    const next = initialMemo ?? "";
    setMemo(next);
    setLastSavedMemo(next);
  }, [initialMemo]);

  async function save(next: string): Promise<boolean> {
    if (next.length > REVIEW_NOTE_MEMO_MAX_LENGTH) {
      setError(`${REVIEW_NOTE_MEMO_MAX_LENGTH}文字以内で入力してください`);
      return false;
    }
    setSaving(true);
    setError(null);
    const result = await putReviewNote({
      contentId,
      requirementKey,
      memo: next === "" ? null : next,
    });
    setSaving(false);
    if (!result.ok) {
      setError(result.error);
      return false;
    }
    setLastSavedMemo(next);
    onSaved?.(next === "" ? null : next);
    setSavedFlash(true);
    window.setTimeout(() => setSavedFlash(false), 1200);
    return true;
  }

  return (
    <div className={className}>
      <Textarea
        value={memo}
        placeholder={placeholder}
        rows={2}
        maxLength={REVIEW_NOTE_MEMO_MAX_LENGTH}
        disabled={saving}
        autoFocus={autoFocus}
        onChange={(event) => setMemo(event.target.value)}
        onBlur={() => {
          if (memo !== lastSavedMemo) {
            void save(memo);
          }
        }}
        className="min-h-[2.5rem] text-sm"
      />
      <div className="mt-1 flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>
          {memo.length}/{REVIEW_NOTE_MEMO_MAX_LENGTH}
          {saving ? " · 保存中…" : savedFlash ? " · 保存しました" : null}
        </span>
        <span className="flex items-center gap-2">
          {error && <span className="text-destructive">{error}</span>}
          {lastSavedMemo !== "" && !saving && (
            <button
              type="button"
              className="underline-offset-2 hover:text-foreground hover:underline"
              // Keep focus in the textarea: its blur would save the typed text first and remove
              // this button before the click lands.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                setMemo("");
                void save("");
              }}
            >
              メモを消す
            </button>
          )}
          {onDone && (
            <button
              type="button"
              disabled={saving}
              className="font-medium text-primary underline-offset-2 hover:underline"
              // Same as above: without this the blur save and this save would both run.
              onMouseDown={(event) => event.preventDefault()}
              onClick={async () => {
                if (memo === lastSavedMemo || (await save(memo))) onDone();
              }}
            >
              完了
            </button>
          )}
        </span>
      </div>
    </div>
  );
}

export function UnderstoodCheckbox({
  contentId,
  requirementKey,
  initialUnderstood,
}: {
  contentId: number;
  requirementKey: string;
  initialUnderstood: boolean;
}) {
  const [checked, setChecked] = useState(initialUnderstood);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setChecked(initialUnderstood);
  }, [initialUnderstood]);

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-2">
        <Checkbox
          id={`understood-${contentId}-${requirementKey}`}
          checked={checked}
          onCheckedChange={(value) => {
            const next = value === true;
            setChecked(next);
            setError(null);
            void putReviewNote({
              contentId,
              requirementKey,
              understood: next,
            }).then((result) => {
              if (!result.ok) {
                setChecked(!next);
                setError(result.error);
              }
            });
          }}
        />
        <Label
          htmlFor={`understood-${contentId}-${requirementKey}`}
          className="text-sm font-normal cursor-pointer"
        >
          理解した
        </Label>
      </div>
      {error && <p className="text-xs text-destructive">{error}</p>}
    </div>
  );
}
