import type { ContinueLearningContent } from "@/app/lib/continue-learning";

/**
 * Where a learner who picks a theme in the welcome dialog lands: that theme's first content they
 * may open. Pure, so callers pass contents already limited to what the learner may see (RLS returns
 * only trial-open rows to a trial user) in learning order.
 */
export type ThemeStart = {
  themeId: number;
  themeName: string;
  href: string;
};

/** The first item of each theme, keeping the input order (themes by display order). */
export function firstPerTheme<T extends { themeId: number }>(items: readonly T[]): T[] {
  const seen = new Set<number>();
  const firsts: T[] = [];
  for (const item of items) {
    if (seen.has(item.themeId)) continue;
    seen.add(item.themeId);
    firsts.push(item);
  }
  return firsts;
}

export function buildThemeStarts(
  orderedContents: readonly ContinueLearningContent[]
): ThemeStart[] {
  return firstPerTheme(orderedContents).map((content) => ({
    themeId: content.themeId,
    themeName: content.themeName,
    href: `/learn/${content.themeId}/${content.phaseId}/${content.id}`,
  }));
}
