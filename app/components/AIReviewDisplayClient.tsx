"use client";

import type { AIReviewListItem, CodeFile } from "@/app/types";
import { AIReviewDisplayNoSSR } from "./AIReviewDisplayNoSSR";

interface AIReviewDisplayClientProps {
  review: AIReviewListItem;
  contentId?: number;
  memosByKey?: Readonly<Record<string, string | null>>;
  codeFiles?: readonly CodeFile[] | null;
}

export function AIReviewDisplayClient({
  review,
  contentId,
  memosByKey,
  codeFiles,
}: AIReviewDisplayClientProps) {
  return (
    <AIReviewDisplayNoSSR
      review={review}
      defaultExpanded={false}
      contentId={contentId}
      memosByKey={memosByKey}
      codeFiles={codeFiles}
    />
  );
}
