import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CompleteButton } from "@/app/(authenticated)/learn/[themeId]/[phaseId]/[contentId]/CompleteButton";

const renderButton = (props: { initialCompleted: boolean; canUndo?: boolean }) =>
  renderToStaticMarkup(createElement(CompleteButton, { contentId: 10, ...props }));

describe("CompleteButton", () => {
  it("canUndo=false の完了済みは状態表示だけで、押せるボタンを出さない", () => {
    const html = renderButton({ initialCompleted: true, canUndo: false });

    expect(html).toContain("完了済み");
    expect(html).not.toContain("未完了に戻す");
    expect(html).not.toContain("<button");
  });

  it("canUndo=false でも、未完了なら完了にするボタンを出す", () => {
    const html = renderButton({ initialCompleted: false, canUndo: false });

    expect(html).toContain("<button");
    expect(html).toContain("このコンテンツを完了としてマーク");
  });

  it("既定では、完了済みから未完了に戻せる", () => {
    const html = renderButton({ initialCompleted: true });

    expect(html).toContain("<button");
    expect(html).toContain("完了済み（クリックで未完了に戻す）");
  });
});
