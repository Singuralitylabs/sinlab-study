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
  history: [],
  flaggedReviewId: 1,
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

  it("一覧を開いただけでは中身を取りに行かず、「詳しく見る」で初めて取る。開き直しても取り直さない", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        contentType: "exercise",
        body: "課題の本文",
        flagged: {
          requirementName: "要件1",
          status: "unmet",
          comment: "コメント1",
          submission: { type: "url", url: "https://example.com/mine" },
        },
        referenceAnswer: "模範の答え",
        referenceAnswerHiddenForRetry: false,
      }),
    });
    vi.stubGlobal("fetch", fetchMock);
    await render({ items: [item(1, 1, { flaggedReviewId: 7 })] });
    expect(fetchMock).not.toHaveBeenCalled();

    await act(async () => buttonByText("詳しく見る")?.click());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(
      "/api/review-list/detail?contentId=1&reviewId=7&key=r1"
    );
    for (let i = 0; i < 20 && !container.textContent?.includes("模範の答え"); i += 1) {
      await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
    }
    expect(container.textContent).toContain("課題の本文");
    expect(container.textContent).toContain("https://example.com/mine");
    expect(container.textContent).toContain("模範の答え");

    await act(async () => buttonByText("閉じる")?.click());
    await act(async () => buttonByText("詳しく見る")?.click());
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("見られないコンテンツは、中身を出さずに知らせる", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: false, status: 403, json: async () => ({ error: "x" }) })
    );
    await render({ items: [item(1, 1)] });
    await act(async () => buttonByText("詳しく見る")?.click());
    expect(container.textContent).toContain("このコンテンツは今は見られません。");
  });

  it("自分のメモは、記事・演習・スライドだけその場で開ける。動画は開くボタンを出さない", async () => {
    await render({ initialTab: "memo", contentTypes: { 4: "text" } });
    expect(buttonByText("記事をここで読む")).toBeDefined();
    await act(async () => root.unmount());
    root = createRoot(container);
    await render({ initialTab: "memo", contentTypes: { 4: "video" } });
    expect(buttonByText("ここで読む")).toBeUndefined();
    expect(buttonByText("ここで見る")).toBeUndefined();
  });

  const sameExercise = (overrides: Partial<ReviewListItemView>[]) =>
    overrides.map((override, index) =>
      item(1, 1, {
        requirementKey: `k${index}`,
        requirementName: `要件1-${index}`,
        comment: `コメント1-${index}`,
        ...override,
      })
    );
  const countText = (text: string) =>
    [...container.querySelectorAll("a, button")].filter((el) => el.textContent?.includes(text))
      .length;

  it("同じ演習の指摘は1枚のカードにまとめ、「詳しく見る」「もう一度解く」は1つだけ出す", async () => {
    await render({ items: sameExercise([{}, {}, {}]) });
    expect(container.textContent).toContain("指摘 3件");
    expect(countText("演習1")).toBe(1);
    expect(countText("詳しく見る")).toBe(1);
    expect(countText("もう一度解く")).toBe(1);
    expect(countText("理解した")).toBe(4);
    expect(buttonByText("要復習（3）")).toBeDefined();
  });

  it("「詳しく見る」は、カードでいちばん新しい指摘の提出を開き、提出が分かれていれば見出しで知らせる", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        contentType: "exercise",
        body: "課題の本文",
        flagged: {
          requirementName: "要件",
          status: "unmet",
          comment: "c",
          submission: { type: "url", url: "https://example.com/new" },
        },
        referenceAnswer: null,
        referenceAnswerHiddenForRetry: false,
      }),
    });
    vi.stubGlobal("fetch", fetchMock);
    await render({
      items: sameExercise([
        { flaggedReviewId: 3, flaggedAt: "2026-01-01T00:00:00Z" },
        { flaggedReviewId: 8, flaggedAt: "2026-02-01T00:00:00Z" },
      ]),
    });
    await act(async () => buttonByText("詳しく見る")?.click());
    expect(fetchMock.mock.calls[0][0]).toBe(
      "/api/review-list/detail?contentId=1&reviewId=8&key=k1"
    );
    for (let i = 0; i < 20 && !container.textContent?.includes("example.com/new"); i += 1) {
      await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
    }
    expect(container.textContent).toContain("いちばん新しい指摘が出たときの提出");
  });

  it("同じ提出の行を「理解した」にしても、開いた「詳しく見る」は閉じず、取り直さない", async () => {
    const fetchMock = vi.fn(async (url: string) =>
      url.startsWith("/api/review-list/detail")
        ? {
            ok: true,
            status: 200,
            json: async () => ({
              contentType: "exercise",
              body: "課題の本文",
              flagged: null,
              referenceAnswer: null,
              referenceAnswerHiddenForRetry: false,
            }),
          }
        : { ok: true, json: async () => ({}) }
    );
    vi.stubGlobal("fetch", fetchMock);
    await render({ items: sameExercise([{}, {}]) });
    await act(async () => buttonByText("詳しく見る")?.click());
    for (let i = 0; i < 20 && !container.textContent?.includes("課題の本文"); i += 1) {
      await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
    }
    const understood = [...container.querySelectorAll("button")].filter(
      (b) => b.textContent === "理解した"
    );
    await act(async () => understood[0]?.click());
    expect(buttonByText("要復習（1）")).toBeDefined();
    expect(container.textContent).toContain("課題の本文");
    const detailCalls = fetchMock.mock.calls.filter(([url]) =>
      String(url).startsWith("/api/review-list/detail")
    );
    expect(detailCalls).toHaveLength(1);
  });

  it("「まとめて理解した」でカードの全件が復習済みに移る。失敗した分は残してエラーを出す", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({}) })
      .mockResolvedValueOnce({ ok: false, json: async () => ({ error: "保存に失敗しました" }) });
    vi.stubGlobal("fetch", fetchMock);
    await render({ items: sameExercise([{}, {}]) });
    await act(async () => buttonByText("まとめて理解した")?.click());
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(buttonByText("要復習（1）")).toBeDefined();
    expect(buttonByText("復習済み（1）")).toBeDefined();
    expect(container.textContent).toContain("保存に失敗しました");
    expect(buttonByText("まとめて理解した")).toBeUndefined();
  });

  it("シンラビのタブが無いときに chat を指定されたら、AIレビューの指摘を開く", async () => {
    await render({ initialTab: "chat" });
    expect(container.textContent).toContain("要件1");
  });
});
