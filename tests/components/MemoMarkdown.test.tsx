/**
 * @vitest-environment happy-dom
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MarkdownMemoInput, MemoMarkdown } from "@/app/components/learner-notes/MarkdownMemoInput";

describe("メモの Markdown 表示 (#634)", () => {
  it("Markdown として出し、1回の改行もそのまま改行にする。コードの中の改行は変えない", () => {
    const html = renderToStaticMarkup(
      <MemoMarkdown content={"## 見出し\n1行目\n2行目\n\n- 箇条書き\n\n```js\na\nb\n```"} />
    );
    expect(html).toContain("<h2");
    expect(html).toMatch(/1行目<br\/>\s*2行目/);
    expect(html).toContain("<li>箇条書き</li>");
    expect(html).not.toMatch(/a<br\/>/);
  });

  it("生の HTML は描画せず、文字のまま出す", () => {
    const html = renderToStaticMarkup(<MemoMarkdown content={'<script>alert("x")</script>'} />);
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
  });
});

describe("Markdown が使えるメモ欄 (#634)", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  it("「プレビュー」で書いた内容を Markdown で見られ、「書く」で入力欄に戻る", async () => {
    await act(async () => {
      root.render(<MarkdownMemoInput value={"**太字**"} onChange={() => {}} maxLength={100} />);
    });
    expect(container.textContent).toContain("Markdown が使えます");
    const button = (text: string) =>
      [...container.querySelectorAll("button")].find((b) => b.textContent === text);
    await act(async () => button("プレビュー")?.click());
    expect(container.querySelector("textarea")).toBeNull();
    expect(container.querySelector("strong")?.textContent).toBe("太字");
    await act(async () => button("書く")?.click());
    expect(container.querySelector("textarea")?.value).toBe("**太字**");
  });
});
