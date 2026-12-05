import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMockSupabaseClient } from "@/tests/helpers/supabase-mock";

vi.mock("@/app/services/api/supabase-server");
vi.mock("@/app/services/notifications/slack");

import {
  AI_FAILURE_ALERT_INTERVAL_SECONDS,
  AI_FAILURE_SUMMARY_ALERT_KEY,
  AI_FAILURE_SUMMARY_INTERVAL_SECONDS,
  AI_REVIEW_REOPENED_ERROR_MESSAGE,
} from "@/app/constants/ai-failure-alert";
import { createAdminSupabaseClient } from "@/app/services/api/supabase-server";
import {
  isAlertableAiFailure,
  notifyAiFailure,
  resolveAlertEnvironment,
  runAiFailureDailySummary,
} from "@/app/services/notifications/ai-failure-alert";
import {
  sendSlackAiFailureNotification,
  sendSlackAiFailureSummaryNotification,
} from "@/app/services/notifications/slack";

function mockAdmin(options: Parameters<typeof createMockSupabaseClient>[0]) {
  const client = createMockSupabaseClient(options);
  vi.mocked(createAdminSupabaseClient).mockResolvedValue(client as never);
  return client;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://study.example.com");
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("isAlertableAiFailure", () => {
  it("管理者が直すべき分類だけ通知する", () => {
    for (const kind of [
      "api_key_missing",
      "api_key_invalid",
      "permission_or_billing",
      "quota_exceeded",
      "model_not_found",
      "bad_request",
    ] as const) {
      expect(isAlertableAiFailure(kind)).toBe(true);
    }
    for (const kind of ["overloaded", "timeout", "invalid_response", "unknown"] as const) {
      expect(isAlertableAiFailure(kind)).toBe(false);
    }
  });
});

describe("resolveAlertEnvironment", () => {
  it("NEXT_PUBLIC_APP_URL のホストだけを返し、未設定・不正でも投げない", () => {
    expect(resolveAlertEnvironment()).toBe("study.example.com");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "");
    expect(resolveAlertEnvironment()).toContain("不明");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "not a url");
    expect(resolveAlertEnvironment()).toBe("不明");
  });
});

describe("notifyAiFailure", () => {
  it("一時的な分類は DB にも Slack にも触れない", async () => {
    await notifyAiFailure({ feature: "ai_review", kind: "overloaded", keyType: "member" });
    expect(createAdminSupabaseClient).not.toHaveBeenCalled();
    expect(sendSlackAiFailureNotification).not.toHaveBeenCalled();
  });

  it("機能・分類・キー種別のキーで重複を確かめ、通知してよければ送る", async () => {
    const client = mockAdmin({
      rpcResults: { claim_ops_alert: { data: [{ notify: true, suppressed: 4 }], error: null } },
    });

    await notifyAiFailure({
      feature: "ai_chat",
      kind: "permission_or_billing",
      keyType: "member",
      status: 402,
    });

    expect(client.rpc).toHaveBeenCalledWith("claim_ops_alert", {
      p_alert_key: "ai_failure:ai_chat:permission_or_billing:member",
      p_interval_seconds: AI_FAILURE_ALERT_INTERVAL_SECONDS,
    });
    expect(sendSlackAiFailureNotification).toHaveBeenCalledWith({
      featureLabel: "シンラビに相談",
      kindLabel: expect.stringContaining("支払い"),
      action: expect.any(String),
      keyTypeLabel: expect.stringContaining("GEMINI_API_KEY"),
      status: 402,
      suppressed: 4,
      environment: "study.example.com",
    });
  });

  it("間隔内なら送らない", async () => {
    mockAdmin({
      rpcResults: { claim_ops_alert: { data: [{ notify: false, suppressed: 5 }], error: null } },
    });
    await notifyAiFailure({ feature: "ai_review", kind: "quota_exceeded", keyType: "trial" });
    expect(sendSlackAiFailureNotification).not.toHaveBeenCalled();
  });

  it("重複の確認に失敗したら、件数不明（null）のまま送る", async () => {
    mockAdmin({ rpcResults: { claim_ops_alert: { data: null, error: { message: "down" } } } });
    await notifyAiFailure({ feature: "ai_review", kind: "api_key_missing", keyType: "member" });
    expect(sendSlackAiFailureNotification).toHaveBeenCalledWith(
      expect.objectContaining({ suppressed: null, status: null })
    );
  });

  it("クライアントの作成が例外でも、送って呼び出し元へは投げない", async () => {
    vi.mocked(createAdminSupabaseClient).mockRejectedValue(new Error("no service role key"));
    await expect(
      notifyAiFailure({ feature: "ai_review", kind: "api_key_invalid", keyType: "member" })
    ).resolves.toBeUndefined();
    expect(sendSlackAiFailureNotification).toHaveBeenCalledTimes(1);
  });

  it("Slack 送信が例外でも呼び出し元へは投げない", async () => {
    mockAdmin({
      rpcResults: { claim_ops_alert: { data: [{ notify: true, suppressed: 0 }], error: null } },
    });
    vi.mocked(sendSlackAiFailureNotification).mockRejectedValue(new Error("boom"));
    await expect(
      notifyAiFailure({ feature: "ai_review", kind: "model_not_found", keyType: "member" })
    ).resolves.toBeUndefined();
  });
});

describe("runAiFailureDailySummary", () => {
  // 2026-12-04 08:05 JST
  const now = new Date("2026-12-03T23:05:00Z");

  it("前日（JST）の failed 件数を数え、1件以上なら1通送る", async () => {
    const client = mockAdmin({
      tableResults: {
        ai_reviews: { data: null, count: 3, error: null },
        ai_chat_usage: { data: null, count: 0, error: null },
      },
      rpcResults: { claim_ops_alert: { data: [{ notify: true, suppressed: 0 }], error: null } },
    });

    const result = await runAiFailureDailySummary(now);

    expect(result).toEqual({
      status: "sent",
      date: "2026-12-03",
      reviewFailures: 3,
      chatFailures: 0,
    });
    expect(client.rpc).toHaveBeenCalledWith("claim_ops_alert", {
      p_alert_key: AI_FAILURE_SUMMARY_ALERT_KEY,
      p_interval_seconds: AI_FAILURE_SUMMARY_INTERVAL_SECONDS,
    });
    expect(sendSlackAiFailureSummaryNotification).toHaveBeenCalledWith({
      date: "2026-12-03",
      reviewFailures: 3,
      chatFailures: 0,
      environment: "study.example.com",
    });
  });

  it("前日 0:00〜当日 0:00（JST）の範囲で、status = failed だけを数える", async () => {
    const client = mockAdmin({
      tableResults: {
        ai_reviews: { data: null, count: 0, error: null },
        ai_chat_usage: { data: null, count: 0, error: null },
      },
    });

    await runAiFailureDailySummary(now);

    const builders = vi.mocked(client.from).mock.results.map((r) => r.value);
    expect(builders[0].neq).toHaveBeenCalledWith("error_message", AI_REVIEW_REOPENED_ERROR_MESSAGE);
    for (const builder of builders) {
      expect(builder.eq).toHaveBeenCalledWith("status", "failed");
      expect(builder.gte).toHaveBeenCalledWith("updated_at", "2026-12-02T15:00:00.000Z");
      expect(builder.lt).toHaveBeenCalledWith("updated_at", "2026-12-03T15:00:00.000Z");
    }
  });

  it("失敗が0件なら送らない", async () => {
    const client = mockAdmin({
      tableResults: {
        ai_reviews: { data: null, count: 0, error: null },
        ai_chat_usage: { data: null, count: 0, error: null },
      },
    });
    const result = await runAiFailureDailySummary(now);
    expect(result.status).toBe("skipped");
    expect(client.rpc).not.toHaveBeenCalled();
    expect(sendSlackAiFailureSummaryNotification).not.toHaveBeenCalled();
  });

  it("同じ日に2回呼ばれたら（間隔内）送らない", async () => {
    mockAdmin({
      tableResults: {
        ai_reviews: { data: null, count: 1, error: null },
        ai_chat_usage: { data: null, count: 1, error: null },
      },
      rpcResults: { claim_ops_alert: { data: [{ notify: false, suppressed: 1 }], error: null } },
    });
    const result = await runAiFailureDailySummary(now);
    expect(result).toEqual({ status: "skipped", reason: "送信済みです" });
    expect(sendSlackAiFailureSummaryNotification).not.toHaveBeenCalled();
  });

  it("件数の取得に失敗したら failed を返し、送らない", async () => {
    mockAdmin({
      tableResults: {
        ai_reviews: { data: null, count: null, error: { message: "db down" } },
        ai_chat_usage: { data: null, count: 0, error: null },
      },
    });
    const result = await runAiFailureDailySummary(now);
    expect(result).toEqual({ status: "failed" });
    expect(sendSlackAiFailureSummaryNotification).not.toHaveBeenCalled();
  });
});
