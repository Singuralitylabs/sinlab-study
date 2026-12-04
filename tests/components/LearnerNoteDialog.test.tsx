/**
 * @vitest-environment happy-dom
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LearnerNoteDialog } from "@/app/components/learner-notes/LearnerNoteDialog";
import { contentTitleWithType } from "@/app/constants/content";
import type { LearnerNoteTarget } from "@/app/lib/learner-notes";

const targets: LearnerNoteTarget[] = [
  {
    themeId: 1,
    themeName: "テーマ1",
    contents: [{ contentId: 10, title: "HTMLの基本（動画）", href: "/learn/1/1/10" }],
  },
];

describe("contentTitleWithType", () => {
  it("同じ名前の動画・スライドを種類で見分け、すでに種類で終わる名前には重ねない", () => {
    expect(contentTitleWithType("HTMLの基本", "video")).toBe("HTMLの基本（動画）");
    expect(contentTitleWithType("HTMLの基本", "slide")).toBe("HTMLの基本（スライド）");
    expect(contentTitleWithType("HTMLの基本の解説記事", "text")).toBe("HTMLの基本の解説記事");
    expect(contentTitleWithType("基礎文法1（動画）", "video")).toBe("基礎文法1（動画）");
    expect(contentTitleWithType("基礎文法1（動画）", "slide")).toBe(
      "基礎文法1（動画）（スライド）"
    );
  });
});

describe("復習リストで自分のメモを追加する", () => {
  let container: HTMLDivElement;
  let root: Root;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            note: {
              id: 1,
              theme_id: 1,
              content_id: null,
              title: "t",
              body: "",
              created_at: "x",
              updated_at: "x",
            },
          }),
          { status: 200 }
        )
    );
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  const render = async () => {
    await act(async () => {
      root.render(
        <LearnerNoteDialog
          open
          onOpenChange={() => {}}
          mode={{ kind: "pick", targets, defaultThemeId: 1 }}
          onSaved={() => {}}
        />
      );
    });
  };
  const select = (id: string) => document.getElementById(id) as HTMLSelectElement;
  const optionTexts = (id: string) => [...select(id).options].map((option) => option.text);
  const change = async (id: string, value: string) => {
    await act(async () => {
      select(id).value = value;
      select(id).dispatchEvent(new Event("change", { bubbles: true }));
    });
  };
  const submit = async () => {
    const input = document.getElementById("learner-note-title") as HTMLInputElement;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    await act(async () => {
      setValue?.call(input, "メモ");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      input.form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    return JSON.parse(String(fetchMock.mock.calls[0][1]?.body)) as {
      themeId: number | null;
      contentId: number | null;
    };
  };

  it("選ぶのはテーマだけで、コンテンツには紐付けない", async () => {
    await render();
    expect(document.getElementById("learner-note-phase")).toBeNull();
    expect(document.getElementById("learner-note-content")).toBeNull();
    expect(optionTexts("learner-note-theme")).toEqual(["テーマ1", "その他"]);
    expect(await submit()).toEqual({ themeId: 1, contentId: null, title: "メモ", body: "" });
  });

  it("「その他」はテーマなし", async () => {
    await render();
    await change("learner-note-theme", "other");
    expect(await submit()).toMatchObject({ themeId: null, contentId: null });
  });
});
