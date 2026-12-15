import { type NextRequest, NextResponse } from "next/server";
import { buildReviewListDetail } from "@/app/services/api/review-list-detail-server";
import { createServerSupabaseClient } from "@/app/services/api/supabase-server";
import { requireLearnerApi } from "@/app/services/auth/admin-guard";
import { isLearnerRole } from "@/app/services/auth/permissions";

function positiveInt(value: string | null): number | null {
  if (value === null || !/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

/**
 * What the review list opens in place (#624), fetched only when the learner opens an item.
 * Same gate as the list page (members only); visibility uses the content page's published
 * hierarchy check with the session client, so no service_role path is added.
 */
export async function GET(request: NextRequest) {
  try {
    const guard = await requireLearnerApi();
    if (guard.response) {
      return guard.response;
    }
    const { userId, userRole } = guard.auth;
    if (!isLearnerRole(userRole)) {
      return NextResponse.json({ error: "復習リストは受講生のみ使えます" }, { status: 403 });
    }

    const params = request.nextUrl.searchParams;
    const contentId = positiveInt(params.get("contentId"));
    const reviewIdParam = params.get("reviewId");
    const reviewId = positiveInt(reviewIdParam);
    const requirementKey = params.get("key");
    const itemRequested = reviewIdParam !== null || requirementKey !== null;
    if (contentId === null || (itemRequested && (reviewId === null || !requirementKey))) {
      return NextResponse.json({ error: "パラメータが不正です" }, { status: 400 });
    }

    const supabase = await createServerSupabaseClient();
    const detail = await buildReviewListDetail(
      supabase,
      userId,
      contentId,
      reviewId !== null && requirementKey ? { reviewId, requirementKey } : null
    );
    if (!detail) {
      return NextResponse.json({ error: "対象のコンテンツにアクセスできません" }, { status: 403 });
    }

    return NextResponse.json(detail, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    console.error("復習リストの詳細取得エラー:", error);
    return NextResponse.json({ error: "取得に失敗しました" }, { status: 500 });
  }
}
