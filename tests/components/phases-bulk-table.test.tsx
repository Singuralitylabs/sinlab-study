/**
 * @vitest-environment happy-dom
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type PhaseBulkGroup,
  PhasesBulkTable,
} from "@/app/(authenticated)/manage/(content)/contents/bulk/phases/PhasesBulkTable";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh }),
}));

const phase = (id: number, name: string, isPublished: boolean, published: number) => ({
  id,
  name,
  displayOrder: id,
  isPublished,
  isAppendix: false,
  contentCount: 3,
  publishedContentCount: published,
});

const groups: PhaseBulkGroup[] = [
  {
    key: "1",
    label: "テーマA",
    themePublished: true,
    themeComingSoon: false,
    phases: [phase(1, "公開中の回", true, 2), phase(2, "準備済みの回", false, 3)],
  },
  {
    key: "2",
    label: "テーマB",
    themePublished: false,
    themeComingSoon: false,
    phases: [phase(3, "空の回", false, 0)],
  },
  {
    key: "3",
    label: "テーマC",
    themePublished: false,
    themeComingSoon: true,
    phases: [phase(4, "予告中の回", true, 1)],
  },
];

describe("PhasesBulkTable", () => {
  let container: HTMLDivElement;
  let root: Root;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    refresh.mockClear();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    fetchMock = vi.fn(
      async () => new Response(JSON.stringify({ success: true, updated: 1 }), { status: 200 })
    );
    vi.stubGlobal("fetch", fetchMock);
    await act(async () => root.render(<PhasesBulkTable groups={groups} />));
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  const click = async (el: Element | null | undefined) => {
    expect(el).toBeTruthy();
    await act(async () => {
      (el as HTMLElement).click();
    });
  };
  const checkbox = (label: string) => document.querySelector(`[aria-label="${label}"]`);
  const button = (text: string) =>
    [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === text);
  const sentBody = () => JSON.parse(String(fetchMock.mock.calls[0][1]?.body));

  it("公開中のフェーズを非公開にするときは、確認を出してから送る", async () => {
    await click(checkbox("公開中の回を選択"));
    await click(button("非公開"));

    expect(fetchMock).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("1件のフェーズを非公開にしますか？");
    expect(document.body.textContent).toContain("公開中のコンテンツ2件");
    expect(document.body.textContent).not.toContain("非公開にしても名前と説明が");

    await click(button("非公開にする"));
    expect(sentBody()).toEqual({ ids: [1], action: "unpublish" });
    expect(refresh).toHaveBeenCalled();
  });

  it("中に公開中のコンテンツがあるフェーズの公開は、確認なしで送る", async () => {
    await click(checkbox("準備済みの回を選択"));
    await click(button("公開"));

    expect(sentBody()).toEqual({ ids: [2], action: "publish" });
  });

  it("公開中のコンテンツが0件のフェーズを公開するときは、確認を出す", async () => {
    await click(checkbox("テーマBを全選択"));
    await click(button("公開"));

    expect(fetchMock).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("空のフェーズとして表示されます");

    await click(button("公開する"));
    expect(sentBody()).toEqual({ ids: [3], action: "publish" });
  });

  it("非公開のテーマは見出しで知らせる", () => {
    expect(document.body.textContent).toContain("テーマ非公開");
  });

  it("準備中テーマのフェーズは、非公開でも名前と説明が見えることを知らせる (#678)", async () => {
    expect(document.body.textContent).toContain("テーマ準備中（非公開のフェーズも");

    await click(checkbox("予告中の回を選択"));
    await click(button("非公開"));

    expect(document.body.textContent).toContain("非公開にしても名前と説明が受講生に見えます");
  });
});
