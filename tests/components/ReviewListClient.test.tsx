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
vi.mock("next/image", () => ({
  default: ({ alt }: { alt: string }) => <span data-alt={alt} />,
}));

import {
  buildRecordSections,
  ReviewListClient,
} from "@/app/(authenticated)/review-list/ReviewListClient";
import type { SavedChatNoteView } from "@/app/lib/ai-chat-saved-notes";
import { formatShortDate } from "@/app/lib/format-date";
import type { LearnerNoteTarget, LearnerNoteView } from "@/app/lib/learner-notes";
import type { ReviewListItemView } from "@/app/services/api/review-list-server";
import {
  buttonByExactText,
  closeRecordCard,
  openRecordCard,
  openRecordMenu,
  recordDialog,
  recordTiles,
} from "@/tests/helpers/review-list";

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

const ownNote = (id: number, overrides: Partial<LearnerNoteView> = {}): LearnerNoteView => ({
  id,
  themeId: 1,
  themeName: "テーマ1",
  contentId: 4,
  contentTitle: "記事4",
  href: "/learn/1/1/4",
  title: `メモ${id}`,
  body: "本文",
  createdAt: "2026-11-01T00:00:00Z",
  updatedAt: "2026-11-01T00:00:00Z",
  ...overrides,
});

const chatNote = (id: number, overrides: Partial<SavedChatNoteView> = {}): SavedChatNoteView => ({
  id,
  contentId: 1,
  contentTitle: "演習1",
  themeId: 1,
  themeName: "テーマ1",
  href: "/learn/1/1/1",
  question: `質問${id}`,
  answer: `回答${id}`,
  followUps: [],
  memo: null,
  createdAt: "2026-11-17T00:00:00Z",
  ...overrides,
});

const targets: LearnerNoteTarget[] = [
  {
    themeId: 1,
    themeName: "テーマ1",
    contents: [
      { contentId: 1, title: "演習1", href: "/learn/1/1/1" },
      { contentId: 3, title: "演習3", href: "/learn/1/1/3" },
      { contentId: 4, title: "記事4", href: "/learn/1/1/4" },
    ],
  },
  {
    themeId: 2,
    themeName: "テーマ2",
    contents: [{ contentId: 2, title: "演習2", href: "/learn/2/1/2" }],
  },
];

const detailJson = (body: string, url = "https://example.com/mine") => ({
  contentType: "exercise",
  body,
  flagged: {
    requirementName: "要件",
    status: "unmet",
    comment: "c",
    submission: { type: "url", url },
  },
  referenceAnswer: "模範の答え",
  referenceAnswerHiddenForRetry: false,
});

describe("復習リストの並び (#632)", () => {
  it("テーマ・コンテンツの学習順に、1コンテンツ1枚。テーマ全体のメモは先頭、その他は最後", () => {
    const sections = buildRecordSections(
      [item(3, 1), item(1, 1), item(2, 2)],
      [
        ownNote(10, { contentId: null, contentTitle: null, href: "/learn/1" }),
        ownNote(11, { themeId: null, themeName: "その他", contentId: null, href: null }),
        ownNote(12, { contentId: 1 }),
      ],
      [chatNote(20, { contentId: 3, contentTitle: "演習3" })],
      targets
    );
    expect(sections.map((section) => section.themeName)).toEqual(["テーマ1", "テーマ2", "その他"]);
    expect(sections[0].cards.map((card) => [card.contentId, card.title])).toEqual([
      [null, "テーマ全体"],
      [1, "演習1"],
      [3, "演習3"],
    ]);
    expect(sections[0].cards[0].href).toBe("/learn/1");
    expect(sections[2].cards[0].title).toBeNull();
    const content1 = sections[0].cards[1];
    expect(content1.flags).toHaveLength(1);
    expect(content1.notes.map((note) => note.id)).toEqual([12]);
    expect(sections[0].cards[2].chats.map((note) => note.id)).toEqual([20]);
  });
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

  const buttons = () => [...document.querySelectorAll("button")];
  const buttonByText = (text: string) => buttons().find((b) => b.textContent?.includes(text));
  const chip = (text: string) =>
    [...container.querySelectorAll("button[aria-pressed]")].find((b) =>
      b.textContent?.includes(text)
    ) as HTMLButtonElement | undefined;
  /** Opens the 「…」 menu of the entry showing `text` and picks `label`. */
  const menuAction = async (text: string, label: string) => {
    await openRecordMenu(text);
    await act(async () => buttonByText(label)?.click());
  };
  const dialogText = () => recordDialog()?.textContent ?? "";
  // The date depends on the year the test runs in; its own test pins it.
  const tileTexts = () =>
    recordTiles().map((tile) => {
      const copy = tile.cloneNode(true) as HTMLElement;
      copy.querySelector("time")?.remove();
      return copy.textContent ?? "";
    });
  const waitForText = async (text: string) => {
    for (let i = 0; i < 20 && !dialogText().includes(text); i += 1) {
      await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
    }
  };
  const typeInto = async (element: HTMLTextAreaElement | HTMLInputElement, text: string) => {
    const proto =
      element instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    await act(async () => {
      Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(element, text);
      element.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };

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
              ownNote(40, { title: "自分で書いたメモ" }),
              ownNote(41, {
                themeId: null,
                themeName: "その他",
                contentId: null,
                contentTitle: null,
                href: null,
                title: "勉強の進め方",
                body: "",
              }),
            ],
            targets,
            loadFailed: false,
          }}
          savedChatNotes={{ notes: [chatNote(50)], loadFailed: false }}
          themes={[
            { themeId: 1, themeName: "テーマ1" },
            { themeId: 2, themeName: "テーマ2" },
            { themeId: 9, themeName: "記録のないテーマ" },
          ]}
          contentTypes={{ 1: "exercise", 2: "exercise", 3: "exercise", 4: "text" }}
          {...props}
        />
      );
    });
  };

  it("3種類の記録を1つの一覧に、小さいカードで並べる。タブはない", async () => {
    await render();
    expect(container.querySelector('[role="tablist"]')).toBeNull();
    const headings = [...container.querySelectorAll("h2")].map((h) => h.textContent);
    expect(headings).toEqual(["テーマ1", "その他"]);
    // Tiles: name, a count per kind and one line per record, each tagged for screen readers.
    expect(tileTexts()).toEqual([
      "演習1AI指摘要復習 1シンラビ相談1AI指摘:要件1シンラビ相談:質問50",
      "演習3AI指摘要復習 1AI指摘:要件3",
      // Memo cards lead with the memo's own title, the content name above it (#638).
      "記事4自分で書いたメモメモ1本文",
      "勉強の進め方メモ1",
    ]);
    expect(container.textContent).not.toContain("コメント1");
    expect(recordDialog()).toBeNull();
  });

  it("メモが2件以上のカードは、先頭のメモをタイトルにし、残りのメモを一覧に出す", async () => {
    await render({
      items: [],
      savedChatNotes: null,
      learnerNotes: {
        notes: [ownNote(40, { title: "一つ目" }), ownNote(42, { title: "二つ目" })],
        targets,
        loadFailed: false,
      },
    });
    expect(tileTexts()).toEqual(["記事4一つ目メモ2メモ:二つ目"]);
  });

  it("カードには要復習の指摘・メモ・相談の順に最大3行を出し、残りは「ほか N 件」。日付は最新の記録", async () => {
    await render({
      items: [item(1, 1), item(1, 1, { requirementKey: "rB", requirementName: "要件B" })],
      savedChatNotes: {
        notes: [
          chatNote(50),
          chatNote(51, { question: "質問51\n2行目", createdAt: "2026-12-01T09:00:00Z" }),
          chatNote(52, { question: "\n> と >= の違いは？\n2行目" }),
        ],
        loadFailed: false,
      },
      learnerNotes: {
        notes: [ownNote(40, { contentId: 1, contentTitle: "演習1", title: "演習メモ" })],
        targets,
        loadFailed: false,
      },
    });
    const tile = recordTiles()[0];
    expect(tileTexts()[0]).toBe(
      "演習1AI指摘要復習 2メモ1シンラビ相談3AI指摘:要件1AI指摘:要件Bメモ:演習メモほか 3 件"
    );
    expect(tile.querySelector("time")?.getAttribute("dateTime")).toBe("2026-12-01T09:00:00Z");
    expect(tile.querySelector("time")?.textContent).toBe(
      `${formatShortDate("2026-12-01T09:00:00Z")} 更新`
    );
    // Chat questions are plain text: their first line keeps leading symbols.
    await act(async () => chip("シンラビ")?.click());
    expect(tileTexts()[0]).toContain("シンラビ相談:> と >= の違いは？");
  });

  it("メモのカードの1行は、Markdown の記号を外して出す。テーマ全体のメモは「テーマ全体」を添える", async () => {
    await render({
      items: [],
      savedChatNotes: null,
      learnerNotes: {
        notes: [
          ownNote(40, { title: "コード", body: "```js\nconst a = 1;\n```" }),
          ownNote(43, {
            contentId: null,
            contentTitle: null,
            href: "/learn/1",
            title: "テーマのまとめ",
            body: "\n## - [x] 進め方",
          }),
        ],
        targets,
        loadFailed: false,
      },
    });
    expect(tileTexts()).toEqual([
      "テーマ全体テーマのまとめメモ1進め方",
      "記事4コードメモ1const a = 1;",
    ]);
  });

  it("カードを押すと、そのコンテンツの記録をすべてモーダルで出す", async () => {
    await render();
    await openRecordCard("演習1");
    const dialog = recordDialog();
    expect(dialog?.querySelector('a[href="/learn/1/1/1"]')?.textContent).toBe("演習1");
    expect(dialog?.textContent).toContain("テーマ1");
    expect(dialog?.textContent).toContain("コメント1");
    expect(dialog?.textContent).toContain("Q. 質問50");
    await closeRecordCard();
    expect(recordDialog()).toBeNull();

    // The filters narrow the tiles, not the dialog: it is where the whole card is.
    await act(async () => chip("シンラビ")?.click());
    expect(tileTexts()).toEqual(["演習1シンラビ相談1シンラビ相談:質問50"]);
    await openRecordCard("演習1");
    expect(dialogText()).toContain("コメント1");
  });

  it("種類のチップで絞り込め、?tab で開ける。AI指摘の数は要復習だけ", async () => {
    await render();
    expect(chip("AI指摘")?.textContent).toContain("要復習 2");
    await act(async () => chip("メモ")?.click());
    expect(container.textContent).toContain("自分で書いたメモ");
    expect(container.textContent).not.toContain("要件1");
    expect(container.textContent).not.toContain("質問50");

    await act(async () => root.unmount());
    root = createRoot(container);
    await render({ initialTab: "chat" });
    expect(chip("シンラビ")?.getAttribute("aria-pressed")).toBe("true");
    expect(container.textContent).toContain("質問50");
    expect(container.textContent).not.toContain("自分で書いたメモ");
  });

  it("理解した指摘は隠れて数が減り、「理解した指摘も表示」で出して要復習に戻せる", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) }));
    await render();
    expect(container.textContent).not.toContain("要件2");
    await openRecordCard("要件3");
    expect(dialogText()).toContain("再提出で達成済み");
    await closeRecordCard();

    await openRecordCard("要件1");
    await act(async () => buttonByExactText("理解した")?.click());
    // Still in the dialog, folded, so it can be undone there.
    expect(dialogText()).toContain("理解した指摘（1）");
    expect(dialogText()).not.toContain("コメント1");
    expect(chip("AI指摘")?.textContent).toContain("要復習 1");
    await closeRecordCard();
    expect(tileTexts()[0]).toBe("演習1シンラビ相談1シンラビ相談:質問50");

    const toggle = container.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(toggle.parentElement?.textContent).toContain("理解した指摘も表示（2）");
    await act(async () => toggle.click());
    expect(tileTexts()).toContain("演習2AI指摘理解済みAI指摘:要件2");

    await openRecordCard("演習2");
    await act(async () => buttonByText("理解した指摘（1）")?.click());
    expect(dialogText()).toContain("また指摘されました");
    await act(async () => buttonByText("要復習に戻す")?.click());
    expect(dialogText()).not.toContain("理解した指摘");
    expect(dialogText()).toContain("コメント2");
    expect(chip("AI指摘")?.textContent).toContain("要復習 2");
  });

  it("最後の指摘を理解したら、「まだ空」ではなく要復習がないことを出す", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) }));
    await render({
      items: [item(1, 1)],
      learnerNotes: { notes: [], targets, loadFailed: false },
      savedChatNotes: null,
    });
    await openRecordCard("要件1");
    await act(async () => buttonByExactText("理解した")?.click());
    expect(container.textContent).toContain("要復習の指摘はありません");
    expect(container.textContent).not.toContain("まだ空です");
  });

  it("保存に失敗したら移さずにエラーを出す", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: false, json: async () => ({ error: "保存に失敗しました" }) })
    );
    await render();
    await openRecordCard("要件1");
    await act(async () => buttonByExactText("理解した")?.click());
    expect(dialogText()).toContain("コメント1");
    // The list is behind the overlay: the dialog must say it.
    expect(recordDialog()?.querySelector('[role="alert"]')?.textContent).toBe("保存に失敗しました");
    // Another card does not inherit the failure.
    await closeRecordCard();
    await openRecordCard("演習3");
    expect(recordDialog()?.querySelector('[role="alert"]')).toBeNull();
  });

  it("一言メモと「シンラビに聞く」は「…」から。メモは書いたときだけ表示する", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) }));
    await render({ canAskChat: false });
    await openRecordCard("要件1");
    expect(document.querySelector("textarea")).toBeNull();
    expect(buttonByText("シンラビに聞く")).toBeUndefined();

    await menuAction("要件1", "メモを書く");
    const textarea = document.querySelector("textarea") as HTMLTextAreaElement;
    await typeInto(textarea, "for を見直す");
    await act(async () => buttonByText("完了")?.click());
    expect(document.querySelector("textarea")).toBeNull();
    expect(dialogText()).toContain("for を見直す");
  });

  it("検索とテーマの絞り込みは、記録が10件以上のときだけ出す", async () => {
    await render();
    expect(container.querySelector('input[type="search"]')).toBeNull();

    await act(async () => root.unmount());
    root = createRoot(container);
    await render({
      items: Array.from({ length: 10 }, (_, index) =>
        item(index < 5 ? 1 : 2, index < 5 ? 1 : 2, { requirementKey: `k${index}` })
      ),
    });
    const search = container.querySelector('input[type="search"]') as HTMLInputElement;
    expect(search).not.toBeNull();
    const select = container.querySelector("select") as HTMLSelectElement;
    expect([...select.options].map((option) => option.text)).toEqual([
      "すべてのテーマ",
      "テーマ1",
      "テーマ2",
      "その他",
    ]);
    await typeInto(search, "自分で書いた");
    expect(container.textContent).toContain("自分で書いたメモ");
    expect(container.textContent).not.toContain("要件1");
  });

  it("自分のメモを「…」から消すと一覧と件数から消える", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) }));
    await render();
    expect(chip("メモ")?.textContent).toContain("2");
    await menuAction("自分で書いたメモ", "削除");
    expect(document.body.textContent).not.toContain("自分で書いたメモ");
    expect(chip("メモ")?.textContent).toContain("1");
    // Nothing left on that content: the dialog closes with it, and stays closed when a new
    // record of the same card comes back.
    expect(recordDialog()).toBeNull();
  });

  it("最後の記録を消して閉じたモーダルは、同じカードに記録が戻っても勝手に開かない", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) =>
        init?.method === "POST"
          ? {
              ok: true,
              json: async () => ({
                note: {
                  id: 60,
                  theme_id: null,
                  content_id: null,
                  title: "新しいメモ",
                  body: "",
                  created_at: "2026-12-05T00:00:00Z",
                  updated_at: "2026-12-05T00:00:00Z",
                },
              }),
            }
          : { ok: true, json: async () => ({}) }
      )
    );
    await render({ items: [], savedChatNotes: null });
    await menuAction("勉強の進め方", "削除");
    expect(recordDialog()).toBeNull();

    await act(async () => buttonByText("メモを追加")?.click());
    const select = document.querySelector<HTMLSelectElement>("#learner-note-theme");
    await act(async () => {
      if (select) select.value = "other";
      select?.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await typeInto(document.querySelector("#learner-note-title") as HTMLInputElement, "新しいメモ");
    await act(async () =>
      document
        .querySelector("form")
        ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
    );
    expect(recordTiles().some((tile) => tile.textContent?.includes("新しいメモ"))).toBe(true);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("「開く」は押したときに初めて取り、いちばん新しい指摘の提出・模範回答・もう一度解くを出す", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => detailJson("課題の本文", "https://example.com/new"),
    });
    vi.stubGlobal("fetch", fetchMock);
    await render({
      items: [
        item(1, 1, { requirementKey: "k0", flaggedReviewId: 3 }),
        item(1, 1, {
          requirementKey: "k1",
          flaggedReviewId: 8,
          flaggedAt: "2026-02-01T00:00:00Z",
        }),
      ],
    });
    await openRecordCard("演習1");
    expect(fetchMock).not.toHaveBeenCalled();
    const openButtons = buttons().filter((b) => b.textContent === "開く");
    await act(async () => openButtons[0].click());
    expect(fetchMock.mock.calls[0][0]).toBe(
      "/api/review-list/detail?contentId=1&reviewId=8&key=k1"
    );
    await waitForText("模範の答え");
    expect(dialogText()).toContain("課題の本文");
    expect(dialogText()).toContain("いちばん新しい指摘が出たときの提出");
    expect(buttons().some((b) => b.textContent === "もう一度解く")).toBe(false);
    expect(
      [...(recordDialog()?.querySelectorAll("a") ?? [])].some(
        (a) => a.textContent === "もう一度解く"
      )
    ).toBe(true);

    await act(async () => buttonByText("閉じる")?.click());
    await act(async () =>
      buttons()
        .filter((b) => b.textContent === "開く")[0]
        .click()
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("見られないコンテンツは、中身を出さずに知らせる", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: false, status: 403, json: async () => ({ error: "x" }) })
    );
    await render({ items: [item(1, 1)] });
    await openRecordCard("演習1");
    await act(async () =>
      buttons()
        .filter((b) => b.textContent === "開く")[0]
        .click()
    );
    await waitForText("このコンテンツは今は見られません。");
    expect(dialogText()).toContain("このコンテンツは今は見られません。");
  });

  it("指摘のないカードは、記事・演習・スライドだけ「開く」を出す。動画には出さない", async () => {
    await render({ items: [], savedChatNotes: null });
    await openRecordCard("記事4");
    expect(buttons().some((b) => b.textContent === "開く")).toBe(true);
    await closeRecordCard();
    await act(async () => root.unmount());
    root = createRoot(container);
    await render({ items: [], savedChatNotes: null, contentTypes: { 4: "video" } });
    await openRecordCard("記事4");
    expect(buttons().some((b) => b.textContent === "開く")).toBe(false);
  });

  it("同じ提出の指摘を「理解した」にしても、開いた中身は閉じず、取り直さない", async () => {
    const fetchMock = vi.fn(async (url: string) =>
      url.startsWith("/api/review-list/detail")
        ? { ok: true, status: 200, json: async () => detailJson("課題の本文") }
        : { ok: true, json: async () => ({}) }
    );
    vi.stubGlobal("fetch", fetchMock);
    await render({
      items: [item(1, 1, { requirementKey: "k0" }), item(1, 1, { requirementKey: "k1" })],
    });
    await openRecordCard("演習1");
    await act(async () =>
      buttons()
        .filter((b) => b.textContent === "開く")[0]
        .click()
    );
    await waitForText("課題の本文");
    await act(async () =>
      buttons()
        .filter((b) => b.textContent === "理解した")[0]
        .click()
    );
    expect(chip("AI指摘")?.textContent).toContain("要復習 1");
    expect(dialogText()).toContain("課題の本文");
    const detailCalls = fetchMock.mock.calls.filter(([url]) =>
      String(url).startsWith("/api/review-list/detail")
    );
    expect(detailCalls).toHaveLength(1);
  });

  it("「指摘をまとめて理解した」でカードの要復習が移る。失敗した分は残してエラーを出す", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({}) })
      .mockResolvedValueOnce({ ok: false, json: async () => ({ error: "保存に失敗しました" }) });
    vi.stubGlobal("fetch", fetchMock);
    await render({
      items: [item(1, 1, { requirementKey: "k0" }), item(1, 1, { requirementKey: "k1" })],
    });
    await openRecordCard("演習1");
    await act(async () => buttonByText("指摘をまとめて理解した")?.click());
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(chip("AI指摘")?.textContent).toContain("要復習 1");
    expect(dialogText()).toContain("保存に失敗しました");
    expect(buttonByText("指摘をまとめて理解した")).toBeUndefined();
  });

  it("シンラビの回答は最初だけ出し、「全文を見る」でやり取りを全部出す", async () => {
    await render({
      items: [],
      savedChatNotes: {
        notes: [chatNote(1, { followUps: [{ question: "追加の質問", answer: "追加の回答" }] })],
        loadFailed: false,
      },
    });
    await openRecordCard("演習1");
    expect(dialogText()).toContain("会話（2往復）");
    expect(dialogText()).not.toContain("追加の回答");
    await act(async () => buttonByText("やり取りをすべて見る")?.click());
    expect(dialogText()).toContain("追加の質問");
    expect(dialogText()).toContain("追加の回答");
  });

  it("使い方は押したときだけ開く。空のときは増やし方を出す", async () => {
    await render({
      items: [],
      learnerNotes: { notes: [], targets, loadFailed: false },
      savedChatNotes: null,
    });
    expect(container.querySelector("#review-list-guide")).toBeNull();
    expect(container.textContent).toContain("復習リストはまだ空です");
    await act(async () => buttonByText("使い方")?.click());
    expect(container.querySelector("#review-list-guide")).not.toBeNull();
  });
});
