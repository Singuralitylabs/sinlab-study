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

import { ReviewListClient } from "@/app/(authenticated)/review-list/ReviewListClient";
import type { ReviewListItemView } from "@/app/services/api/review-list-server";

const item = (
  contentId: number,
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
  themeId: 1,
  themeName: "テーマ1",
  href: `/learn/1/1/${contentId}`,
  memo: null,
  reviewed: false,
  achieved: false,
  flaggedAgain: false,
  ...overrides,
});

const savedNote = {
  id: 50,
  contentId: 2,
  contentTitle: "演習2",
  themeId: 1,
  themeName: "テーマ1",
  href: "/learn/1/1/2",
  question: "前の質問",
  answer: "前の回答",
  followUps: [],
  memo: null,
  createdAt: "2026-11-17T00:00:00Z",
};

type FetchCall = [string, RequestInit | undefined];

describe("復習リストの上で開くシンラビ相談 (#624)", () => {
  let container: HTMLDivElement;
  let root: Root;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/api/ai-chat/usage") {
        return new Response(
          JSON.stringify({ usage: { remaining: 10, limit: 20, period: "daily" } }),
          { status: 200 }
        );
      }
      if (url === "/api/ai-chat" && init?.method === "POST") {
        return new Response(JSON.stringify({ answer: "新しい回答", remaining: 9 }), {
          status: 200,
        });
      }
      if (url === "/api/ai-chat/saved-notes" && init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as { contentId: number; question: string };
        return new Response(
          JSON.stringify({
            note: {
              id: 99,
              content_id: body.contentId,
              question: body.question,
              answer: "新しい回答",
              follow_ups: null,
              memo: null,
              created_at: "2026-12-04T00:00:00Z",
            },
          }),
          { status: 200 }
        );
      }
      return new Response("{}", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const buttonByText = (text: string) =>
    [...container.querySelectorAll("button")].find((b) => b.textContent?.includes(text));
  const panel = () => container.querySelector('section[aria-label="シンラビに相談"]');
  const chatPosts = () =>
    (fetchMock.mock.calls as FetchCall[]).filter(
      ([url, init]) => url === "/api/ai-chat" && init?.method === "POST"
    );

  const render = async (props: Partial<Parameters<typeof ReviewListClient>[0]> = {}) => {
    await act(async () => {
      root.render(
        <ReviewListClient
          items={[item(1), item(3)]}
          orphanMemos={[]}
          savedChatNotes={{ notes: [savedNote], loadFailed: false }}
          canAskChat
          contentTypes={{ 1: "exercise", 2: "exercise", 3: "exercise" }}
          {...props}
        />
      );
    });
  };

  const typeQuestion = async (text: string) => {
    const textarea = panel()?.querySelector("textarea") as HTMLTextAreaElement;
    const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    await act(async () => {
      setValue?.call(textarea, text);
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };

  const sendQuestion = async () => {
    const form = panel()?.querySelector("form") as HTMLFormElement;
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
  };

  it("「シンラビに聞く」は画面を移らずにチャットを開き、質問を入れるだけで送らない", async () => {
    await render();
    expect(panel()).toBeNull();
    expect(container.querySelector('a[href*="?ask="]')).toBeNull();

    await act(async () => buttonByText("シンラビに聞く")?.click());
    expect(panel()).not.toBeNull();
    const box = panel()?.querySelector("textarea") as HTMLTextAreaElement;
    expect(box.value).toContain("要件1");
    expect(box.value).toContain("コメント1");
    expect(chatPosts()).toHaveLength(0);
  });

  it("「続けて聞く」は残した会話を最初に置いてチャットを開き、送らない", async () => {
    await render({ initialTab: "chat" });
    expect(container.querySelector('a[href*="?followup="]')).toBeNull();
    await act(async () => buttonByText("続けて聞く")?.click());
    expect(panel()?.textContent).toContain("前の質問");
    expect(panel()?.textContent).toContain("前の回答");
    expect(chatPosts()).toHaveLength(0);
  });

  it("チャットで残した回答は、読み直さなくても「シンラビに聞いたこと」に出る", async () => {
    await render();
    await act(async () => buttonByText("シンラビに聞く")?.click());
    await sendQuestion();
    expect(chatPosts()).toHaveLength(1);
    expect(JSON.parse(String(chatPosts()[0][1]?.body)).contentId).toBe(1);

    await act(async () => buttonByText("復習リストに残す")?.click());
    expect(container.textContent).toContain("シンラビに聞いたこと（2）");
    // The 「入ったよ」 link switches the tab here instead of reloading the page.
    await act(async () => buttonByText("「シンラビに聞いたこと」")?.click());
    expect(panel()).toBeNull();
    expect(container.textContent).toContain("新しい回答");
  });

  it("残していない会話があるとき、別の項目のチャットを開く前に確かめ、やめたら会話を残す", async () => {
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    await render();
    const askButtons = () =>
      [...container.querySelectorAll("button")].filter((b) =>
        b.textContent?.includes("シンラビに聞く")
      );
    await act(async () => askButtons()[0].click());
    await sendQuestion();
    expect(panel()?.textContent).toContain("新しい回答");

    await act(async () => askButtons()[1].click());
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(panel()?.textContent).toContain("新しい回答");

    confirm.mockReturnValue(true);
    await act(async () => askButtons()[1].click());
    expect(panel()?.textContent).not.toContain("新しい回答");
    expect(panel()?.querySelector("textarea")?.value).toContain("要件3");
  });

  it("答えを待っている質問があるときも、別の項目に替える前に確かめる。パネルに項目名を出す", async () => {
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    await render();
    await act(async () => buttonByText("シンラビに聞く")?.click());
    expect(panel()?.textContent).toContain("演習1");
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) =>
      url === "/api/ai-chat" && init?.method === "POST"
        ? new Promise<Response>(() => {})
        : new Response(JSON.stringify({ usage: { remaining: 10, limit: 20, period: "daily" } }))
    );
    await sendQuestion();
    expect(panel()?.textContent).toContain("考え中");
    const askButtons = [...container.querySelectorAll("button")].filter((b) =>
      b.textContent?.includes("シンラビに聞く")
    );
    await act(async () => askButtons[1].click());
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it("会話をまとめて残したあとに送った質問も、答えを待つ間は替える前に確かめる", async () => {
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    await render();
    await act(async () => buttonByText("シンラビに聞く")?.click());
    await sendQuestion();
    await typeQuestion("もう一つ質問");
    await sendQuestion();
    await act(async () => buttonByText("この会話をまとめて残す")?.click());
    expect(panel()?.textContent).toContain("会話を残しました");

    fetchMock.mockImplementation(async (url: string, init?: RequestInit) =>
      url === "/api/ai-chat" && init?.method === "POST"
        ? new Promise<Response>(() => {})
        : new Response(JSON.stringify({ usage: { remaining: 10, limit: 20, period: "daily" } }))
    );
    await typeQuestion("三つ目の質問");
    await sendQuestion();
    const askButtons = [...container.querySelectorAll("button")].filter((b) =>
      b.textContent?.includes("シンラビに聞く")
    );
    await act(async () => askButtons[1].click());
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it("同じ項目を開き直すと会話はそのまま。保存済みなら確かめずに入れ替える", async () => {
    const confirm = vi.fn(() => true);
    vi.stubGlobal("confirm", confirm);
    await render();
    await act(async () => buttonByText("シンラビに聞く")?.click());
    await sendQuestion();
    await act(async () =>
      panel()?.querySelector<HTMLButtonElement>('button[aria-label="閉じる"]')?.click()
    );
    expect(panel()).toBeNull();
    await act(async () => buttonByText("シンラビに聞く")?.click());
    expect(panel()?.textContent).toContain("新しい回答");
    expect(confirm).not.toHaveBeenCalled();

    await act(async () => buttonByText("復習リストに残す")?.click());
    const askButtons = [...container.querySelectorAll("button")].filter((b) =>
      b.textContent?.includes("シンラビに聞く")
    );
    await act(async () => askButtons[1].click());
    expect(confirm).not.toHaveBeenCalled();
  });
});
