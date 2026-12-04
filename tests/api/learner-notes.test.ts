import { beforeEach, describe, expect, it, vi } from "vitest";
import { createMockSupabaseClient } from "@/tests/helpers/supabase-mock";

vi.mock("@/app/services/auth/server-auth");
vi.mock("@/app/services/api/supabase-server");
vi.mock("@/app/services/api/review-list-server", () => ({
  fetchReviewListContentOrder: vi.fn(),
}));

import { DELETE, PATCH, POST } from "@/app/api/learner-notes/route";
import { LEARNER_NOTES_MAX_PER_USER } from "@/app/constants/review-list";
import { fetchReviewListContentOrder } from "@/app/services/api/review-list-server";
import { createServerSupabaseClient } from "@/app/services/api/supabase-server";
import { getServerAuth } from "@/app/services/auth/server-auth";

const memberAuth = {
  user: { id: "auth-uuid-member" },
  userId: 2,
  userStatus: "trial",
  userRole: "member",
};

const request = (method: string, body: unknown) =>
  new Request("http://localhost/api/learner-notes", {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

const saved = {
  id: 5,
  theme_id: 1,
  content_id: 10,
  title: "タイトル",
  body: "本文",
  created_at: "x",
  updated_at: "x",
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.mocked(getServerAuth).mockResolvedValue(memberAuth as never);
  vi.mocked(fetchReviewListContentOrder).mockResolvedValue({
    metas: new Map([
      [
        10,
        {
          contentId: 10,
          title: "c",
          contentType: "text",
          themeId: 1,
          themeName: "t",
          phaseId: 1,
          phaseName: "p",
          href: "/learn/1/1/10",
        },
      ],
    ]),
    order: new Map([[10, 0]]),
    error: null,
  });
});

const okClient = () =>
  createMockSupabaseClient({
    tableResults: {
      learner_notes: [
        { data: null, error: null, count: 0 },
        { data: saved, error: null },
      ],
    },
  });

describe("POST /api/learner-notes", () => {
  it("コンテンツ・テーマ全体・その他を本人の user_id で保存する", async () => {
    for (const target of [
      { themeId: 1, contentId: 10 },
      { themeId: 1, contentId: null },
      { themeId: null, contentId: null },
    ]) {
      const client = okClient();
      vi.mocked(createServerSupabaseClient).mockResolvedValue(client as never);
      const res = await POST(request("POST", { ...target, title: " タイトル ", body: "本文" }));
      expect(res.status).toBe(200);
      expect(client.from.mock.results[1].value.insert).toHaveBeenCalledWith({
        user_id: 2,
        theme_id: target.themeId,
        content_id: target.contentId,
        title: "タイトル",
        body: "本文",
      });
    }
  });

  it("見られないテーマ・コンテンツや、テーマの違うコンテンツは 403", async () => {
    vi.mocked(createServerSupabaseClient).mockResolvedValue(okClient() as never);
    for (const target of [
      { themeId: 9, contentId: null },
      { themeId: 1, contentId: 99 },
      { themeId: 2, contentId: 10 },
    ]) {
      const res = await POST(request("POST", { ...target, title: "t", body: "" }));
      expect(res.status).toBe(403);
    }
  });

  it("タイトルが空、またはテーマなしでコンテンツだけ指定は 400", async () => {
    expect(
      (await POST(request("POST", { themeId: 1, contentId: null, title: "  ", body: "" }))).status
    ).toBe(400);
    expect(
      (await POST(request("POST", { themeId: null, contentId: 10, title: "t", body: "" }))).status
    ).toBe(400);
  });

  it(`${LEARNER_NOTES_MAX_PER_USER} 件に達していたら 409`, async () => {
    const client = createMockSupabaseClient({
      tableResults: {
        learner_notes: { data: null, error: null, count: LEARNER_NOTES_MAX_PER_USER },
      },
    });
    vi.mocked(createServerSupabaseClient).mockResolvedValue(client as never);
    const res = await POST(
      request("POST", { themeId: null, contentId: null, title: "t", body: "" })
    );
    expect(res.status).toBe(409);
  });

  it("未ログインは 401", async () => {
    vi.mocked(getServerAuth).mockResolvedValue({ user: null, userId: null } as never);
    const res = await POST(
      request("POST", { themeId: null, contentId: null, title: "t", body: "" })
    );
    expect(res.status).toBe(401);
  });
});

describe("PATCH / DELETE /api/learner-notes", () => {
  it("本人の行だけを更新し、無ければ 404", async () => {
    const client = createMockSupabaseClient({
      tableResults: { learner_notes: { data: [saved], error: null } },
    });
    vi.mocked(createServerSupabaseClient).mockResolvedValue(client as never);
    const res = await PATCH(request("PATCH", { id: 5, title: "新", body: "" }));
    expect(res.status).toBe(200);
    const builder = client.from.mock.results[0].value;
    expect(builder.update).toHaveBeenCalledWith({ title: "新", body: "" });
    expect(builder.eq).toHaveBeenCalledWith("user_id", 2);

    vi.mocked(createServerSupabaseClient).mockResolvedValue(
      createMockSupabaseClient({
        tableResults: { learner_notes: { data: [], error: null } },
      }) as never
    );
    expect((await PATCH(request("PATCH", { id: 5, title: "新", body: "" }))).status).toBe(404);
  });

  it("削除は本人の行だけ。無ければ 404", async () => {
    const client = createMockSupabaseClient({
      tableResults: { learner_notes: { data: [{ id: 5 }], error: null } },
    });
    vi.mocked(createServerSupabaseClient).mockResolvedValue(client as never);
    expect((await DELETE(request("DELETE", { id: 5 }))).status).toBe(200);
    expect(client.from.mock.results[0].value.eq).toHaveBeenCalledWith("user_id", 2);

    vi.mocked(createServerSupabaseClient).mockResolvedValue(
      createMockSupabaseClient({
        tableResults: { learner_notes: { data: [], error: null } },
      }) as never
    );
    expect((await DELETE(request("DELETE", { id: 5 }))).status).toBe(404);
  });
});
