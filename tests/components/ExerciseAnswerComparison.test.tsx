import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/app/components/HtmlPreviewNoSSR", () => ({
  HtmlPreviewNoSSR: () => createElement("div", null, "preview-host"),
}));

import { ExerciseAnswerComparison } from "@/app/components/ExerciseAnswerComparison";

const previewSource = {
  submissionFileSlots: null,
  starterFiles: null,
  codeLanguage: "javascript",
  showPreview: false,
  showConsole: false,
};

const render = (props: Partial<Parameters<typeof ExerciseAnswerComparison>[0]>) =>
  renderToStaticMarkup(
    createElement(ExerciseAnswerComparison, {
      files: [{ filename: "main.js", language: "javascript", content: "console.log(1)" }],
      url: null,
      previewSource,
      referenceAnswer: "【main.js】\nconsole.log(2)",
      ...props,
    })
  );

describe("ExerciseAnswerComparison の初期表示", () => {
  it("提出内容と、閉じた模範回答を上下に出す（サーバー描画は上下表示）", () => {
    const html = render({});
    expect(html).toContain("提出内容");
    expect(html).toContain("console.log(1)");
    expect(html).toContain("模範回答を見る");
    expect(html).toContain("<details");
    expect(html).not.toContain(" open=");
    expect(html).not.toContain("提出内容と模範回答の比較");
  });

  it("模範回答がないときは折りたたみを出さない", () => {
    const html = render({ referenceAnswer: null });
    expect(html).toContain("console.log(1)");
    expect(html).not.toContain("模範回答を見る");
  });

  it("URL の提出は URL を出す", () => {
    const html = render({ files: [], url: "https://example.com/app" });
    expect(html).toContain("https://example.com/app");
  });

  it("上下表示でも【ファイル名】ごとにブロックを分け、見出しはファイル名のラベルにする", () => {
    const html = render({
      files: [
        { filename: "page.js", language: "javascript", content: "p" },
        { filename: "loading.js", language: "javascript", content: "l" },
      ],
      referenceAnswer: "【page.js】\nconst a = 1;\n\n【loading.js】\nconst b = 2;\n\n別解: なし",
    });
    expect(html).not.toContain("【page.js】");
    expect(html.match(/<pre/g)?.length).toBe(4);
    expect(html).toContain("const b = 2;\n\n別解: なし</pre>");
  });

  it("見出しのない模範回答は 1 ブロックのまま", () => {
    const html = render({ referenceAnswer: "const a = 1;\n\n別解: なし" });
    expect(html.match(/<pre/g)?.length).toBe(2);
  });

  it("見出しが提出ファイル名と合わないときは分けず、【】の文字も残す", () => {
    const html = render({ referenceAnswer: "【メモ】\nconst a = 1;\n【ここまで】" });
    expect(html.match(/<pre/g)?.length).toBe(2);
    expect(html).toContain("【メモ】");
    expect(html).toContain("【ここまで】");
  });
});
