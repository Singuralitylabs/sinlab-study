import type { ContentType } from "@/app/types";

/**
 * Exercises, videos and slides use the extra width on large screens: code, previews and media gain
 * from it. Below ~1200px viewport the sidebar leaves less than max-w-4xl anyway, so they look as
 * before there.
 */
const WIDE_CONTENT_TYPES: ReadonlySet<ContentType> = new Set(["exercise", "video", "slide"]);

/** Max width of the content page; articles and quizzes keep the prose width. */
export function contentPageWidthClass(contentType: ContentType): string {
  return WIDE_CONTENT_TYPES.has(contentType) ? "max-w-7xl" : "max-w-4xl";
}

/**
 * Prose inside a wide page (exercise instructions, hints, slide notes, video/slide descriptions):
 * full-width lines on a 1280px page get too long to read.
 */
export const CONTENT_PROSE_WIDTH_CLASS = "max-w-4xl";

/**
 * 16:9 media on a wide page: on short laptop screens full width would push the player controls
 * below the fold, so the width is capped by the viewport height. The 53rem floor is the width the
 * old max-w-4xl page gave, so a short window never shows media smaller than before. lg+ only: on
 * phones in landscape the cap would shrink the video to a strip.
 */
export const CONTENT_VIDEO_FIT_CLASS =
  "mx-auto w-full lg:max-w-[max(53rem,calc((100dvh-14rem)*16/9))]";

/** Same cap for slides, minus the viewer's toolbar and keyboard hint above and below the page. */
export const CONTENT_SLIDE_FIT_CLASS =
  "mx-auto w-full lg:max-w-[max(53rem,calc((100dvh-19rem)*16/9))]";
