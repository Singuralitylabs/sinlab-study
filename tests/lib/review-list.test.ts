import { describe, expect, it } from "vitest";
import {
  buildReviewNoteStateByKey,
  countToReviewItems,
  countUnovercomeReviewItems,
  countVisibleToReview,
  deriveReviewListItems,
  deriveReviewListWithRequirementNames,
  filterReviewItemsToVisibleContents,
  findOrphanRequirementNotes,
  type ReviewListSourceReview,
  resolveReviewItemState,
  sortReviewItemsByLearningOrder,
} from "@/app/lib/review-list";
import type { ReviewJson } from "@/app/types";

function reviewJson(
  requirements: ReviewJson["requirements"],
  extras: Partial<ReviewJson> = {}
): ReviewJson {
  return {
    requirements,
    code_quality: { level: "fair", comment: "ok" },
    suggestions: [],
    advice: "advice",
    ...extras,
  };
}

function source(
  partial: Omit<ReviewListSourceReview, "reviewedAt" | "reviewJson"> & {
    reviewedAt?: string;
    reviewJson: unknown;
  }
): ReviewListSourceReview {
  return {
    reviewedAt: partial.reviewedAt ?? `2026-01-0${partial.id}T00:00:00.000Z`,
    ...partial,
  };
}

describe("deriveReviewListItems", () => {
  it("partial / unmet のみを復習項目にし、met は項目にしない", () => {
    const items = deriveReviewListItems([
      source({
        id: 1,
        contentId: 10,
        scoreKind: "rubric",
        reviewJson: reviewJson([
          { key: "r1", name: "要件1", status: "met", comment: "ok" },
          { key: "r2", name: "要件2", status: "partial", comment: "ほぼ" },
          { key: "r3", name: "要件3", status: "unmet", comment: "未達" },
        ]),
      }),
    ]);

    expect(items.map((item) => item.requirementKey).sort()).toEqual(["r2", "r3"]);
    expect(items.every((item) => !item.overcome)).toBe(true);
    expect(countUnovercomeReviewItems(items)).toBe(2);
  });

  it("新しいレビューで met になると克服済みになる", () => {
    const items = deriveReviewListItems([
      source({
        id: 1,
        contentId: 10,
        scoreKind: "rubric",
        reviewedAt: "2026-01-01T00:00:00.000Z",
        reviewJson: reviewJson([
          { key: "r1", name: "要件1", status: "unmet", comment: "足りない" },
        ]),
      }),
      source({
        id: 2,
        contentId: 10,
        scoreKind: "rubric",
        reviewedAt: "2026-01-02T00:00:00.000Z",
        reviewJson: reviewJson([{ key: "r1", name: "要件1", status: "met", comment: "達成" }]),
      }),
    ]);

    expect(items).toHaveLength(1);
    expect(items[0].overcome).toBe(true);
    expect(countUnovercomeReviewItems(items)).toBe(0);
  });

  it("rubric_version 変更で消えた key は克服済みになる", () => {
    const items = deriveReviewListItems([
      source({
        id: 1,
        contentId: 10,
        scoreKind: "rubric",
        reviewedAt: "2026-01-01T00:00:00.000Z",
        reviewJson: reviewJson([
          { key: "r1", name: "旧要件", status: "unmet", comment: "旧" },
          { key: "r2", name: "残る", status: "partial", comment: "部分" },
        ]),
      }),
      source({
        id: 2,
        contentId: 10,
        scoreKind: "rubric",
        reviewedAt: "2026-01-02T00:00:00.000Z",
        reviewJson: reviewJson([{ key: "r2", name: "残る", status: "partial", comment: "まだ" }]),
      }),
    ]);

    const byKey = Object.fromEntries(items.map((item) => [item.requirementKey, item]));
    expect(byKey.r1.overcome).toBe(true);
    expect(byKey.r2.overcome).toBe(false);
    expect(byKey.r2.comment).toBe("まだ");
  });

  it("同じコンテンツに rubric があれば estimated 由来は表示しない", () => {
    const items = deriveReviewListItems([
      source({
        id: 1,
        contentId: 10,
        scoreKind: "estimated",
        reviewedAt: "2026-01-01T00:00:00.000Z",
        reviewJson: reviewJson([
          { key: "e1", name: "推測", status: "unmet", comment: "estimated" },
        ]),
      }),
      source({
        id: 2,
        contentId: 10,
        scoreKind: "rubric",
        reviewedAt: "2026-01-02T00:00:00.000Z",
        reviewJson: reviewJson([{ key: "r1", name: "正式", status: "partial", comment: "rubric" }]),
      }),
    ]);

    expect(items).toHaveLength(1);
    expect(items[0].scoreKind).toBe("rubric");
    expect(items[0].requirementKey).toBe("r1");
  });

  it("estimated のみのときは (contentId, key) で項目になる", () => {
    const items = deriveReviewListItems([
      source({
        id: 5,
        contentId: 10,
        scoreKind: "estimated",
        reviewJson: reviewJson([
          { key: "e1", name: "推測1", status: "unmet", comment: "コメント" },
        ]),
      }),
    ]);

    expect(items).toEqual([
      expect.objectContaining({
        contentId: 10,
        requirementKey: "e1",
        reviewId: 5,
        scoreKind: "estimated",
        overcome: false,
      }),
    ]);
  });

  it("estimated は同じ key をレビュー間で共有し、再レビューで unbounded に増えない", () => {
    const items = deriveReviewListItems([
      source({
        id: 1,
        contentId: 10,
        scoreKind: "estimated",
        reviewedAt: "2026-01-01T00:00:00.000Z",
        reviewJson: reviewJson([{ key: "e1", name: "推測", status: "unmet", comment: "旧" }]),
      }),
      source({
        id: 2,
        contentId: 10,
        scoreKind: "estimated",
        reviewedAt: "2026-01-02T00:00:00.000Z",
        reviewJson: reviewJson([{ key: "e1", name: "推測", status: "unmet", comment: "新" }]),
      }),
    ]);

    expect(items).toHaveLength(1);
    expect(items[0]).toEqual(
      expect.objectContaining({
        requirementKey: "e1",
        reviewId: 2,
        comment: "新",
        overcome: false,
      })
    );
  });

  it("estimated で新しいレビューから消えた key は置き換えられ、克服済みにはしない", () => {
    const items = deriveReviewListItems([
      source({
        id: 1,
        contentId: 10,
        scoreKind: "estimated",
        reviewedAt: "2026-01-01T00:00:00.000Z",
        reviewJson: reviewJson([
          { key: "old", name: "旧キー", status: "unmet", comment: "旧" },
          { key: "keep", name: "残る", status: "partial", comment: "部分" },
        ]),
      }),
      source({
        id: 2,
        contentId: 10,
        scoreKind: "estimated",
        reviewedAt: "2026-01-02T00:00:00.000Z",
        reviewJson: reviewJson([
          { key: "keep", name: "残る", status: "partial", comment: "まだ" },
          { key: "new", name: "新キー", status: "unmet", comment: "新規" },
        ]),
      }),
    ]);

    const byKey = Object.fromEntries(items.map((item) => [item.requirementKey, item]));
    expect(byKey.old).toBeUndefined();
    expect(byKey.keep).toEqual(
      expect.objectContaining({ overcome: false, reviewId: 2, comment: "まだ" })
    );
    expect(byKey.new).toEqual(expect.objectContaining({ overcome: false, reviewId: 2 }));
    expect(items).toHaveLength(2);
    expect(items.every((item) => !item.overcome)).toBe(true);
  });

  it("estimated で新しいレビューが met にした key は克服済みになる", () => {
    const items = deriveReviewListItems([
      source({
        id: 1,
        contentId: 10,
        scoreKind: "estimated",
        reviewedAt: "2026-01-01T00:00:00.000Z",
        reviewJson: reviewJson([{ key: "e1", name: "推測", status: "unmet", comment: "未達" }]),
      }),
      source({
        id: 2,
        contentId: 10,
        scoreKind: "estimated",
        reviewedAt: "2026-01-02T00:00:00.000Z",
        reviewJson: reviewJson([{ key: "e1", name: "推測", status: "met", comment: "達成" }]),
      }),
    ]);

    expect(items).toHaveLength(1);
    expect(items[0].overcome).toBe(true);
  });

  it("estimated は最新レビューの unmet/partial だけを open にし、キー改名だけでは克服しない", () => {
    const items = deriveReviewListItems([
      source({
        id: 1,
        contentId: 10,
        scoreKind: "estimated",
        reviewedAt: "2026-01-01T00:00:00.000Z",
        reviewJson: reviewJson([
          { key: "error_handling", name: "エラー処理", status: "unmet", comment: "旧" },
        ]),
      }),
      source({
        id: 2,
        contentId: 10,
        scoreKind: "estimated",
        reviewedAt: "2026-01-02T00:00:00.000Z",
        reviewJson: reviewJson([
          { key: "input_validation", name: "入力検証", status: "partial", comment: "新" },
        ]),
      }),
    ]);

    expect(items).toEqual([
      expect.objectContaining({
        requirementKey: "input_validation",
        reviewId: 2,
        overcome: false,
      }),
    ]);
  });

  it("legacy / none / incomplete は対象外", () => {
    const items = deriveReviewListItems([
      source({
        id: 1,
        contentId: 10,
        scoreKind: "legacy",
        reviewJson: reviewJson([{ key: "r1", name: "旧", status: "unmet", comment: "x" }]),
      }),
      source({
        id: 2,
        contentId: 10,
        scoreKind: "none",
        reviewJson: reviewJson([]),
      }),
      source({
        id: 3,
        contentId: 10,
        scoreKind: "incomplete",
        reviewJson: reviewJson([{ key: "r1", name: "途中", status: "unmet", comment: "x" }]),
      }),
    ]);

    expect(items).toEqual([]);
  });

  it("不正な review_json は無視する", () => {
    const items = deriveReviewListItems([
      source({
        id: 1,
        contentId: 10,
        scoreKind: "rubric",
        reviewJson: { broken: true },
      }),
    ]);
    expect(items).toEqual([]);
  });
});

describe("sortReviewItemsByLearningOrder", () => {
  it("テーマ→コンテンツの学習順で並べ、同一コンテンツ内は key 順", () => {
    const order = new Map([
      [20, 0],
      [10, 1],
    ]);
    const sorted = sortReviewItemsByLearningOrder(
      [
        { contentId: 10, requirementKey: "r2" },
        { contentId: 20, requirementKey: "r9" },
        { contentId: 10, requirementKey: "r1" },
      ],
      order
    );
    expect(sorted.map((item) => `${item.contentId}:${item.requirementKey}`)).toEqual([
      "20:r9",
      "10:r1",
      "10:r2",
    ]);
  });
});

describe("filterReviewItemsToVisibleContents", () => {
  it("公開中コンテンツに無い項目を落とす（件数と一覧の分母を揃える）", () => {
    const items = [
      { contentId: 1, requirementKey: "a" },
      { contentId: 2, requirementKey: "b" },
      { contentId: 3, requirementKey: "c" },
    ];
    expect(
      filterReviewItemsToVisibleContents(items, new Set([1, 3])).map((i) => i.contentId)
    ).toEqual([1, 3]);
  });
});

describe("findOrphanRequirementNotes", () => {
  it("現在の項目に無い requirement_key のメモだけ残し、理解しただけ・空・自由メモは除外する", () => {
    const orphans = findOrphanRequirementNotes(
      [
        {
          content_id: 10,
          requirement_key: "old",
          memo: "昔のメモ",
          understood_at: null,
        },
        {
          content_id: 10,
          requirement_key: "spaced",
          memo: "  indented\n",
          understood_at: null,
        },
        {
          content_id: 10,
          requirement_key: "keep",
          memo: "現役",
          understood_at: null,
        },
        {
          content_id: 10,
          requirement_key: "understood_only",
          memo: null,
          understood_at: "2026-01-01T00:00:00.000Z",
        },
        {
          content_id: 10,
          requirement_key: "empty",
          memo: "  ",
          understood_at: "2026-01-01T00:00:00.000Z",
        },
        {
          content_id: 10,
          requirement_key: null,
          memo: "自由メモ",
          understood_at: null,
        },
      ],
      [{ contentId: 10, requirementKey: "keep" }]
    );

    expect(orphans.map((note) => note.requirement_key)).toEqual(["old", "spaced"]);
    // trim only for empty check — display/edit keeps leading/trailing whitespace
    expect(orphans[1]?.memo).toBe("  indented\n");
  });
});

describe("deriveReviewListWithRequirementNames", () => {
  it("置き換え前の estimated 要件名を残し、新しいレビューの名前で上書きする", () => {
    const { requirementNames: names } = deriveReviewListWithRequirementNames([
      source({
        id: 1,
        contentId: 10,
        scoreKind: "estimated",
        reviewJson: reviewJson([
          { key: "old_key", name: "エラー処理", status: "unmet", comment: "不足" },
        ]),
      }),
      source({
        id: 2,
        contentId: 10,
        scoreKind: "estimated",
        reviewedAt: "2026-01-02T00:00:00.000Z",
        reviewJson: reviewJson([
          { key: "new_key", name: "入力検証", status: "partial", comment: "ほぼ" },
          { key: "old_key", name: "エラー処理（改）", status: "met", comment: "ok" },
        ]),
      }),
    ]);

    expect(names.get("10:old_key")).toBe("エラー処理（改）");
    expect(names.get("10:new_key")).toBe("入力検証");
  });
});

const SINCE = "2026-06-01T00:00:00.000Z";

describe("countVisibleToReview", () => {
  const reviews = [
    source({
      id: 1,
      contentId: 10,
      scoreKind: "rubric",
      reviewJson: reviewJson([{ key: "r1", name: "要件1", status: "unmet", comment: "未達" }]),
    }),
    source({
      id: 2,
      contentId: 20,
      scoreKind: "rubric",
      reviewJson: reviewJson([{ key: "r2", name: "要件2", status: "partial", comment: "ほぼ" }]),
    }),
  ];

  it("可視コンテンツ上の要復習だけを数える", () => {
    expect(countVisibleToReview(reviews, new Set([10]), new Map(), SINCE)).toBe(1);
    expect(countVisibleToReview(reviews, new Set([10, 20]), new Map(), SINCE)).toBe(2);
    expect(countVisibleToReview(reviews, new Set([99]), new Map(), SINCE)).toBe(0);
  });

  it("「理解した」を付けた項目は数えない", () => {
    const states = buildReviewNoteStateByKey([
      { content_id: 10, requirement_key: "r1", understood_at: "2026-02-01T00:00:00+00:00" },
    ]);
    expect(countVisibleToReview(reviews, new Set([10, 20]), states, SINCE)).toBe(1);
  });
});

describe("分類はユーザーの操作だけで動く (#623)", () => {
  const flagged = (reviewedAt: string, id = 1) =>
    source({
      id,
      contentId: 10,
      scoreKind: "rubric",
      reviewedAt,
      reviewJson: reviewJson([{ key: "r1", name: "要件1", status: "unmet", comment: "未達" }]),
    });
  const met = (reviewedAt: string, id = 2) =>
    source({
      id,
      contentId: 10,
      scoreKind: "rubric",
      reviewedAt,
      reviewJson: reviewJson([{ key: "r1", name: "要件1", status: "met", comment: "達成" }]),
    });
  const stateOf = (
    reviews: ReviewListSourceReview[],
    note?: { understoodAt: string | null; reopenedAt: string | null }
  ) => resolveReviewItemState(deriveReviewListItems(reviews)[0], note, SINCE);

  it("基準時刻のあとに再提出で達成しても、要復習のまま「再提出で達成済み」の印だけ付く", () => {
    const state = stateOf([flagged("2026-07-01T00:00:00Z"), met("2026-07-02T00:00:00Z")]);
    expect(state).toMatchObject({ reviewed: false, achieved: true, flaggedAgain: false });
    const items = deriveReviewListItems([
      flagged("2026-07-01T00:00:00Z"),
      met("2026-07-02T00:00:00Z"),
    ]);
    expect(countToReviewItems(items, new Map(), SINCE)).toBe(1);
  });

  it("基準時刻より前に達成した項目（以前の克服済み）は、操作が無ければ復習済み", () => {
    const state = stateOf([flagged("2026-01-01T00:00:00Z"), met("2026-01-02T00:00:00Z")]);
    expect(state).toMatchObject({ reviewed: true, achieved: true });
  });

  it("以前の克服済みでも「要復習に戻す」を押していれば要復習のまま", () => {
    const state = stateOf([flagged("2026-01-01T00:00:00Z"), met("2026-01-02T00:00:00Z")], {
      understoodAt: null,
      reopenedAt: "2026-07-01T00:00:00Z",
    });
    expect(state.reviewed).toBe(false);
  });

  it("以前の克服済みがあとでまた指摘されても、復習済みのまま「また指摘されました」が付く", () => {
    const state = stateOf([
      flagged("2026-01-01T00:00:00Z", 1),
      met("2026-01-02T00:00:00Z", 2),
      flagged("2026-07-01T00:00:00Z", 3),
    ]);
    expect(state).toMatchObject({ reviewed: true, achieved: false, flaggedAgain: true });
  });

  it("基準時刻より前に達成し、基準時刻より前にまた指摘された項目は要復習のまま", () => {
    const reviews = [
      flagged("2026-01-01T00:00:00Z", 1),
      met("2026-01-02T00:00:00Z", 2),
      flagged("2026-01-03T00:00:00Z", 3),
    ];
    expect(stateOf(reviews)).toMatchObject({ reviewed: false, achieved: false });
    expect(countToReviewItems(deriveReviewListItems(reviews), new Map(), SINCE)).toBe(1);
  });

  it("基準時刻より前にまた指摘されたあと、基準時刻より前にもう一度達成した項目は復習済み", () => {
    const state = stateOf([
      flagged("2026-01-01T00:00:00Z", 1),
      met("2026-01-02T00:00:00Z", 2),
      flagged("2026-01-03T00:00:00Z", 3),
      met("2026-01-04T00:00:00Z", 4),
    ]);
    expect(state).toMatchObject({
      reviewed: true,
      achieved: true,
      reviewedAt: "2026-01-04T00:00:00Z",
    });
  });

  it("基準時刻より前に「理解した」を押し、基準時刻より前にまた指摘された項目は要復習", () => {
    const reviews = [flagged("2026-01-01T00:00:00Z"), flagged("2026-01-03T00:00:00Z", 3)];
    const state = stateOf(reviews, { understoodAt: "2026-01-02T00:00:00Z", reopenedAt: null });
    expect(state).toMatchObject({ reviewed: false, flaggedAgain: false });
  });

  it("基準時刻の時点で要復習だった項目は、基準時刻のあとにまた指摘されても要復習のまま", () => {
    const reviews = [
      flagged("2026-01-01T00:00:00Z", 1),
      met("2026-01-02T00:00:00Z", 2),
      flagged("2026-01-03T00:00:00Z", 3),
      flagged("2026-07-01T00:00:00Z", 4),
    ];
    expect(stateOf(reviews)).toMatchObject({ reviewed: false, flaggedAgain: false });
    const stale = stateOf(
      [
        flagged("2026-01-01T00:00:00Z", 1),
        flagged("2026-01-03T00:00:00Z", 3),
        flagged("2026-07-01T00:00:00Z", 4),
      ],
      {
        understoodAt: "2026-01-02T00:00:00Z",
        reopenedAt: null,
      }
    );
    expect(stale).toMatchObject({ reviewed: false, flaggedAgain: false });
  });

  it("「理解した」のあとにまた指摘されても復習済みのまま。印だけ付く（形式の違う時刻も比べる）", () => {
    const reviews = [flagged("2026-07-01T00:00:00.000Z"), flagged("2026-07-03T00:00:00.000Z", 3)];
    const between = stateOf(reviews, {
      understoodAt: "2026-07-02T09:00:00+09:00",
      reopenedAt: null,
    });
    expect(between).toMatchObject({ reviewed: true, flaggedAgain: true });
    const after = stateOf(reviews, { understoodAt: "2026-07-03T09:00:01+09:00", reopenedAt: null });
    expect(after).toMatchObject({ reviewed: true, flaggedAgain: false });
  });

  it("キーなしの行と、どちらも押していない行は状態に入れない", () => {
    const map = buildReviewNoteStateByKey([
      { content_id: 10, requirement_key: null, understood_at: "2026-01-04T00:00:00.000Z" },
      { content_id: 10, requirement_key: "r1", understood_at: null, reopened_at: null },
    ]);
    expect(map.size).toBe(0);
  });
});
