import { describe, expect, it } from "vitest";
import {
  pairSubmissionWithReference,
  splitReferenceAnswerByFile,
} from "@/app/lib/reference-answer-comparison";

const file = (filename: string, content = "x") => ({ filename, language: "html", content });

describe("splitReferenceAnswerByFile", () => {
  it("【ファイル名】の見出しがなければ null", () => {
    expect(splitReferenceAnswerByFile("const a = 1;\n\n別解: なし")).toBeNull();
  });

  it("見出しごとに分け、前後の空行を落とす", () => {
    const text = "【index.html】\n<p>hi</p>\n\n【style.css】\r\np { color: red; }\n\n別解: なし\n";
    expect(splitReferenceAnswerByFile(text)).toEqual([
      { filename: "index.html", content: "<p>hi</p>" },
      { filename: "style.css", content: "p { color: red; }\n\n別解: なし" },
    ]);
  });

  it("最初の見出しより前の文も残す", () => {
    expect(splitReferenceAnswerByFile("説明\n【a.js】\n1")).toEqual([
      { filename: null, content: "説明" },
      { filename: "a.js", content: "1" },
    ]);
  });

  it("行の途中の【】は見出しにしない", () => {
    expect(splitReferenceAnswerByFile("// 【a.js】 を直す\nconst a = 1;")).toBeNull();
  });
});

describe("pairSubmissionWithReference", () => {
  it("提出ファイルの順に、同じ名前の部分を横に並べる", () => {
    const rows = pairSubmissionWithReference(
      [file("index.html", "A"), file("style.css", "B")],
      "【style.css】\nb\n【index.html】\na"
    );
    expect(rows?.map((row) => [row.submission?.content, row.reference?.content])).toEqual([
      ["A", "a"],
      ["B", "b"],
    ]);
  });

  it("提出にない部分は省かず、前の文は先頭、残りは末尾に出す", () => {
    const rows = pairSubmissionWithReference(
      [file("index.html", "A")],
      "前置き\n【index.html】\na\n【extra.js】\ne"
    );
    expect(
      rows?.map((row) => [row.submission?.content ?? null, row.reference?.content ?? null])
    ).toEqual([
      [null, "前置き"],
      ["A", "a"],
      [null, "e"],
    ]);
  });

  it("模範回答にないファイルは右を空けて並べる", () => {
    const rows = pairSubmissionWithReference(
      [file("index.html", "A"), file("memo.md", "M")],
      "【index.html】\na"
    );
    expect(rows?.map((row) => [row.submission?.content, row.reference?.content ?? null])).toEqual([
      ["A", "a"],
      ["M", null],
    ]);
  });

  it("名前が一つも合わなければ null（全体を右に出す）", () => {
    expect(pairSubmissionWithReference([file("main.js")], "【index.html】\na")).toBeNull();
    expect(pairSubmissionWithReference([file("")], "【index.html】\na")).toBeNull();
  });

  it("見出しのない模範回答は null", () => {
    expect(pairSubmissionWithReference([file("main.js")], "const a = 1;")).toBeNull();
  });
});
