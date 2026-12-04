import { describe, expect, it } from "vitest";
import {
  buildLearnerNoteTargets,
  buildLearnerNoteViews,
  type LearnerNoteRow,
  learnerNoteViewFromRow,
  sortLearnerNoteViews,
} from "@/app/lib/learner-notes";

const meta = (contentId: number, themeId: number) => ({
  contentId,
  title: `コンテンツ${contentId}`,
  themeId,
  themeName: `テーマ${themeId}`,
  phaseId: 1,
  phaseName: "フェーズ1",
  href: `/learn/${themeId}/1/${contentId}`,
});

// Learning order: theme 2 comes before theme 1.
const metas = new Map([
  [20, meta(20, 2)],
  [10, meta(10, 1)],
  [11, meta(11, 1)],
]);
const order = new Map([
  [20, 0],
  [10, 1],
  [11, 2],
]);
const themes = [
  { themeId: 2, themeName: "テーマ2" },
  { themeId: 1, themeName: "テーマ1" },
];

const row = (partial: Partial<LearnerNoteRow> & { id: number }): LearnerNoteRow => ({
  theme_id: null,
  content_id: null,
  title: `メモ${partial.id}`,
  body: "",
  created_at: `2026-11-0${partial.id % 10}T00:00:00+00:00`,
  updated_at: "2026-11-01T00:00:00+00:00",
  ...partial,
});

describe("buildLearnerNoteViews", () => {
  it("テーマは学習順、テーマ全体のメモはそのテーマの先頭、その他は最後", () => {
    const views = buildLearnerNoteViews(
      [
        row({ id: 1 }),
        row({ id: 2, theme_id: 1, content_id: 11 }),
        row({ id: 3, theme_id: 1, content_id: 10 }),
        row({ id: 4, theme_id: 1 }),
        row({ id: 5, theme_id: 2, content_id: 20 }),
      ],
      metas,
      order,
      themes
    );
    expect(views.map((view) => view.id)).toEqual([5, 4, 3, 2, 1]);
    expect(views[1]).toMatchObject({ themeName: "テーマ1", contentId: null, href: "/learn/1" });
    expect(views[4]).toMatchObject({ themeId: null, themeName: "その他", href: null });
  });

  it("見られなくなったテーマ・コンテンツと、テーマが食い違うメモは出さない", () => {
    const views = buildLearnerNoteViews(
      [
        row({ id: 1, theme_id: 9 }),
        row({ id: 2, theme_id: 1, content_id: 99 }),
        row({ id: 3, theme_id: 2, content_id: 10 }),
      ],
      metas,
      order,
      themes
    );
    expect(views).toEqual([]);
  });
});

describe("ブラウザで追加したメモの並び", () => {
  const targets = buildLearnerNoteTargets(metas);

  it("テーマごとにコンテンツを学習順でまとめる", () => {
    expect(targets.map((target) => target.themeId)).toEqual([2, 1]);
    expect(targets[1].contents.map((content) => content.contentId)).toEqual([10, 11]);
  });

  it("サーバーと同じ形・同じ位置になる", () => {
    const existing = buildLearnerNoteViews(
      [row({ id: 1 }), row({ id: 2, theme_id: 1, content_id: 11 })],
      metas,
      order,
      themes
    );
    const added = learnerNoteViewFromRow(row({ id: 3, theme_id: 2, content_id: 20 }), targets);
    expect(added).toMatchObject({ contentTitle: "コンテンツ20", href: "/learn/2/1/20" });
    if (!added) throw new Error("added note should be visible");
    const sorted = sortLearnerNoteViews([...existing, added], targets);
    expect(sorted.map((view) => view.id)).toEqual([3, 2, 1]);
    expect(learnerNoteViewFromRow(row({ id: 4, theme_id: 7 }), targets)).toBeNull();
  });
});
