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

const note = (id: number) => ({
  id,
  contentId: 10,
  contentTitle: "記事",
  themeId: 1,
  themeName: "テーマ",
  href: "/learn/1/1/10",
  question: `質問${id}`,
  answer: `回答${id}`,
  followUps: [] as { question: string; answer: string }[],
  memo: null as string | null,
  createdAt: "2026-11-17T00:00:00Z",
});

describe("復習リストの「シンラビに聞いたこと」", () => {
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
    [...document.querySelectorAll("button")].find((b) => b.textContent?.includes(text));
  const openMenu = async (text: string) => {
    const trigger = [...container.querySelectorAll('button[aria-label="ほかの操作"]')].find(
      (button) => button.closest("li")?.textContent?.includes(text)
    ) as HTMLButtonElement;
    await act(async () => {
      trigger.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
      trigger.click();
    });
  };
  const chatChip = () =>
    [...container.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")].find((b) =>
      b.textContent?.includes("シンラビ")
    );

  it("続けて2件消しても両方消え、絞り込みを替えて戻っても消えたまま。件数も減る", async () => {
    const resolvers: (() => void)[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            resolvers.push(() => resolve(new Response("{}", { status: 200 })));
          })
      )
    );
    await act(async () => {
      root.render(
        <ReviewListClient
          items={[]}
          orphanMemos={[]}
          savedChatNotes={{ notes: [note(1), note(2), note(3)], loadFailed: false }}
        />
      );
    });
    await act(async () => chatChip()?.click());
    await openMenu("質問1");
    await act(async () => buttonByText("削除")?.click());
    await openMenu("質問2");
    await act(async () => buttonByText("削除")?.click());
    await act(async () => {
      for (const resolve of resolvers) resolve();
    });
    expect(container.textContent).not.toContain("質問1");
    expect(container.textContent).not.toContain("質問2");
    expect(container.textContent).toContain("質問3");
    expect(chatChip()?.textContent).toContain("1");

    await act(async () => buttonByText("すべて")?.click());
    await act(async () => chatChip()?.click());
    expect(container.textContent).not.toContain("質問1");
    expect(container.textContent).toContain("質問3");
  });

  it("回答にメモを書け、続けて聞くは「…」に出る", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ note: { id: 1, memo: "for で回す" } }), { status: 200 })
      )
    );
    await act(async () => {
      root.render(
        <ReviewListClient
          items={[]}
          orphanMemos={[]}
          savedChatNotes={{ notes: [note(1)], loadFailed: false }}
          canAskChat
          initialTab="chat"
        />
      );
    });
    await openMenu("質問1");
    expect(buttonByText("続けて聞く")).toBeDefined();
    await act(async () => buttonByText("メモを書く")?.click());
    const textarea = container.querySelector("textarea") as HTMLTextAreaElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      setter?.call(textarea, "for で回す");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => buttonByText("保存する")?.click());
    expect(container.textContent).toContain("for で回す");
    expect(container.querySelector("textarea")).toBeNull();
    await openMenu("質問1");
    expect(buttonByText("メモを直す")).toBeDefined();
  });

  it("シンラビがオフなら続けて聞くを出さない", async () => {
    await act(async () => {
      root.render(
        <ReviewListClient
          items={[]}
          orphanMemos={[]}
          savedChatNotes={{ notes: [note(1)], loadFailed: false }}
          initialTab="chat"
        />
      );
    });
    await openMenu("質問1");
    expect(buttonByText("続けて聞く")).toBeUndefined();
    expect(buttonByText("削除")).toBeDefined();
  });
});
