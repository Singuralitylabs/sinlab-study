import {
  FEEDBACK_CATEGORY_LABELS,
  FEEDBACK_SLACK_BODY_PREVIEW_CHARS,
  type FeedbackCategory,
} from "@/app/constants/feedback";
import { SLACK_WEBHOOK_TIMEOUT_MS } from "@/app/constants/notifications";
import { formatDateTimeMinute } from "@/app/lib/format-date";

/**
 * Shared Slack webhook block sender. Skips when the URL is unset; failures (non-2xx, exceptions)
 * are swallowed and never propagate to the caller's main processing (approval request, Stripe
 * webhook, etc.).
 */
async function postSlackWebhook(
  body: { blocks: unknown[] },
  onSuccess?: () => void
): Promise<void> {
  const webhookUrl = process.env.SLACK_NOTIFICATION_WEBHOOK_URL;

  if (!webhookUrl) {
    console.warn("[Slack通知] SLACK_NOTIFICATION_WEBHOOK_URL が未設定のため通知をスキップしました");
    return;
  }

  try {
    const response = await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(SLACK_WEBHOOK_TIMEOUT_MS),
    });

    if (!response.ok) {
      console.error(`[Slack通知] Webhook POSTが失敗しました: status=${response.status}`);
      return;
    }

    onSuccess?.();
  } catch (error) {
    console.error("[Slack通知] Webhook POSTでエラーが発生しました:", error);
  }
}

type NewUserNotificationParams = {
  adminUsersUrl: string;
};

/**
 * Carries no name or email: the Slack channel is also read by non-admins, so identity is only
 * visible behind the admin login.
 */
export async function sendSlackNewUserNotification(
  params: NewUserNotificationParams
): Promise<void> {
  const registeredAt = formatDateTimeMinute(new Date());

  const body = {
    blocks: [
      {
        type: "header",
        text: {
          type: "plain_text",
          text: "🔔 新規ユーザーが承認を待っています",
          emoji: true,
        },
      },
      {
        type: "section",
        fields: [
          {
            type: "mrkdwn",
            text: "*登録日時*",
          },
          {
            type: "plain_text",
            text: `${registeredAt} (JST)`,
          },
        ],
      },
      {
        type: "actions",
        elements: [
          {
            type: "button",
            text: {
              type: "plain_text",
              text: "管理画面を開く",
              emoji: true,
            },
            url: params.adminUsersUrl,
            style: "primary",
          },
        ],
      },
    ],
  };

  await postSlackWebhook(body, () => {
    console.log("[Slack通知] 承認依頼通知を送信しました"); // allow-console
  });
}

type PaymentFailedNotificationParams = {
  userId: number;
  amountDue: number;
  invoiceId: string | null;
  livemode: boolean;
};

/**
 * Stripe dashboard page: needs a Stripe login, unlike the invoice's public hosted page, which shows
 * the customer's identity to anyone holding the link (this channel is read by non-admins).
 */
function buildStripeDashboardInvoiceUrl(invoiceId: string, livemode: boolean): string {
  return `https://dashboard.stripe.com/${livemode ? "" : "test/"}invoices/${invoiceId}`;
}

/**
 * Notifies operators only: the first payment failure does not demote the user and is left to
 * Smart Retries.
 */
export async function sendSlackPaymentFailedNotification(
  params: PaymentFailedNotificationParams
): Promise<void> {
  const body = {
    blocks: [
      {
        type: "header",
        text: {
          type: "plain_text",
          text: "⚠️ Stripeの支払いに失敗しました",
          emoji: true,
        },
      },
      {
        type: "section",
        fields: [
          {
            type: "mrkdwn",
            text: "*ユーザーID*",
          },
          {
            type: "plain_text",
            text: String(params.userId),
          },
          {
            type: "mrkdwn",
            text: "*請求額*",
          },
          {
            type: "plain_text",
            // JPY is a zero-decimal currency in Stripe, so amount_due is already yen
            // (multi-currency out of scope).
            text: `${params.amountDue.toLocaleString("ja-JP")}円`,
          },
        ],
      },
      ...(params.invoiceId
        ? [
            {
              type: "actions",
              elements: [
                {
                  type: "button",
                  text: {
                    type: "plain_text",
                    text: "Stripeで請求書を開く",
                    emoji: true,
                  },
                  url: buildStripeDashboardInvoiceUrl(params.invoiceId, params.livemode),
                },
              ],
            },
          ]
        : []),
    ],
  };

  await postSlackWebhook(body);
}

type CheckoutRecoveryNotificationParams = {
  userId: number | null;
  reason: string;
  sessionIds: string[];
};

/**
 * Notice for a Checkout of this app that cannot be reflected automatically: the Checkout API's
 * self-recovery gave up (the user keeps getting 409), or the webhook permanently refused a
 * completed session (the user may have paid yet stays on trial). Either needs manual handling, so
 * tell operators, not just the log.
 */
export async function sendSlackCheckoutRecoveryNotification(
  params: CheckoutRecoveryNotificationParams
): Promise<void> {
  const body = {
    blocks: [
      {
        type: "header",
        text: {
          type: "plain_text",
          text: "⚠️ 決済済みのCheckoutを自動で反映できませんでした",
          emoji: true,
        },
      },
      {
        type: "section",
        fields: [
          { type: "mrkdwn", text: "*ユーザーID*" },
          { type: "plain_text", text: params.userId === null ? "不明" : String(params.userId) },
          { type: "mrkdwn", text: "*理由*" },
          { type: "plain_text", text: params.reason },
          { type: "mrkdwn", text: "*Checkoutセッション*" },
          { type: "plain_text", text: params.sessionIds.join(", ") || "-" },
        ],
      },
    ],
  };

  await postSlackWebhook(body);
}

type FeedbackNotificationParams = {
  feedbackId: number;
  category: FeedbackCategory;
  body: string;
  pageUrl: string | null;
  /** Absolute manage URL when NEXT_PUBLIC_APP_URL is set; omit the button otherwise. */
  manageUrl: string | null;
};

/**
 * Operator notice for a new learner feedback. Omits email and other PII; the manage link is enough
 * to open the row. Failures must not change the feedback API outcome.
 */
export async function sendSlackFeedbackNotification(
  params: FeedbackNotificationParams
): Promise<void> {
  const preview =
    params.body.length > FEEDBACK_SLACK_BODY_PREVIEW_CHARS
      ? `${params.body.slice(0, FEEDBACK_SLACK_BODY_PREVIEW_CHARS)}…`
      : params.body;

  const headerText =
    params.category === "plan_inquiry"
      ? "📝 プランの相談が届きました"
      : "📝 新しいフィードバックが届きました";

  const body = {
    blocks: [
      {
        type: "header",
        text: {
          type: "plain_text",
          text: headerText,
          emoji: true,
        },
      },
      {
        type: "section",
        fields: [
          { type: "mrkdwn", text: "*種別*" },
          {
            type: "plain_text",
            text: FEEDBACK_CATEGORY_LABELS[params.category],
          },
          { type: "mrkdwn", text: "*ID*" },
          { type: "plain_text", text: String(params.feedbackId) },
          { type: "mrkdwn", text: "*ページ*" },
          // Empty string is invalid for Slack plain_text and would drop the whole notice.
          { type: "plain_text", text: params.pageUrl || "不明" },
        ],
      },
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: "*本文（冒頭）*",
        },
      },
      {
        type: "section",
        text: {
          // Learner-written body must stay plain_text so mrkdwn (e.g. <!channel>) cannot fire.
          type: "plain_text",
          text: preview,
        },
      },
      ...(params.manageUrl
        ? [
            {
              type: "actions",
              elements: [
                {
                  type: "button",
                  text: {
                    type: "plain_text",
                    text: "管理画面を開く",
                    emoji: true,
                  },
                  url: params.manageUrl,
                  style: "primary",
                },
              ],
            },
          ]
        : []),
    ],
  };

  await postSlackWebhook(body);
}

type AiFailureNotificationParams = {
  featureLabel: string;
  kindLabel: string;
  action: string;
  keyTypeLabel: string;
  status: number | null;
  /** Failures of the same key held back since the previous alert; null when the count is unknown. */
  suppressed: number | null;
  environment: string;
};

/**
 * Operator alert for an AI feature that stopped working for a reason someone has to fix. Carries
 * no submission, question, user id or Gemini error body: the channel is read by non-admins, and
 * the body can echo request details. The server log keeps the redacted cause.
 */
export async function sendSlackAiFailureNotification(
  params: AiFailureNotificationParams
): Promise<void> {
  const body = {
    blocks: [
      {
        type: "header",
        text: { type: "plain_text", text: "⚠️ AI機能でエラーが起きています", emoji: true },
      },
      {
        type: "section",
        fields: [
          { type: "mrkdwn", text: "*機能*" },
          { type: "plain_text", text: params.featureLabel },
          { type: "mrkdwn", text: "*内容*" },
          { type: "plain_text", text: params.kindLabel },
          { type: "mrkdwn", text: "*APIキー*" },
          { type: "plain_text", text: params.keyTypeLabel },
          { type: "mrkdwn", text: "*HTTPステータス*" },
          { type: "plain_text", text: params.status === null ? "-" : String(params.status) },
          { type: "mrkdwn", text: "*発生日時*" },
          { type: "plain_text", text: `${formatDateTimeMinute(new Date())} (JST)` },
          { type: "mrkdwn", text: "*環境*" },
          { type: "plain_text", text: params.environment },
        ],
      },
      {
        type: "section",
        text: {
          type: "plain_text",
          text:
            params.suppressed === null
              ? `${params.action}\n（重複の確認に失敗したため、そのまま送っています）`
              : params.suppressed > 0
                ? `${params.action}\n前回の通知のあと、同じエラーがほかに ${params.suppressed} 件ありました。`
                : params.action,
        },
      },
    ],
  };

  await postSlackWebhook(body);
}

type AiFailureSummaryNotificationParams = {
  /** JST calendar date (YYYY-MM-DD) the counts cover. */
  date: string;
  reviewFailures: number;
  chatFailures: number;
  environment: string;
};

/** Daily count of failed AI calls of every kind, so frequent transient failures are seen too. */
export async function sendSlackAiFailureSummaryNotification(
  params: AiFailureSummaryNotificationParams
): Promise<void> {
  const body = {
    blocks: [
      {
        type: "header",
        text: { type: "plain_text", text: "📊 前日のAI機能の失敗件数", emoji: true },
      },
      {
        type: "section",
        fields: [
          { type: "mrkdwn", text: "*対象日*" },
          { type: "plain_text", text: `${params.date} (JST)` },
          { type: "mrkdwn", text: "*環境*" },
          { type: "plain_text", text: params.environment },
          { type: "mrkdwn", text: "*AIレビュー*" },
          { type: "plain_text", text: `${params.reviewFailures} 件` },
          { type: "mrkdwn", text: "*シンラビに相談*" },
          { type: "plain_text", text: `${params.chatFailures} 件` },
        ],
      },
      {
        type: "context",
        elements: [
          {
            type: "plain_text",
            text: "混雑・タイムアウトなどの一時的なエラーも含みます。原因はサーバーログで確かめてください。",
          },
        ],
      },
    ],
  };

  await postSlackWebhook(body);
}
