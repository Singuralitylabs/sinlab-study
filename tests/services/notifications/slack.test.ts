import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SLACK_WEBHOOK_TIMEOUT_MS } from "@/app/constants/notifications";
import {
  sendSlackAiFailureNotification,
  sendSlackAiFailureSummaryNotification,
  sendSlackFeedbackNotification,
  sendSlackNewUserNotification,
  sendSlackPaymentFailedNotification,
} from "@/app/services/notifications/slack";

const WEBHOOK_URL = "https://hooks.slack.example.com/services/xxx";

beforeEach(() => {
  vi.stubEnv("SLACK_NOTIFICATION_WEBHOOK_URL", WEBHOOK_URL);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("sendSlackNewUserNotification", () => {
  it("fetchにSLACK_WEBHOOK_TIMEOUT_MSのAbortSignalタイムアウトを付与する", async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout");
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", fetchMock);

    await sendSlackNewUserNotification({
      adminUsersUrl: "https://example.com/admin/users",
    });

    expect(timeoutSpy).toHaveBeenCalledWith(SLACK_WEBHOOK_TIMEOUT_MS);
    expect(fetchMock).toHaveBeenCalledWith(
      WEBHOOK_URL,
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
  });

  it("fetchがタイムアウト（TimeoutError）で例外を投げても呼び出し元へ伝播しない", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new DOMException("timed out", "TimeoutError"));
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      sendSlackNewUserNotification({
        adminUsersUrl: "https://example.com/admin/users",
      })
    ).resolves.toBeUndefined();
  });
});

describe("sendSlackPaymentFailedNotification", () => {
  it("fetchにSLACK_WEBHOOK_TIMEOUT_MSのAbortSignalタイムアウトを付与する", async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout");
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", fetchMock);

    await sendSlackPaymentFailedNotification({
      userId: 1,
      amountDue: 1000,
      invoiceId: null,
      livemode: true,
    });

    expect(timeoutSpy).toHaveBeenCalledWith(SLACK_WEBHOOK_TIMEOUT_MS);
    expect(fetchMock).toHaveBeenCalledWith(
      WEBHOOK_URL,
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
  });

  it("fetchがタイムアウト（TimeoutError）で例外を投げても呼び出し元（Stripe Webhook主処理）へ伝播しない", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new DOMException("timed out", "TimeoutError"));
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      sendSlackPaymentFailedNotification({
        userId: 1,
        amountDue: 1000,
        invoiceId: null,
        livemode: true,
      })
    ).resolves.toBeUndefined();
  });
});

describe("Slack通知に個人情報を含めない", () => {
  it("承認待ち通知にメール・表示名のフィールドを含めない", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", fetchMock);

    await sendSlackNewUserNotification({ adminUsersUrl: "https://example.com/admin/users" });

    const sent = String(fetchMock.mock.calls[0][1].body);
    expect(sent).not.toContain("メール");
    expect(sent).not.toContain("表示名");
  });

  it("支払い失敗通知はユーザーIDを出し、請求書ボタンはStripeダッシュボードへ向ける", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", fetchMock);

    await sendSlackPaymentFailedNotification({
      userId: 42,
      amountDue: 1000,
      invoiceId: "in_1",
      livemode: false,
    });

    const sent = String(fetchMock.mock.calls[0][1].body);
    expect(sent).not.toContain("メール");
    expect(sent).toContain("42");
    expect(sent).toContain("https://dashboard.stripe.com/test/invoices/in_1");
  });
});

describe("sendSlackFeedbackNotification", () => {
  it("本文は plain_text で送り、空の pageUrl は「不明」にする", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", fetchMock);

    await sendSlackFeedbackNotification({
      feedbackId: 9,
      category: "bug",
      body: "<!channel> https://evil.example|偽リンク",
      pageUrl: "",
      manageUrl: "https://study.example.com/manage/feedbacks/9",
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(fetchMock.mock.calls[0][1].body as string) as {
      blocks: Array<{ type: string; text?: { type: string; text: string }; fields?: unknown }>;
    };
    const fieldsBlock = payload.blocks.find((b) => b.type === "section" && Array.isArray(b.fields));
    expect(fieldsBlock).toBeDefined();
    const fields = fieldsBlock?.fields as Array<{ type: string; text: string }>;
    expect(fields.some((f) => f.type === "plain_text" && f.text === "不明")).toBe(true);

    const bodyBlock = payload.blocks.find(
      (b) => b.type === "section" && b.text?.type === "plain_text"
    );
    expect(bodyBlock?.text).toEqual({
      type: "plain_text",
      text: "<!channel> https://evil.example|偽リンク",
    });
    expect(
      payload.blocks.some(
        (b) =>
          b.type === "section" && b.text?.type === "mrkdwn" && b.text.text.includes("<!channel>")
      )
    ).toBe(false);
  });

  it("plan_inquiry は見出しをプランの相談にする", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", fetchMock);

    await sendSlackFeedbackNotification({
      feedbackId: 12,
      category: "plan_inquiry",
      body: "コミュニティ会員に変更したいです",
      pageUrl: "https://study.example.com/upgrade",
      manageUrl: "https://study.example.com/manage/feedbacks/12",
    });

    const payload = JSON.parse(fetchMock.mock.calls[0][1].body as string) as {
      blocks: Array<{ type: string; text?: { type: string; text: string } }>;
    };
    const header = payload.blocks.find((b) => b.type === "header");
    expect(header?.text?.text).toBe("📝 プランの相談が届きました");
  });
});

describe("sendSlackAiFailureNotification", () => {
  const params = {
    featureLabel: "AIレビュー",
    kindLabel: "APIキーが無効です",
    action: "キーを確かめてください。",
    keyTypeLabel: "会員用（GEMINI_API_KEY）",
    status: 400,
    suppressed: 3,
    environment: "study.example.com",
  };

  it("機能・内容・キー種別・ステータス・環境・抑えた件数を載せる", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", fetchMock);

    await sendSlackAiFailureNotification(params);

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    const text = JSON.stringify(body);
    for (const value of ["AIレビュー", "APIキーが無効です", "会員用", "400", "study.example.com"]) {
      expect(text).toContain(value);
    }
    expect(text).toContain("ほかに 3 件");
  });

  it("件数0なら件数の文は出さず、不明（null）ならその旨を出す", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", fetchMock);

    await sendSlackAiFailureNotification({ ...params, suppressed: 0, status: null });
    const first = JSON.stringify(JSON.parse(fetchMock.mock.calls[0][1].body));
    expect(first).not.toContain("ほかに");

    await sendSlackAiFailureNotification({ ...params, suppressed: null });
    const second = JSON.stringify(JSON.parse(fetchMock.mock.calls[1][1].body));
    expect(second).toContain("重複の確認に失敗");
  });

  it("送信が失敗しても呼び出し元へ伝播しない", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("network")));
    await expect(sendSlackAiFailureNotification(params)).resolves.toBeUndefined();
  });
});

describe("sendSlackAiFailureSummaryNotification", () => {
  it("対象日と機能ごとの件数を載せる", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", fetchMock);

    await sendSlackAiFailureSummaryNotification({
      date: "2026-12-03",
      reviewFailures: 2,
      chatFailures: 5,
      environment: "study.example.com",
    });

    const text = JSON.stringify(JSON.parse(fetchMock.mock.calls[0][1].body));
    expect(text).toContain("2026-12-03");
    expect(text).toContain("2 件");
    expect(text).toContain("5 件");
  });
});
