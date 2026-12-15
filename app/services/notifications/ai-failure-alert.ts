import {
  AI_ALERT_KIND_INFO,
  AI_FAILURE_ALERT_INTERVAL_SECONDS,
  AI_FAILURE_SUMMARY_ALERT_KEY,
  AI_FAILURE_SUMMARY_INTERVAL_SECONDS,
  AI_FEATURE_LABELS,
  AI_REVIEW_REOPENED_ERROR_MESSAGE,
  type AiAlertKind,
  type AiFeature,
  GEMINI_KEY_TYPE_LABELS,
  type GeminiKeyType,
} from "@/app/constants/ai-failure-alert";
import { addDays, jstStartOfDayIso, toJstDateString } from "@/app/lib/email-digest";
import { createAdminSupabaseClient } from "@/app/services/api/supabase-server";
import {
  sendSlackAiFailureNotification,
  sendSlackAiFailureSummaryNotification,
} from "@/app/services/notifications/slack";

export function isAlertableAiFailure(kind: AiAlertKind): boolean {
  return AI_ALERT_KIND_INFO[kind] !== undefined;
}

/** Host only: the full URL adds nothing, and an unset value must not break the alert. */
export function resolveAlertEnvironment(): string {
  const appUrl = process.env.NEXT_PUBLIC_APP_URL;
  if (!appUrl) {
    return "不明（NEXT_PUBLIC_APP_URL 未設定）";
  }
  try {
    return new URL(appUrl).host;
  } catch {
    return "不明";
  }
}

type ClaimResult = { notify: boolean; suppressed: number | null };

/**
 * A failed check sends anyway (suppressed = null): losing the alert for a dead AI feature is worse
 * than a few duplicates while the DB is also failing.
 */
async function claimAlert(alertKey: string, intervalSeconds: number): Promise<ClaimResult> {
  try {
    const supabase = await createAdminSupabaseClient();
    const { data, error } = await supabase.rpc("claim_ops_alert", {
      p_alert_key: alertKey,
      p_interval_seconds: intervalSeconds,
    });
    const row = Array.isArray(data) ? data[0] : null;
    if (error || !row) {
      console.error("[AI失敗通知] 重複の確認に失敗しました:", error?.message ?? "no row");
      return { notify: true, suppressed: null };
    }
    return { notify: row.notify, suppressed: row.suppressed };
  } catch (error) {
    console.error(
      "[AI失敗通知] 重複の確認でエラーが発生しました:",
      error instanceof Error ? error.message : "unknown"
    );
    return { notify: true, suppressed: null };
  }
}

type AiFailureAlertParams = {
  feature: AiFeature;
  kind: AiAlertKind;
  keyType: GeminiKeyType;
  status?: number | null;
};

/**
 * Alerts operators when an AI feature fails for a reason they have to fix, at most once per
 * AI_FAILURE_ALERT_INTERVAL_SECONDS for the same feature × kind × key. Other kinds return without
 * touching the DB. Never throws: callers run it after the response, and the learner's result must
 * not depend on it.
 */
export async function notifyAiFailure(params: AiFailureAlertParams): Promise<void> {
  const info = AI_ALERT_KIND_INFO[params.kind];
  if (!info) {
    return;
  }
  try {
    const claim = await claimAlert(
      `ai_failure:${params.feature}:${params.kind}:${params.keyType}`,
      AI_FAILURE_ALERT_INTERVAL_SECONDS
    );
    if (!claim.notify) {
      return;
    }
    await sendSlackAiFailureNotification({
      featureLabel: AI_FEATURE_LABELS[params.feature],
      kindLabel: info.label,
      action: info.action,
      keyTypeLabel: GEMINI_KEY_TYPE_LABELS[params.keyType],
      status: params.status ?? null,
      suppressed: claim.suppressed,
      environment: resolveAlertEnvironment(),
    });
  } catch (error) {
    console.error(
      "[AI失敗通知] 通知でエラーが発生しました:",
      error instanceof Error ? error.message : "unknown"
    );
  }
}

export type AiFailureSummaryResult =
  | { status: "sent"; date: string; reviewFailures: number; chatFailures: number }
  | { status: "skipped"; reason: string }
  | { status: "failed" };

/**
 * Counts yesterday's (JST) failed AI review and chat rows and posts one Slack message when any
 * failed. A review retried on the same submission reuses its failed row, so a row counts once, by
 * the time of its last failure (updated_at). An admin's re-review permit also writes `failed`
 * and is left out.
 */
export async function runAiFailureDailySummary(
  now: Date = new Date()
): Promise<AiFailureSummaryResult> {
  const today = toJstDateString(now);
  const date = addDays(today, -1);
  const fromIso = jstStartOfDayIso(date);
  const toIso = jstStartOfDayIso(today);

  let reviewFailures: number;
  let chatFailures: number;
  try {
    const supabase = await createAdminSupabaseClient();
    const [reviews, chats] = await Promise.all([
      supabase
        .from("ai_reviews")
        .select("id", { count: "exact", head: true })
        .eq("status", "failed")
        .neq("error_message", AI_REVIEW_REOPENED_ERROR_MESSAGE)
        .gte("updated_at", fromIso)
        .lt("updated_at", toIso),
      supabase
        .from("ai_chat_usage")
        .select("id", { count: "exact", head: true })
        .eq("status", "failed")
        .gte("updated_at", fromIso)
        .lt("updated_at", toIso),
    ]);
    if (reviews.error || chats.error) {
      console.error(
        "[AI失敗の日次まとめ] 件数の取得に失敗しました:",
        reviews.error?.message ?? chats.error?.message
      );
      return { status: "failed" };
    }
    reviewFailures = reviews.count ?? 0;
    chatFailures = chats.count ?? 0;
  } catch (error) {
    console.error(
      "[AI失敗の日次まとめ] 件数の取得でエラーが発生しました:",
      error instanceof Error ? error.message : "unknown"
    );
    return { status: "failed" };
  }

  if (reviewFailures === 0 && chatFailures === 0) {
    return { status: "skipped", reason: "失敗はありませんでした" };
  }

  // Vercel may invoke a cron twice; the window lets only one of them post.
  const claim = await claimAlert(AI_FAILURE_SUMMARY_ALERT_KEY, AI_FAILURE_SUMMARY_INTERVAL_SECONDS);
  if (!claim.notify) {
    return { status: "skipped", reason: "送信済みです" };
  }

  await sendSlackAiFailureSummaryNotification({
    date,
    reviewFailures,
    chatFailures,
    environment: resolveAlertEnvironment(),
  });
  return { status: "sent", date, reviewFailures, chatFailures };
}
