import type { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createMockSupabaseClient } from "@/tests/helpers/supabase-mock";

vi.mock("@/app/services/auth/server-auth");
vi.mock("@/app/services/api/learning-server");
vi.mock("@/app/services/api/supabase-server");

import { NextRequest as NextRequestClass } from "next/server";
import { GET } from "@/app/api/review-list/detail/route";
import {
  fetchExerciseReferenceAnswer,
  fetchUserProgressByContentId,
  fetchVisibleContentForReviewList,
} from "@/app/services/api/learning-server";
import { createServerSupabaseClient } from "@/app/services/api/supabase-server";
import { getServerAuth } from "@/app/services/auth/server-auth";

const memberAuth = {
  user: { id: "auth-uuid-member" },
  userId: 2,
  userStatus: "active",
  userRole: "member",
};

const exercise = {
  id: 10,
  content_type: "exercise" as const,
  text_content: null,
  exercise_instructions: "## 課題\nボタンを作ってください",
  code_language: "javascript",
};

const flaggedReview = {
  review_json: {
    requirements: [
      { key: "r1", name: "ボタンを表示する", status: "unmet", comment: "ボタンがありません" },
      { key: "r2", name: "色", status: "met", comment: "OK" },
    ],
    code_quality: { level: "good", comment: "" },
    suggestions: [],
    advice: "",
  },
  submission: {
    user_id: 2,
    content_id: 10,
    submission_type: "code",
    code_content: "console.log(1);",
    code_files: null,
    url: null,
  },
};

function request(query: string): NextRequest {
  return new NextRequestClass(`http://localhost/api/review-list/detail?${query}`);
}

function mockClient(
  tableResults: NonNullable<Parameters<typeof createMockSupabaseClient>[0]>["tableResults"]
) {
  const client = createMockSupabaseClient({ tableResults });
  vi.mocked(createServerSupabaseClient).mockResolvedValue(client as never);
  return client;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.mocked(getServerAuth).mockResolvedValue(memberAuth as never);
  vi.mocked(fetchVisibleContentForReviewList).mockResolvedValue(exercise);
  vi.mocked(fetchExerciseReferenceAnswer).mockResolvedValue({ data: "<button>", error: null });
  vi.mocked(fetchUserProgressByContentId).mockResolvedValue({
    isCompleted: false,
    retryStartedAt: null,
    error: null,
  });
});

describe("GET /api/review-list/detail - 認可", () => {
  it("未認証は401", async () => {
    vi.mocked(getServerAuth).mockResolvedValue({
      user: null,
      userId: null,
      userStatus: null,
      userRole: null,
    } as never);
    const res = await GET(request("contentId=10"));
    expect(res.status).toBe(401);
    expect(createServerSupabaseClient).not.toHaveBeenCalled();
  });

  it("ロールが無いユーザーは403（復習リストのページと同じ条件）", async () => {
    vi.mocked(getServerAuth).mockResolvedValue({ ...memberAuth, userRole: null } as never);
    const res = await GET(request("contentId=10"));
    expect(res.status).toBe(403);
    expect(createServerSupabaseClient).not.toHaveBeenCalled();
  });

  it("管理者・メンテナーも自分の復習リストを開ける", async () => {
    mockClient({});
    for (const userRole of ["admin", "maintainer"]) {
      vi.mocked(getServerAuth).mockResolvedValue({ ...memberAuth, userRole } as never);
      const res = await GET(request("contentId=10"));
      expect(res.status).toBe(200);
    }
  });

  it("見られないコンテンツは403で、中身も模範回答も取りに行かない", async () => {
    const client = mockClient({});
    vi.mocked(fetchVisibleContentForReviewList).mockResolvedValue(null);
    const res = await GET(request("contentId=10&reviewId=5&key=r1"));
    expect(res.status).toBe(403);
    expect(client.from).not.toHaveBeenCalled();
    expect(fetchExerciseReferenceAnswer).not.toHaveBeenCalled();
  });

  it("contentId が無い・不正なら400。reviewId だけ・key だけも400", async () => {
    mockClient({});
    for (const query of [
      "",
      "contentId=abc",
      "contentId=0",
      "contentId=10&reviewId=5",
      "contentId=10&key=r1",
    ]) {
      const res = await GET(request(query));
      expect(res.status).toBe(400);
    }
  });
});

describe("GET /api/review-list/detail - 中身", () => {
  it("AIレビューの指摘: 課題文・本人の提出・模範回答を返す。提出は本人と対象コンテンツで絞る", async () => {
    const client = mockClient({
      ai_reviews: { data: flaggedReview, error: null },
      submissions: { data: { submitted_at: "2026-07-01T00:00:00Z" }, error: null },
    });
    const res = await GET(request("contentId=10&reviewId=5&key=r1"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({
      contentType: "exercise",
      body: exercise.exercise_instructions,
      flagged: {
        requirementName: "ボタンを表示する",
        status: "unmet",
        comment: "ボタンがありません",
        submission: {
          type: "code",
          files: [{ filename: "", language: "javascript", content: "console.log(1);" }],
        },
      },
      referenceAnswer: "<button>",
      referenceAnswerHiddenForRetry: false,
    });
    const reviewQuery = client.from.mock.results[
      client.from.mock.calls.findIndex(([table]) => table === "ai_reviews")
    ].value as { eq: ReturnType<typeof vi.fn> };
    expect(reviewQuery.eq).toHaveBeenCalledWith("id", 5);
    expect(reviewQuery.eq).toHaveBeenCalledWith("status", "completed");
    expect(reviewQuery.eq).toHaveBeenCalledWith("submission.user_id", 2);
    expect(reviewQuery.eq).toHaveBeenCalledWith("submission.content_id", 10);
    expect(res.headers.get("Cache-Control")).toContain("no-store");
  });

  it("他人のレビュー（本人で絞ると0行）なら提出を出さない", async () => {
    mockClient({
      ai_reviews: { data: null, error: null },
      submissions: { data: null, error: null },
    });
    const body = await (await GET(request("contentId=10&reviewId=99&key=r1"))).json();
    expect(body.flagged).toBeNull();
  });

  it("URL 提出は URL を返す", async () => {
    mockClient({
      ai_reviews: {
        data: {
          ...flaggedReview,
          submission: {
            ...flaggedReview.submission,
            submission_type: "url",
            code_content: null,
            url: "https://example.com/app",
          },
        },
        error: null,
      },
      submissions: { data: { submitted_at: "2026-07-01T00:00:00Z" }, error: null },
    });
    const body = await (await GET(request("contentId=10&reviewId=5&key=r1"))).json();
    expect(body.flagged.submission).toEqual({ type: "url", url: "https://example.com/app" });
  });

  it("模範回答は RPC が返したときだけ出す", async () => {
    mockClient({
      ai_reviews: { data: flaggedReview, error: null },
      submissions: { data: { submitted_at: "2026-07-01T00:00:00Z" }, error: null },
    });
    vi.mocked(fetchExerciseReferenceAnswer).mockResolvedValue({ data: null, error: null });
    const body = await (await GET(request("contentId=10&reviewId=5&key=r1"))).json();
    expect(body.referenceAnswer).toBeNull();
    expect(body.referenceAnswerHiddenForRetry).toBe(false);
  });

  it("再挑戦中は、コンテンツ画面と同じく模範回答を出さない", async () => {
    mockClient({
      ai_reviews: { data: flaggedReview, error: null },
      submissions: { data: { submitted_at: "2026-07-01T00:00:00Z" }, error: null },
    });
    vi.mocked(fetchUserProgressByContentId).mockResolvedValue({
      isCompleted: false,
      retryStartedAt: "2026-07-02T00:00:00Z",
      error: null,
    });
    const body = await (await GET(request("contentId=10&reviewId=5&key=r1"))).json();
    expect(body.referenceAnswer).toBeNull();
    expect(body.referenceAnswerHiddenForRetry).toBe(true);
  });

  it("メモから開いた演習は課題文だけ。提出も模範回答も取りに行かない", async () => {
    const client = mockClient({});
    const body = await (await GET(request("contentId=10"))).json();
    expect(body).toMatchObject({
      body: exercise.exercise_instructions,
      flagged: null,
      referenceAnswer: null,
    });
    expect(client.from).not.toHaveBeenCalled();
    expect(fetchExerciseReferenceAnswer).not.toHaveBeenCalled();
  });

  it("記事は本文を返し、Storage の置き換えをする", async () => {
    mockClient({});
    vi.mocked(fetchVisibleContentForReviewList).mockResolvedValue({
      ...exercise,
      content_type: "text",
      text_content: "![図]({{SUPABASE_STORAGE_URL}}/content-images/content-10/a.png)",
      exercise_instructions: null,
    });
    const body = await (await GET(request("contentId=10"))).json();
    expect(body.contentType).toBe("text");
    expect(body.body).not.toContain("{{SUPABASE_STORAGE_URL}}");
    expect(body.body).toContain("/storage/v1/object/public/content-images/content-10/a.png");
  });

  it("動画・クイズは本文を返さない", async () => {
    mockClient({});
    for (const contentType of ["video", "quiz"] as const) {
      vi.mocked(fetchVisibleContentForReviewList).mockResolvedValue({
        ...exercise,
        content_type: contentType,
        text_content: "x",
        exercise_instructions: "x",
      });
      const body = await (await GET(request("contentId=10"))).json();
      expect(body.body).toBeNull();
    }
  });
});
