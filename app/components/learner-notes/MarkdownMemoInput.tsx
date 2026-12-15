"use client";

import { useState } from "react";
import { MarkdownRenderer } from "@/app/components/MarkdownRenderer";
import { Textarea } from "@/components/ui/textarea";

/** How a learner memo is shown wherever it is read back: Markdown, line breaks as typed (#634). */
export function MemoMarkdown({ content, className }: { content: string; className?: string }) {
  return <MarkdownRenderer content={content} breaks className={`prose-sm ${className ?? ""}`} />;
}

/**
 * Memo field that takes Markdown, with 「書く / プレビュー」 so the learner can check how it reads
 * before saving. The stored text is the same string as before; only its display changed.
 */
export function MarkdownMemoInput({
  id,
  value,
  onChange,
  maxLength,
  rows = 5,
  placeholder,
  ariaLabel,
  autoFocus = false,
}: {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  maxLength: number;
  rows?: number;
  placeholder?: string;
  ariaLabel?: string;
  autoFocus?: boolean;
}) {
  const [preview, setPreview] = useState(false);
  const tab = (active: boolean) =>
    `rounded px-2 py-0.5 text-xs ${
      active
        ? "bg-muted font-medium text-foreground"
        : "text-muted-foreground hover:text-foreground"
    }`;

  return (
    <div className="min-w-0 space-y-1.5">
      <div className="flex items-center gap-1">
        <button
          type="button"
          aria-pressed={!preview}
          className={tab(!preview)}
          onClick={() => setPreview(false)}
        >
          書く
        </button>
        <button
          type="button"
          aria-pressed={preview}
          className={tab(preview)}
          onClick={() => setPreview(true)}
        >
          プレビュー
        </button>
        <span className="ml-auto text-xs text-muted-foreground">Markdown が使えます</span>
      </div>
      {preview ? (
        <div className="min-h-[5rem] rounded-md border border-input px-3 py-2">
          {value.trim() === "" ? (
            <p className="text-sm text-muted-foreground">まだ何も書いていません。</p>
          ) : (
            <MemoMarkdown content={value} />
          )}
        </div>
      ) : (
        <Textarea
          id={id}
          value={value}
          maxLength={maxLength}
          onChange={(event) => onChange(event.target.value)}
          rows={rows}
          placeholder={placeholder}
          aria-label={ariaLabel}
          autoFocus={autoFocus}
        />
      )}
    </div>
  );
}
