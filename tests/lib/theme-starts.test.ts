import { describe, expect, it } from "vitest";
import type { ContinueLearningContent } from "@/app/lib/continue-learning";
import { buildThemeStarts, firstPerTheme } from "@/app/lib/theme-starts";

const content = (
  id: number,
  themeId: number,
  phaseId: number,
  contentType: ContinueLearningContent["contentType"] = "video"
): ContinueLearningContent => ({
  id,
  title: `C${id}`,
  contentType,
  themeId,
  themeName: `テーマ${themeId}`,
  phaseId,
});

describe("firstPerTheme", () => {
  it("テーマごとに最初の1件だけを、入力の順のまま返す", () => {
    const items = [content(1, 2, 20), content(2, 2, 20), content(3, 1, 10), content(4, 1, 11)];
    expect(firstPerTheme(items).map((c) => c.id)).toEqual([1, 3]);
  });

  it("空なら空を返す", () => {
    expect(firstPerTheme([])).toEqual([]);
  });
});

describe("buildThemeStarts", () => {
  it("テーマの最初のコンテンツの画面へのパスを作る", () => {
    expect(buildThemeStarts([content(5, 1, 10), content(6, 1, 10), content(9, 3, 30)])).toEqual([
      { themeId: 1, themeName: "テーマ1", href: "/learn/1/10/5" },
      { themeId: 3, themeName: "テーマ3", href: "/learn/3/30/9" },
    ]);
  });
});
