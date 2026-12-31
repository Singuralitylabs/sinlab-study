/**
 * @vitest-environment happy-dom
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AnnouncementForm } from "@/app/(authenticated)/manage/(students)/announcements/AnnouncementForm";
import type { Announcement } from "@/app/types";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("next/image", () => ({
  default: ({ src, alt }: { src: string; alt?: string }) =>
    createElement("img", { src, alt: alt ?? "" }),
}));

const KEY = "announcements/11111111-2222-3333-4444-555555555555.png";
const IMAGE_URL = `/storage/v1/object/public/content-images/${KEY}`;
const MARKDOWN = `![画像]({{SUPABASE_STORAGE_URL}}/content-images/${KEY})`;

const saved = {
  id: 3,
  title: "新講座の公開",
  body: "本文です。",
  image_url: IMAGE_URL,
  target_statuses: ["active", "trial"],
  target_membership_types: null,
  send_email: false,
  published_at: null,
  email_sent_at: null,
} as Announcement;

let container: HTMLDivElement;
let root: Root;
let finishUpload: (response: Response) => void;
const fetchMock = vi.fn();

const uploaded = () =>
  Response.json({
    markdownPath: `{{SUPABASE_STORAGE_URL}}/content-images/${KEY}`,
    imageUrl: IMAGE_URL,
  });
const button = (text: string) =>
  [...container.querySelectorAll("button")].find((b) =>
    b.textContent?.includes(text)
  ) as HTMLButtonElement;
const textarea = () => container.querySelector("textarea") as HTMLTextAreaElement;

async function render(props: Parameters<typeof AnnouncementForm>[0]) {
  await act(async () => root.render(createElement(AnnouncementForm, props)));
}

async function choose(label: string, file = new File(["png"], "a.png", { type: "image/png" })) {
  const input = container.querySelector(`input[aria-label="${label}"]`) as HTMLInputElement;
  Object.defineProperty(input, "files", {
    configurable: true,
    value: [file],
  });
  await act(async () => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

async function type(value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
      textarea(),
      value
    );
    textarea().dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://proj.supabase.co");
  fetchMock.mockReset().mockImplementation(
    () =>
      new Promise<Response>((resolve) => {
        finishUpload = resolve;
      })
  );
  vi.stubGlobal("fetch", fetchMock);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("AnnouncementForm の画像", () => {
  it("アップロード中に入力した文章を残したまま、カーソル位置に画像を入れる", async () => {
    await render({ mode: "edit", initialData: saved });
    await act(async () => textarea().focus());
    await choose("本文に画像を挿入");
    await type("前後");
    textarea().setSelectionRange(1, 1);
    await act(async () => finishUpload(uploaded()));

    expect(textarea().value).toBe(`前${MARKDOWN}後`);
  });

  it("本文に触れていなければ末尾に入れる", async () => {
    await render({ mode: "edit", initialData: saved });
    await choose("本文に画像を挿入");
    await act(async () => finishUpload(uploaded()));

    expect(textarea().value).toBe(`本文です。\n\n${MARKDOWN}`);
  });

  it("アップロードが終わるまで保存できず、失敗したら理由を出す", async () => {
    await render({ mode: "edit", initialData: saved });
    expect(button("更新").disabled).toBe(false);
    await choose("本文に画像を挿入");
    expect(button("更新").disabled).toBe(true);
    await act(async () =>
      finishUpload(Response.json({ error: "アップロードに失敗しました" }, { status: 500 }))
    );

    expect(button("更新").disabled).toBe(false);
    expect(container.querySelector("[role=alert]")?.textContent).toContain("アップロードに失敗");
    expect(textarea().value).toBe("本文です。");
  });

  it("大きすぎる画像は送らずに、上限を伝える", async () => {
    await render({ mode: "edit", initialData: saved });
    await choose(
      "本文に画像を挿入",
      new File([new Uint8Array(4 * 1024 * 1024 + 1)], "a.gif", { type: "image/gif" })
    );

    expect(fetchMock).not.toHaveBeenCalled();
    expect(container.querySelector("[role=alert]")?.textContent).toContain("4MB以下");
    expect(button("更新").disabled).toBe(false);
  });

  it("見出し画像を選んで保存すると image_url を送り、外すと null を送る", async () => {
    await render({ mode: "edit", initialData: { ...saved, image_url: null } });
    await choose("見出し画像を選ぶ");
    await act(async () => finishUpload(uploaded()));
    const submit = async () => {
      await act(async () => {
        container
          .querySelector("form")
          ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });
      const sent = JSON.parse(fetchMock.mock.calls.at(-1)?.[1].body);
      await act(async () => finishUpload(Response.json({ error: "x" }, { status: 500 })));
      return sent;
    };
    expect((await submit()).image_url).toBe(IMAGE_URL);

    await act(async () => button("見出し画像を外す").click());
    expect((await submit()).image_url).toBeNull();
  });

  it("プレビューは保存前の内容を、受講者の画面と同じ URL の画像で表示する", async () => {
    await render({ mode: "edit", initialData: { ...saved, body: `説明\n\n${MARKDOWN}` } });
    await act(async () => button("プレビュー").click());

    const preview = container.querySelector('section[aria-label="プレビュー"]');
    expect(preview?.textContent).toContain("新講座の公開");
    const sources = [...(preview?.querySelectorAll("img") ?? [])].map((img) => img.src);
    // List card, header image, image in the body.
    expect(sources).toEqual(Array(3).fill(`https://proj.supabase.co${IMAGE_URL}`));
  });
});
