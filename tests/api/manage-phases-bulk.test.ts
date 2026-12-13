import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/app/services/auth/server-auth");
vi.mock("@/app/services/api/admin-server");

import { PATCH } from "@/app/api/manage/phases/bulk/route";
import { bulkUpdatePhasesPublished } from "@/app/services/api/admin-server";
import { getServerAuth } from "@/app/services/auth/server-auth";

const maintainerAuth = {
  user: { id: "auth-uuid-maintainer" },
  userId: 1,
  userStatus: "active",
  userRole: "maintainer",
};

const request = (body: unknown) =>
  new Request("http://localhost/api/manage/phases/bulk", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getServerAuth).mockResolvedValue(maintainerAuth as never);
  vi.mocked(bulkUpdatePhasesPublished).mockResolvedValue({ error: null, updated: 2 });
});

describe("PATCH /api/manage/phases/bulk - 認可", () => {
  it("未認証は401で、更新処理を呼ばない", async () => {
    vi.mocked(getServerAuth).mockResolvedValue({
      user: null,
      userId: null,
      userStatus: null,
      userRole: null,
    } as never);

    const res = await PATCH(request({ ids: [1], action: "publish" }));

    expect(res.status).toBe(401);
    expect(bulkUpdatePhasesPublished).not.toHaveBeenCalled();
  });

  it("rejectedユーザーは403で、更新処理を呼ばない", async () => {
    vi.mocked(getServerAuth).mockResolvedValue({
      ...maintainerAuth,
      userStatus: "rejected",
    } as never);

    const res = await PATCH(request({ ids: [1], action: "publish" }));

    expect(res.status).toBe(403);
    expect(bulkUpdatePhasesPublished).not.toHaveBeenCalled();
  });

  it("コンテンツ管理権限のないロール（member）は403で、更新処理を呼ばない", async () => {
    vi.mocked(getServerAuth).mockResolvedValue({
      ...maintainerAuth,
      userRole: "member",
    } as never);

    const res = await PATCH(request({ ids: [1], action: "publish" }));

    expect(res.status).toBe(403);
    expect(bulkUpdatePhasesPublished).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/manage/phases/bulk - バリデーション", () => {
  it("不正なJSONは400", async () => {
    const res = await PATCH(
      new Request("http://localhost/api/manage/phases/bulk", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: "{invalid-json",
      })
    );

    expect(res.status).toBe(400);
    expect(bulkUpdatePhasesPublished).not.toHaveBeenCalled();
  });

  it.each([
    ["idsが空", { ids: [], action: "publish" }],
    ["idsに不正な値", { ids: [1, 0], action: "publish" }],
    ["idsが101件", { ids: Array.from({ length: 101 }, (_, i) => i + 1), action: "publish" }],
    ["コンテンツ用のdeleteは受け付けない", { ids: [1], action: "delete" }],
    ["actionなし", { ids: [1] }],
  ])("%s は400", async (_label, body) => {
    const res = await PATCH(request(body));

    expect(res.status).toBe(400);
    expect(bulkUpdatePhasesPublished).not.toHaveBeenCalled();
  });

  it("idsがちょうど100件なら許可される", async () => {
    const ids = Array.from({ length: 100 }, (_, i) => i + 1);

    const res = await PATCH(request({ ids, action: "unpublish" }));

    expect(res.status).toBe(200);
    expect(bulkUpdatePhasesPublished).toHaveBeenCalledWith(ids, false);
  });
});

describe("PATCH /api/manage/phases/bulk - 更新", () => {
  it.each([
    ["publish", true],
    ["unpublish", false],
  ] as const)("%s は is_published=%s で更新し、件数を返す", async (action, expected) => {
    const res = await PATCH(request({ ids: [3, 4], action }));

    expect(res.status).toBe(200);
    expect(bulkUpdatePhasesPublished).toHaveBeenCalledWith([3, 4], expected);
    await expect(res.json()).resolves.toEqual({ success: true, updated: 2 });
  });

  it("DB更新に失敗したら500", async () => {
    vi.mocked(bulkUpdatePhasesPublished).mockResolvedValue({
      error: { message: "boom" } as never,
      updated: 0,
    });

    const res = await PATCH(request({ ids: [1], action: "publish" }));

    expect(res.status).toBe(500);
  });
});
