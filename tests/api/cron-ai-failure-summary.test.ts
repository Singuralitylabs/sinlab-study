import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/app/services/notifications/ai-failure-alert");

import { GET } from "@/app/api/cron/ai-failure-summary/route";
import { runAiFailureDailySummary } from "@/app/services/notifications/ai-failure-alert";

function request(authorization?: string) {
  return new NextRequest("https://study.example.com/api/cron/ai-failure-summary", {
    headers: authorization ? { authorization } : {},
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(runAiFailureDailySummary).mockResolvedValue({
    status: "sent",
    date: "2026-12-03",
    reviewFailures: 1,
    chatFailures: 0,
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("GET /api/cron/ai-failure-summary", () => {
  it("CRON_SECRET が未設定・不一致なら 401 を返し、集計しない", async () => {
    vi.stubEnv("CRON_SECRET", "");
    expect((await GET(request("Bearer "))).status).toBe(401);
    vi.stubEnv("CRON_SECRET", "s3cret");
    expect((await GET(request())).status).toBe(401);
    expect((await GET(request("Bearer wrong"))).status).toBe(401);
    expect(runAiFailureDailySummary).not.toHaveBeenCalled();
  });

  it("Bearer <CRON_SECRET> なら集計して結果を返す", async () => {
    vi.stubEnv("CRON_SECRET", "s3cret");
    const res = await GET(request("Bearer s3cret"));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "sent", reviewFailures: 1 });
  });

  it("集計に失敗したら 500 を返す", async () => {
    vi.stubEnv("CRON_SECRET", "s3cret");
    vi.mocked(runAiFailureDailySummary).mockResolvedValue({ status: "failed" });
    expect((await GET(request("Bearer s3cret"))).status).toBe(500);
  });
});
