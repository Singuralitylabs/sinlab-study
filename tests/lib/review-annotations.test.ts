import { describe, expect, it } from "vitest";
import { REVIEW_HINT_MAX_LENGTH, REVIEW_MAX_ANNOTATIONS } from "@/app/constants/grading";
import {
  asReviewAnnotations,
  buildAnnotationExcerpt,
  formatAnnotationRange,
  normalizeAnnotations,
  normalizeHint,
  reviewFileLabel,
} from "@/app/lib/review-annotations";

const files = [
  { filename: "index.html", language: "html", content: "<p>\n  hi\n</p>" },
  { filename: "", language: "javascript", content: "a\nb\nc\nd\ne\nf\ng" },
];

describe("reviewFileLabel", () => {
  it("ファイル名があればそれ、なければ「ファイルN」", () => {
    expect(reviewFileLabel(files[0], 0)).toBe("index.html");
    expect(reviewFileLabel(files[1], 1)).toBe("ファイル2");
  });
});

describe("normalizeAnnotations", () => {
  it("正しい指摘はそのまま残し、コメントを trim する", () => {
    expect(
      normalizeAnnotations(
        [
          {
            file: "index.html",
            start_line: 2,
            end_line: 2,
            comment: " 直す ",
            requirement_key: "r1",
          },
        ],
        files,
        ["r1"]
      )
    ).toEqual([
      { file: "index.html", start_line: 2, end_line: 2, comment: "直す", requirement_key: "r1" },
    ]);
  });

  it("存在しないファイル・範囲外の開始行・空のコメント・不正な形は、その1件だけ捨てる", () => {
    const result = normalizeAnnotations(
      [
        { file: "missing.js", start_line: 1, end_line: 1, comment: "x" },
        { file: "index.html", start_line: 4, end_line: 4, comment: "x" },
        { file: "index.html", start_line: 0, end_line: 1, comment: "x" },
        { file: "index.html", start_line: 1, end_line: 1, comment: "  " },
        { file: "index.html", start_line: 1.5, end_line: 2, comment: "x" },
        "broken",
        { file: "ファイル2", start_line: 3, end_line: 3, comment: "残る" },
      ],
      files,
      []
    );
    expect(result).toEqual([{ file: "ファイル2", start_line: 3, end_line: 3, comment: "残る" }]);
  });

  it("終了行は末尾で切り詰め、開始行より前や欠落なら開始行にそろえる", () => {
    const result = normalizeAnnotations(
      [
        { file: "index.html", start_line: 2, end_line: 99, comment: "a" },
        { file: "index.html", start_line: 2, end_line: 1, comment: "b" },
        { file: "index.html", start_line: 3, comment: "c" },
      ],
      files,
      []
    );
    expect(result.map((item) => [item.start_line, item.end_line])).toEqual([
      [2, 3],
      [2, 2],
      [3, 3],
    ]);
  });

  it("知らない要件の key は外し、件数は上限で打ち切る", () => {
    const many = Array.from({ length: REVIEW_MAX_ANNOTATIONS + 2 }, () => ({
      file: "ファイル2",
      start_line: 1,
      end_line: 1,
      comment: "x",
      requirement_key: "r9",
    }));
    const result = normalizeAnnotations(many, files, ["r1"]);
    expect(result).toHaveLength(REVIEW_MAX_ANNOTATIONS);
    expect(result.every((item) => item.requirement_key === undefined)).toBe(true);
  });

  it("配列でなければ空", () => {
    expect(normalizeAnnotations(undefined, files, [])).toEqual([]);
    expect(normalizeAnnotations({}, files, [])).toEqual([]);
  });
});

describe("normalizeHint", () => {
  it("met のヒント・空・上限超えは捨てる", () => {
    expect(normalizeHint("met", "x")).toBeUndefined();
    expect(normalizeHint("unmet", "  ")).toBeUndefined();
    expect(normalizeHint("unmet", "a".repeat(REVIEW_HINT_MAX_LENGTH + 1))).toBeUndefined();
    expect(normalizeHint("partial", 1)).toBeUndefined();
    expect(normalizeHint("partial", " 直し方 ")).toBe("直し方");
  });
});

describe("buildAnnotationExcerpt", () => {
  it("前後2行を付けて切り出し、指摘の行に印を付ける", () => {
    const excerpt = buildAnnotationExcerpt(
      { file: "ファイル2", start_line: 4, end_line: 4 },
      files
    );
    expect(excerpt).toEqual([
      { number: 2, text: "b", marked: false },
      { number: 3, text: "c", marked: false },
      { number: 4, text: "d", marked: true },
      { number: 5, text: "e", marked: false },
      { number: 6, text: "f", marked: false },
    ]);
  });

  it("ファイルの端では範囲内だけを出す", () => {
    const excerpt = buildAnnotationExcerpt(
      { file: "index.html", start_line: 1, end_line: 2 },
      files
    );
    expect(excerpt?.map((line) => [line.number, line.marked])).toEqual([
      [1, true],
      [2, true],
      [3, false],
    ]);
  });

  it("ファイルが無い・行が合わないときは null（文字だけで出す）", () => {
    expect(buildAnnotationExcerpt({ file: "x.js", start_line: 1, end_line: 1 }, files)).toBeNull();
    expect(
      buildAnnotationExcerpt({ file: "index.html", start_line: 2, end_line: 9 }, files)
    ).toBeNull();
  });
});

describe("asReviewAnnotations / formatAnnotationRange", () => {
  it("保存済みの不正な要素は飛ばす", () => {
    const valid = { file: "a.js", start_line: 1, end_line: 2, comment: "x" };
    expect(asReviewAnnotations([valid, { file: "a.js" }, null])).toEqual([valid]);
    expect(asReviewAnnotations("x")).toEqual([]);
  });

  it("1行なら「N行目」、複数行なら「N〜M行目」", () => {
    expect(formatAnnotationRange({ file: "a", start_line: 3, end_line: 3, comment: "" })).toBe(
      "3行目"
    );
    expect(formatAnnotationRange({ file: "a", start_line: 3, end_line: 5, comment: "" })).toBe(
      "3〜5行目"
    );
  });
});
