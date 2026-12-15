import type { GeminiFailureKind } from "@/app/services/api/gemini";

export type AiFeature = "ai_review" | "ai_chat";

export type GeminiKeyType = "member" | "trial";

/** GeminiFailureKind plus the route-side case where no key is configured at all. */
export type AiAlertKind = GeminiFailureKind | "api_key_missing";

export const AI_FEATURE_LABELS: Record<AiFeature, string> = {
  ai_review: "AIレビュー",
  ai_chat: "シンラビに相談",
};

export const GEMINI_KEY_TYPE_LABELS: Record<GeminiKeyType, string> = {
  member: "会員用（GEMINI_API_KEY）",
  trial: "お試し用（GEMINI_API_KEY_TRIAL）",
};

/**
 * Only kinds an operator has to fix. Congestion, timeouts and a malformed model answer recover on
 * their own and show up in the daily summary instead; alerting on them would bury the real ones.
 */
export const AI_ALERT_KIND_INFO: Partial<Record<AiAlertKind, { label: string; action: string }>> = {
  api_key_missing: {
    label: "APIキーが設定されていません",
    action:
      "Vercel の環境変数 GEMINI_API_KEY（お試し用は GEMINI_API_KEY_TRIAL）を設定してください。",
  },
  api_key_invalid: {
    label: "APIキーが無効です",
    action: "Google AI Studio でキーを確かめ、Vercel の環境変数を更新してください。",
  },
  permission_or_billing: {
    label: "権限または支払いのエラーです（402 / 403）",
    action: "Google AI Studio で、前払いの残高・支払い状況・キーの権限を確かめてください。",
  },
  quota_exceeded: {
    label: "利用上限に達しています（リトライしても 429）",
    action:
      "Google AI Studio で、利用上限（1分あたり・1日あたり・支出の上限）を確かめてください。混雑が続いているだけのこともあります。",
  },
  model_not_found: {
    label: "モデルが見つかりません（404）",
    action:
      "モデルが廃止された可能性があります。app/constants/gemini.ts のモデル名を更新してください。",
  },
  bad_request: {
    label: "リクエストが不正です（400）",
    action: "プロンプトやパラメータの不具合の可能性があります。サーバーログを確かめてください。",
  },
};

/**
 * The same feature × kind × key alerts at most once per window; failures in between are counted
 * and reported with the next alert. An hour keeps an overnight outage to a handful of messages.
 */
export const AI_FAILURE_ALERT_INTERVAL_SECONDS = 60 * 60;

/**
 * The daily summary key's window. Shorter than a day so the next morning's run is never blocked,
 * longer than any retry of the same cron run.
 */
export const AI_FAILURE_SUMMARY_INTERVAL_SECONDS = 12 * 60 * 60;

export const AI_FAILURE_SUMMARY_ALERT_KEY = "ai_failure_daily_summary";

/**
 * error_message that admin_reopen_ai_review() writes when it turns a completed review back into
 * `failed` (20261024000000_ai_review_admin_reset.sql). Such a row is a re-review permit, not a
 * Gemini failure, so the daily summary must not count it. Keep in sync with that SQL.
 */
export const AI_REVIEW_REOPENED_ERROR_MESSAGE = "管理者が再レビューを許可しました";
