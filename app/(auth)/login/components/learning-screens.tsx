import Image from "next/image";
import { YouTubeEmbed } from "@/app/components/YouTubeEmbed";
import { LOGIN_CLIP_URL } from "@/app/constants/login";

type Step = {
  title: string;
  description: string;
  src: string;
  alt: string;
  aspect: string;
};

// Screenshots of the real app screens (public/images/login/). The exercise, AI review and review
// list screens are the real components filled with made-up data: an exercise that is not in any
// course, and made-up records on real Web development basics contents. So no learner's records and
// no real exercise's model answer appear on this public page. The records use those exercises'
// real requirement names: retake the review list when the contents or their rubrics change, and
// the others when those screens change, or this section describes an app that no longer exists.
const STEPS: Step[] = [
  {
    title: "動画で学ぶ",
    description: "シンラビが解説する動画で、まず全体像をつかみます。",
    src: "/images/login/video.webp",
    alt: "解説動画のサムネイル",
    aspect: "aspect-video",
  },
  {
    title: "解説記事で読む",
    description: "要点とコード例を、自分のペースで読み返せます。",
    src: "/images/login/article.webp",
    alt: "解説記事の画面",
    aspect: "aspect-[1400/613]",
  },
  {
    title: "課題を提出する",
    description: "学んだことを、コードを書いて提出します。迷ったら、シンラビにヒントを聞けます。",
    src: "/images/login/exercise.webp",
    alt: "課題提出の画面",
    aspect: "aspect-[1400/1596]",
  },
  {
    title: "AIがすぐにレビュー",
    description:
      "提出するとすぐに、達成度とコメントが届きます。足りないところは、コードの該当箇所と直し方のヒントも示します。",
    src: "/images/login/ai-review.webp",
    alt: "AIレビュー結果の画面",
    aspect: "aspect-[1400/1072]",
  },
  {
    title: "復習リストで振り返る",
    description:
      "AIレビューで足りなかった点が自動でたまり、自分のメモやシンラビに相談して残した回答と一緒に、コンテンツごとに見直せます。",
    src: "/images/login/review-list.webp",
    alt: "復習リストの画面",
    aspect: "aspect-[1400/805]",
  },
];

const FRAME =
  "relative overflow-hidden rounded-xl border border-border bg-white shadow-[0_8px_24px_-16px_rgba(30,26,56,0.35)]";

export function LearningScreens() {
  return (
    <section aria-labelledby="learning-screens-heading" className="space-y-5 lg:space-y-6">
      <div className="space-y-1 lg:flex lg:items-baseline lg:gap-4 lg:space-y-0">
        <h2
          id="learning-screens-heading"
          className="text-xl font-extrabold lg:shrink-0 lg:text-2xl"
        >
          学習の流れ
        </h2>
        <p className="text-[13px] leading-relaxed text-muted-foreground lg:text-sm">
          動画・解説記事で学び、課題を提出すると、すぐにAIのレビューが届きます。つまずいた点や覚えておきたいことは、復習リストで振り返れます。
        </p>
      </div>
      <ol className="mx-auto max-w-3xl space-y-10 lg:space-y-12">
        {STEPS.map(({ title, description, src, alt, aspect }, index) => (
          <li key={src} className="space-y-3">
            <div className="flex items-start gap-3">
              <span
                className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary text-sm font-bold text-primary-foreground"
                aria-hidden
              >
                {index + 1}
              </span>
              <div>
                <h3 className="text-base font-bold lg:text-lg">{title}</h3>
                <p className="text-[13px] leading-relaxed text-muted-foreground lg:text-sm">
                  {description}
                </p>
              </div>
            </div>
            {index === 0 && LOGIN_CLIP_URL ? (
              <YouTubeEmbed url={LOGIN_CLIP_URL} className="border border-border shadow-md" />
            ) : (
              // aspect is each image's own ratio, so nothing is cut off; the top anchor only matters
              // if a replaced image no longer matches it.
              <div className={`${FRAME} ${aspect}`}>
                <Image
                  src={src}
                  alt={alt}
                  fill
                  className="object-cover object-left-top"
                  sizes="(min-width: 768px) 768px, 100vw"
                />
              </div>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
