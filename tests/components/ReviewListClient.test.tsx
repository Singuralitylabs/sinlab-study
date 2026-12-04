/**
 * @vitest-environment happy-dom
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

import { ReviewListClient } from "@/app/(authenticated)/review-list/ReviewListClient";
import type { ReviewListItemView } from "@/app/services/api/review-list-server";

const item = (
  contentId: number,
  themeId: number,
  overrides: Partial<ReviewListItemView> = {}
): ReviewListItemView => ({
  contentId,
  requirementKey: `r${contentId}`,
  reviewId: null,
  requirementName: `要件${contentId}`,
  comment: `コメント${contentId}`,
  status: "unmet",
  overcome: false,
  scoreKind: "rubric",
  flaggedAt: "2026-01-01T00:00:00Z",
  overcomeStartedAt: null,
  contentTitle: `演習${contentId}`,
  themeId,
  themeName: `テーマ${themeId}`,
  href: `/learn/${themeId}/1/${contentId}`,
  memo: null,
  reviewed: false,
  achieved: false,
  flaggedAgain: false,
  ...overrides,
});

describe("復習リストの画面", () => {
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
    vi.unstubAllGlobals();
  });

  const buttonByText = (text: string) =>
    [...container.querySelectorAll("button")].find((b) => b.textContent?.includes(text));

  const render = async (props: Partial<Parameters<typeof ReviewListClient>[0]> = {}) => {
    await act(async () => {
      root.render(
        <ReviewListClient
          items={[
            item(1, 1),
            item(2, 2, { reviewed: true, flaggedAgain: true }),
            item(3, 1, { overcome: true, achieved: true }),
          ]}
          orphanMemos={[]}
          learnerNotes={{
            notes: [
              {
                id: 40,
                themeId: 1,
                themeName: "テーマ1",
                contentId: 4,
                contentTitle: "記事4",
                href: "/learn/1/1/4",
                title: "自分で書いたメモ",
                body: "本文",
                createdAt: "2026-11-01T00:00:00Z",
                updatedAt: "2026-11-01T00:00:00Z",
              },
              {
                id: 41,
                themeId: null,
                themeName: "その他",
                contentId: null,
                contentTitle: null,
                href: null,
                title: "勉強の進め方",
                body: "",
                createdAt: "2026-11-02T00:00:00Z",
                updatedAt: "2026-11-02T00:00:00Z",
              },
            ],
            targets: [
              {
                themeId: 1,
                themeName: "テーマ1",
                contents: [{ contentId: 4, title: "記事4", href: "/learn/1/1/4" }],
              },
            ],
            loadFailed: false,
          }}
          savedChatNotes={null}
          themes={[
            { themeId: 1, themeName: "テーマ1" },
            { themeId: 2, themeName: "テーマ2" },
            { themeId: 9, themeName: "記録のないテーマ" },
          ]}
          {...props}
        />
      );
    });
  };

  it("要復習・復習済みの2つを切り替え、件数は要復習だけを数える。達成済みも要復習に残り印が付く", async () => {
    await render();
    expect(buttonByText("克服済み")).toBeUndefined();
    expect(container.textContent).toContain("AIレビューの指摘（2）");
    expect(container.textContent).toContain("要件1");
    expect(container.textContent).toContain("要件3");
    expect(container.textContent).toContain("再提出で達成済み");
    expect(container.textContent).not.toContain("要件2");

    await act(async () => buttonByText("復習済み")?.click());
    expect(container.textContent).toContain("要件2");
    expect(container.textContent).toContain("また指摘されました");
    expect(container.textContent).toContain("要復習に戻す");
  });

  it("「要復習に戻す」で要復習に移り、「また指摘されました」の印は消える", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 200 }))
    );
    await render();
    await act(async () => buttonByText("復習済み")?.click());
    await act(async () => buttonByText("要復習に戻す")?.click());
    expect(container.textContent).toContain("AIレビューの指摘（3）");
    await act(async () => buttonByText("要復習（")?.click());
    expect(container.textContent).toContain("要件2");
    expect(container.textContent).not.toContain("また指摘されました");
  });

  it("「理解した」で復習済みに移り、件数が減る", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 200 }))
    );
    await render();
    await act(async () => buttonByText("理解した")?.click());
    expect(container.textContent).toContain("AIレビューの指摘（1）");
    await act(async () => buttonByText("理解した")?.click());
    expect(container.textContent).toContain("AIレビューの指摘（0）");
    expect(container.textContent).toContain("要復習の指摘はありません");
    await act(async () => buttonByText("復習済み")?.click());
    expect(container.textContent).toContain("要件1");
  });

  it("書いたメモは「理解した」で復習済みに移っても残る", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 200 }))
    );
    await render();
    const textarea = container.querySelector("textarea") as HTMLTextAreaElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      setter?.call(textarea, "あとで見直す");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      textarea.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    await act(async () => buttonByText("理解した")?.click());
    await act(async () => buttonByText("復習済み")?.click());
    const values = [...container.querySelectorAll("textarea")].map((t) => t.value);
    expect(values).toContain("あとで見直す");
  });

  it("保存に失敗したら移さずにエラーを出す", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ error: "失敗" }), { status: 500 }))
    );
    await render();
    await act(async () => buttonByText("理解した")?.click());
    expect(container.textContent).toContain("AIレビューの指摘（2）");
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("失敗");
  });

  it("キーワードとテーマで絞り込める。記録のないテーマは選択肢に出ない", async () => {
    await render();
    const options = [...container.querySelectorAll("option")].map((o) => o.textContent);
    expect(options).toEqual(["すべてのテーマ", "テーマ1", "テーマ2", "その他"]);

    const input = container.querySelector('input[type="search"]') as HTMLInputElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(input, "存在しない言葉");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(container.textContent).toContain("条件に合う記録はありません");
  });

  it("自分のメモタブにテーマ別に並び、その他は最後。指定したタブで開ける", async () => {
    await render({ initialTab: "memo" });
    expect(container.textContent).toContain("自分のメモ（2）");
    const headings = [...container.querySelectorAll("h2")].map((h) => h.textContent);
    expect(headings).toEqual(["テーマ1", "その他"]);
  });

  it("自分のメモを消すと一覧と件数から消え、タブを移っても戻らない", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 200 }))
    );
    await render({ initialTab: "memo" });
    await act(async () => {
      (container.querySelector('button[aria-label="削除"]') as HTMLElement).click();
    });
    expect(container.textContent).not.toContain("自分で書いたメモ");
    await act(async () => buttonByText("AIレビューの指摘")?.click());
    await act(async () => buttonByText("自分のメモ")?.click());
    expect(container.textContent).not.toContain("自分で書いたメモ");
    expect(container.textContent).toContain("自分のメモ（1）");
  });

  it("その他で絞り込んだまま最後のその他のメモを消すと、すべてのテーマに戻る", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 200 }))
    );
    await render({ initialTab: "memo" });
    const select = () => container.querySelector("select") as HTMLSelectElement;
    await act(async () => {
      select().value = "other";
      select().dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(container.textContent).not.toContain("自分で書いたメモ");
    await act(async () => {
      (container.querySelector('button[aria-label="削除"]') as HTMLElement).click();
    });
    expect(container.textContent).not.toContain("勉強の進め方");
    expect(container.textContent).toContain("自分で書いたメモ");
    expect(select().value).toBe("");
  });

  it("シンラビのタブが無いときに chat を指定されたら、AIレビューの指摘を開く", async () => {
    await render({ initialTab: "chat" });
    expect(container.textContent).toContain("要件1");
  });
});
