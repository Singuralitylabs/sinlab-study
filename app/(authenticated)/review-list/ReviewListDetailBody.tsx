"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { MarkdownRenderer } from "@/app/components/MarkdownRenderer";
import { SubmissionCodeBlock } from "@/app/components/SubmissionCodeBlock";
import type { ReviewListDetail } from "@/app/lib/review-list-detail";
import { Button } from "@/components/ui/button";

const PRE_CLASS =
  "rounded-lg bg-muted px-4 py-3 text-sm font-mono overflow-x-auto whitespace-pre max-w-full";

const BODY_HEADINGS: Record<string, string> = {
  exercise: "課題文",
  text: "記事",
  slide: "スライドの解説",
};

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="min-w-0 space-y-2">
      <h3 className="text-sm font-semibold text-muted-foreground">{title}</h3>
      {children}
    </section>
  );
}

export default function ReviewListDetailBody({
  detail,
  href,
  forItem,
  submissionTitle = "指摘されたときの提出",
}: {
  detail: ReviewListDetail;
  href: string;
  forItem: boolean;
  submissionTitle?: string;
}) {
  const { body, flagged, referenceAnswer, referenceAnswerHiddenForRetry } = detail;
  if (!body && !flagged && !referenceAnswer) {
    return (
      <p className="text-sm text-muted-foreground">
        ここで開ける内容はありません。
        <Link href={href} className="text-primary hover:underline">
          コンテンツの画面
        </Link>
        で見てください。
      </p>
    );
  }

  return (
    <div className="min-w-0 space-y-5">
      {body && (
        <Section title={BODY_HEADINGS[detail.contentType] ?? "内容"}>
          <div className="min-w-0 overflow-x-auto">
            <MarkdownRenderer content={body} />
          </div>
        </Section>
      )}
      {forItem &&
        (flagged ? (
          <Section title={submissionTitle}>
            {flagged.submission?.type === "code" ? (
              <SubmissionCodeBlock
                files={flagged.submission.files}
                preClassName={PRE_CLASS}
                showPreviewPanel={false}
              />
            ) : flagged.submission?.type === "url" ? (
              <p className="break-all text-sm">{flagged.submission.url}</p>
            ) : (
              <p className="text-sm text-muted-foreground">提出の内容はありません。</p>
            )}
          </Section>
        ) : (
          <p className="text-sm text-muted-foreground">
            指摘が出たときの提出を読み込めませんでした。
          </p>
        ))}
      {forItem && referenceAnswer && (
        <Section title="模範回答">
          <pre className={PRE_CLASS}>{referenceAnswer}</pre>
        </Section>
      )}
      {forItem && referenceAnswerHiddenForRetry && (
        <p className="text-sm text-muted-foreground">
          再挑戦中のため、模範回答はもう一度提出したあとに表示します。
        </p>
      )}
      {forItem && (
        <Button asChild variant="outline" size="sm">
          <Link href={href}>もう一度解く</Link>
        </Button>
      )}
    </div>
  );
}
