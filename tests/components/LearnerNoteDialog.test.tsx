/**
 * @vitest-environment happy-dom
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LearnerNoteDialog } from "@/app/components/learner-notes/LearnerNoteDialog";
import { contentTitleWithType } from "@/app/constants/content";
import type { LearnerNoteTarget } from "@/app/lib/learner-notes";

const content = (contentId: number, phaseId: number, title: string) => ({
  contentId,
  title,
  href: `/learn/1/${phaseId}/${contentId}`,
  phaseId,
  phaseName: `フェーズ${phaseId}`,
});

const targets: LearnerNoteTarget[] = [
  {
    themeId: 1,
    themeName: "テーマ1",
    contents: [
      content(10, 1, contentTitleWithType("HTMLの基本", "video")),
      content(11, 1, contentTitleWithType("HTMLの基本", "slide")),
      content(12, 1, contentTitleWithType("HTMLの基本の解説記事", "text")),
      content(13, 1, contentTitleWithType("HTMLの基本 演習（演習）", "exercise")),
      content(20, 2, contentTitleWithType("CSSの基本", "video")),
      content(21, 2, contentTitleWithType("CSSの基本", "exercise")),
    ],
  },
];

describe("自分のメモを追加するときのコンテンツ選び", () => {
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

  it("フェーズを選ぶまではコンテンツを選べず、そのまま保存するとテーマ全体のメモになる", async () => {
    await render();
    expect(optionTexts("learner-note-phase")).toEqual([
      "選ばない（テーマ全体のメモ）",
      "フェーズ1",
      "フェーズ2",
    ]);
    expect(select("learner-note-content").disabled).toBe(true);
    expect(await submit()).toMatchObject({ themeId: 1, contentId: null });
  });

  it("フェーズを選ぶと、そのフェーズのコンテンツだけを種類付きで出し、最初のものを選ぶ", async () => {
    await render();
    await change("learner-note-phase", "1");
    expect(optionTexts("learner-note-content")).toEqual([
      "HTMLの基本（動画）",
      "HTMLの基本（スライド）",
      "HTMLの基本の解説記事",
      "HTMLの基本 演習（演習）",
    ]);
    expect(select("learner-note-content").value).toBe("10");

    await change("learner-note-content", "11");
    expect(await submit()).toMatchObject({ themeId: 1, contentId: 11 });
  });

  it("テーマを替えるとフェーズとコンテンツを選び直す", async () => {
    await render();
    await change("learner-note-phase", "2");
    await change("learner-note-theme", "other");
    expect(select("learner-note-phase").value).toBe("");
    expect(select("learner-note-phase").disabled).toBe(true);
    expect(await submit()).toMatchObject({ themeId: null, contentId: null });
  });
});
