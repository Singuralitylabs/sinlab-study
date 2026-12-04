import { describe, expect, it } from "vitest";
import {
  diffChangedLines,
  findAlternativesNoteStart,
  isLineDiffTarget,
  LINE_DIFF_MAX_LINES,
} from "@/app/lib/line-diff";

const marked = (flags: boolean[]) => flags.flatMap((flag, index) => (flag ? [index] : []));

describe("diffChangedLines", () => {
  it("同じ行には印を付けず、違う行だけに付ける", () => {
    const result = diffChangedLines("a\nb\nc", "a\nB\nc");
    expect(marked(result?.submission ?? [])).toEqual([1]);
    expect(marked(result?.reference ?? [])).toEqual([1]);
  });

  it("足りない行・余分な行は、ある側だけに印を付ける", () => {
    const result = diffChangedLines("a\nc", "a\nb\nc");
    expect(marked(result?.submission ?? [])).toEqual([]);
    expect(marked(result?.reference ?? [])).toEqual([1]);
  });

  it("空白の違いと空行は無視する", () => {
    const result = diffChangedLines("if (a) {\n    x =  1;\n}", "if (a) {\n\n  x = 1;   \n}\n");
    expect(marked(result?.submission ?? [])).toEqual([]);
    expect(marked(result?.reference ?? [])).toEqual([]);
  });

  it("「別解として認める〜」以降の行は比べない", () => {
    const result = diffChangedLines("a", "a\n\n別解として認める書き方: b\nc");
    expect(marked(result?.reference ?? [])).toEqual([]);
  });

  it("行が多すぎるときは null", () => {
    const long = Array.from({ length: LINE_DIFF_MAX_LINES + 1 }, (_, i) => `l${i}`).join("\n");
    expect(diffChangedLines(long, "a")).toBeNull();
  });
});

describe("findAlternativesNoteStart", () => {
  it("注記がなければ行数を返す", () => {
    expect(findAlternativesNoteStart(["a", "b"])).toBe(2);
    expect(findAlternativesNoteStart(["a", "別解として認める答え: x"])).toBe(1);
  });
});

describe("isLineDiffTarget", () => {
  it("Markdown と文章のファイルは比べない", () => {
    expect(isLineDiffTarget({ filename: "a.js", language: "javascript", content: "" })).toBe(true);
    expect(isLineDiffTarget({ filename: "answer.md", language: "markdown", content: "" })).toBe(
      false
    );
    expect(isLineDiffTarget({ filename: "memo.txt", language: "javascript", content: "" })).toBe(
      false
    );
  });
});
