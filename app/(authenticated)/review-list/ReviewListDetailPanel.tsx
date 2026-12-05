"use client";

import { ChevronDown, ChevronUp } from "lucide-react";
import dynamic from "next/dynamic";
import { createContext, type ReactNode, useContext, useRef, useState } from "react";
import type { ReviewListDetail } from "@/app/lib/review-list-detail";
import { Button } from "@/components/ui/button";

type DetailCache = Map<string, ReviewListDetail>;

// One cache per page: an item opened once is not fetched again until the page is reloaded.
const DetailCacheContext = createContext<DetailCache | null>(null);

export function ReviewListDetailCacheProvider({ children }: { children: ReactNode }) {
  const cache = useRef<DetailCache>(new Map());
  return (
    <DetailCacheContext.Provider value={cache.current}>{children}</DetailCacheContext.Provider>
  );
}

type LoadState =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; detail: ReviewListDetail };

// Loaded with the first opened item: the Markdown / highlight bundle stays off the list page.
const DetailBody = dynamic(() => import("./ReviewListDetailBody"), {
  ssr: false,
  loading: () => (
    <p className="text-sm text-muted-foreground" role="status">
      読み込み中…
    </p>
  ),
});

/**
 * 「詳しく見る」 for one review-list entry (#624). Fetches only when first opened; the list page
 * itself loads nothing extra.
 */
export function ReviewListDetailToggle({
  url,
  href,
  forItem = false,
  label = "詳しく見る",
  submissionTitle,
}: {
  url: string;
  /** Content page, for what cannot be shown here. */
  href: string;
  /** An AI review item: also shows the flagged submission and the model answer. */
  forItem?: boolean;
  label?: string;
  /** Heading over the flagged submission when the default one would not be true. */
  submissionTitle?: string;
}) {
  const cache = useContext(DetailCacheContext);
  const cached = cache?.get(url);
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<LoadState>(
    cached ? { kind: "ready", detail: cached } : { kind: "idle" }
  );

  async function load() {
    setState({ kind: "loading" });
    try {
      const response = await fetch(url, { cache: "no-store" });
      const json = (await response.json().catch(() => null)) as
        | (ReviewListDetail & { error?: undefined })
        | { error?: string }
        | null;
      if (!response.ok || !json || "error" in json) {
        setState({
          kind: "error",
          message:
            response.status === 403
              ? "このコンテンツは今は見られません。"
              : "読み込みに失敗しました。もう一度お試しください。",
        });
        return;
      }
      const detail = json as ReviewListDetail;
      cache?.set(url, detail);
      setState({ kind: "ready", detail });
    } catch {
      setState({ kind: "error", message: "読み込みに失敗しました。もう一度お試しください。" });
    }
  }

  function toggle() {
    const next = !open;
    setOpen(next);
    if (next && (state.kind === "idle" || state.kind === "error")) {
      const hit = cache?.get(url);
      if (hit) {
        setState({ kind: "ready", detail: hit });
      } else {
        void load();
      }
    }
  }

  return (
    <div className="min-w-0 space-y-3">
      <Button type="button" variant="ghost" size="sm" aria-expanded={open} onClick={toggle}>
        {open ? <ChevronUp className="size-4" /> : <ChevronDown className="size-4" />}
        {open ? "閉じる" : label}
      </Button>
      {open && (
        <div className="min-w-0 max-w-full rounded-md border border-border bg-background p-3 sm:p-4">
          {state.kind === "loading" || state.kind === "idle" ? (
            <p className="text-sm text-muted-foreground" role="status">
              読み込み中…
            </p>
          ) : state.kind === "error" ? (
            <p className="text-sm text-destructive" role="alert">
              {state.message}
            </p>
          ) : (
            <DetailBody
              detail={state.detail}
              href={href}
              forItem={forItem}
              submissionTitle={submissionTitle}
            />
          )}
        </div>
      )}
    </div>
  );
}
