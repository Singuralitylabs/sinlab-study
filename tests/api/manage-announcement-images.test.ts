import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/app/services/auth/server-auth");
vi.mock("@/app/services/api/supabase-server");

import { POST } from "@/app/api/manage/announcements/images/route";
import { isAnnouncementImageUrl } from "@/app/lib/content-image-key";
import { createAdminSupabaseClient } from "@/app/services/api/supabase-server";
import { getServerAuth } from "@/app/services/auth/server-auth";

const upload = vi.fn();
const from = vi.fn(() => ({ upload }));

const png = () => new File(["png"], "a.png", { type: "image/png" });

function request(file: File | null) {
  const formData = new FormData();
  if (file) formData.append("file", file);
  return new Request("http://localhost/api/manage/announcements/images", {
    method: "POST",
    body: formData,
  }) as never;
}

function auth(overrides: Record<string, unknown> = {}) {
  vi.mocked(getServerAuth).mockResolvedValue({
    user: { id: "auth-uuid" },
    userId: 5,
    userStatus: "active",
    userRole: "maintainer",
    ...overrides,
  } as never);
}

beforeEach(() => {
  vi.clearAllMocks();
  auth();
  upload.mockResolvedValue({ error: null });
  vi.mocked(createAdminSupabaseClient).mockResolvedValue({ storage: { from } } as never);
});

describe("POST /api/manage/announcements/images", () => {
  it.each([
    ["未認証", { user: null, userId: null, userStatus: null, userRole: null }, 401],
    ["却下ユーザー", { userStatus: "rejected" }, 403],
    ["member", { userRole: "member" }, 403],
  ])("%s はアップロードできない", async (_label, overrides, status) => {
    auth(overrides);
    expect((await POST(request(png()))).status).toBe(status);
    expect(upload).not.toHaveBeenCalled();
  });

  it.each([
    ["ファイルなし", null],
    ["対応していない形式", new File(["x"], "a.svg", { type: "image/svg+xml" })],
    ["5MB 超", new File([new Uint8Array(5 * 1024 * 1024 + 1)], "a.png", { type: "image/png" })],
  ])("%s は 400", async (_label, file) => {
    expect((await POST(request(file))).status).toBe(400);
    expect(upload).not.toHaveBeenCalled();
  });

  it("お知らせの保存前でも使え、本文用の参照と、保存できる見出し画像のパスを返す", async () => {
    const res = await POST(request(png()));
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(from).toHaveBeenCalledWith("content-images");
    expect(data.markdownPath).toMatch(
      /^\{\{SUPABASE_STORAGE_URL\}\}\/content-images\/announcements\/[0-9a-f-]{36}\.png$/
    );
    expect(isAnnouncementImageUrl(data.imageUrl)).toBe(true);
  });

  it("保存に失敗したら 500", async () => {
    upload.mockResolvedValue({ error: { message: "x" } });
    expect((await POST(request(png()))).status).toBe(500);
  });
});
