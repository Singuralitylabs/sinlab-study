/**
 * @vitest-environment happy-dom
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/app/components/HtmlPreviewNoSSR", () => ({
  HtmlPreviewNoSSR: () => createElement("div", null, "preview-host"),
}));

import { ExerciseAnswerComparison } from "@/app/components/ExerciseAnswerComparison";

const previewSource = {
  submissionFileSlots: null,
  starterFiles: null,
  codeLanguage: "javascript",
  showPreview: false,
  showConsole: false,
};

describe("ExerciseAnswerComparison の開け閉め", () => {
  let container: HTMLDivElement;
  let root: Root;

  const setWide = (matches: boolean) => {
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      configurable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches,
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    });
  };

  const render = async () => {
    await act(async () => {
      root.render(
        createElement(ExerciseAnswerComparison, {
          files: [{ filename: "main.js", language: "javascript", content: "console.log(1)" }],
          url: null,
          previewSource,
          referenceAnswer: "【main.js】\nconsole.log(2)",
        })
      );
    });
  };

  const openButtons = () =>
    Array.from(container.querySelectorAll<HTMLButtonElement>("button[aria-expanded='false']"));
  const closeButton = () =>
    container.querySelector<HTMLButtonElement>("button[aria-label='模範回答を閉じる']");
  const click = async (button: HTMLButtonElement | null) => {
    await act(async () => {
      button?.click();
    });
  };

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
  });

  it("広い画面で見出しのボタンを押すと左右表示で開き、閉じると同じボタンに戻る", async () => {
    setWide(true);
    await render();
    const [headingButton] = openButtons();
    await click(headingButton);

    expect(container.querySelector("[aria-label='提出内容と模範回答の比較']")).not.toBeNull();
    expect(openButtons()).toHaveLength(0);
    expect(document.activeElement).toBe(closeButton());

    await click(closeButton());
    expect(container.querySelector("[aria-label='提出内容と模範回答の比較']")).toBeNull();
    expect(openButtons()).toHaveLength(2);
    expect(document.activeElement).toBe(openButtons()[0]);
  });

  it("広い画面で下のボタンを押して開き、閉じると下のボタンに戻る", async () => {
    setWide(true);
    await render();
    await click(openButtons()[1]);
    expect(container.querySelector("[aria-label='提出内容と模範回答の比較']")).not.toBeNull();

    await click(closeButton());
    expect(document.activeElement).toBe(openButtons()[1]);
  });

  it("狭い画面では提出内容の下に開き、閉じるボタンで閉じる", async () => {
    setWide(false);
    await render();
    const panel = () =>
      container.querySelector<HTMLElement>("section[aria-label='模範回答']") as HTMLElement;
    expect(panel().hidden).toBe(true);

    await click(openButtons()[1]);
    expect(panel().hidden).toBe(false);
    expect(container.querySelector("[aria-label='提出内容と模範回答の比較']")).toBeNull();
    expect(container.textContent).not.toContain("おすすめです");
    expect(document.activeElement).toBe(closeButton());

    await click(closeButton());
    expect(panel().hidden).toBe(true);
    expect(document.activeElement).toBe(openButtons()[1]);
  });
});
