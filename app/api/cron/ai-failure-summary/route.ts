import { type NextRequest, NextResponse } from "next/server";
import { isAuthorizedCronRequest } from "@/app/services/auth/cron-auth";
import { runAiFailureDailySummary } from "@/app/services/notifications/ai-failure-alert";

/** Two counts, one claim and one Slack post (SLACK_WEBHOOK_TIMEOUT_MS = 5s). */
export const maxDuration = 30;

/**
 * Daily Slack summary of failed AI reviews and chats (#615). Vercel Cron (vercel.json, daily in the
 * 23:00 UTC hour = 08:00 JST hour on Hobby) calls it with `Authorization: Bearer <CRON_SECRET>`. /api is outside the proxy,
 * so the CRON_SECRET check here is the only guard (unset/mismatch -> 401). Separate from
 * email-digest so its time budget and the email sending switch stay untouched.
 */
export async function GET(request: NextRequest) {
  if (!isAuthorizedCronRequest(request.headers.get("authorization"))) {
    return NextResponse.json({ error: "認証に失敗しました" }, { status: 401 });
  }

  const result = await runAiFailureDailySummary();
  return NextResponse.json(result, { status: result.status === "failed" ? 500 : 200 });
}
