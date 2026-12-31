import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/app/services/auth/server-auth");
vi.mock("@/app/services/api/learning-server");
vi.mock("@/app/services/api/onboarding-server");
vi.mock("@/app/services/api/announcements-server");
vi.mock("@/app/services/api/certificates-server");
vi.mock("@/app/services/api/review-list-server", () => ({
  fetchReviewListSourceReviews: vi.fn().mockResolvedValue({ data: [], error: null }),
  fetchReviewNotes: vi.fn().mockResolvedValue({ data: [], error: null }),
  fetchReviewListManualStatusSince: vi.fn().mockResolvedValue("2026-06-01T00:00:00.000Z"),
}));
vi.mock("@/app/services/api/user-profile-server", () => ({
  fetchUserDisplayName: vi.fn().mockResolvedValue({ data: "山田太郎", error: null }),
}));
vi.mock("@/app/services/api/upgrade-price-server", () => ({
  fetchUpgradePriceLabel: vi.fn().mockResolvedValue("月額1,500円（税込）"),
}));
// Replace the client dialog with the minimal rendering needed to check props (filtered steps).
vi.mock("@/app/(authenticated)/components/WelcomeDialog", () => ({
  WelcomeDialog: ({
    steps,
    themeStarts,
  }: {
    steps: { id: string }[];
    themeStarts: { href: string }[];
  }) =>
    createElement(
      "div",
      {
        "data-testid": "welcome-dialog",
        "data-steps": steps.map((step) => step.id).join(","),
        "data-starts": themeStarts.map((start) => start.href).join(","),
      },
      "welcome"
    ),
}));
vi.mock("@/app/(authenticated)/components/GettingStartedChecklist", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/app/(authenticated)/components/GettingStartedChecklist")
    >();
  return {
    ...actual,
    GettingStartedChecklist: ({ items }: { items: { completed: boolean }[] }) =>
      items.some((item) => !item.completed)
        ? createElement("div", { "data-testid": "getting-started" }, "steps")
        : null,
  };
});

import HomePage from "@/app/(authenticated)/page";
import { getViewerAnnouncements } from "@/app/services/api/announcements-server";
import { fetchRecentCertificate } from "@/app/services/api/certificates-server";
import { fetchHomeLearningData } from "@/app/services/api/learning-server";
import {
  fetchGettingStartedProgress,
  fetchOnboardingStatus,
} from "@/app/services/api/onboarding-server";
import { fetchUpgradePriceLabel } from "@/app/services/api/upgrade-price-server";
import { getServerAuth } from "@/app/services/auth/server-auth";

const themeSummary = (completedContents: number) => ({
  theme: { id: 1, name: "GAS学習", description: null, image_url: null },
  totalContents: 2,
  completedContents,
});

const setup = ({
  userRole = "member",
  userStatus = "active",
  completedAt = null,
  onboardingError = null,
  completedContents = 0,
  hasSubmission = false,
  hasCompletedReview = false,
  orderedContents = [],
}: {
  userRole?: "member" | "admin" | "maintainer";
  userStatus?: "active" | "trial";
  completedAt?: string | null;
  onboardingError?: { message: string } | null;
  completedContents?: number;
  hasSubmission?: boolean;
  hasCompletedReview?: boolean;
  orderedContents?: unknown[];
}) => {
  vi.mocked(getServerAuth).mockResolvedValue({
    user: { id: "auth-uuid" },
    userId: 7,
    userStatus,
    userRole,
  } as never);
  vi.mocked(fetchHomeLearningData).mockResolvedValue({
    data: {
      summaries: [themeSummary(completedContents)],
      orderedContents,
      completedContentIds: new Set(),
      completedAtByContentId: new Map(),
    },
    error: null,
  } as never);
  vi.mocked(fetchOnboardingStatus).mockResolvedValue({
    data: completedAt === null && onboardingError ? null : { completedAt },
    error: onboardingError,
  } as never);
  vi.mocked(fetchGettingStartedProgress).mockResolvedValue({
    data: { hasSubmission, hasCompletedReview },
    error: null,
  } as never);
  vi.mocked(getViewerAnnouncements).mockResolvedValue({ data: [], error: null });
  vi.mocked(fetchRecentCertificate).mockResolvedValue(null);
};

const render = async () => renderToStaticMarkup(await HomePage());

const stepsOf = (html: string): string[] =>
  (html.match(/data-steps="([^"]*)"/)?.[1] ?? "").split(",");
const startsOf = (html: string): string => html.match(/data-starts="([^"]*)"/)?.[1] ?? "";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("ダッシュボードの初回ガイド表示条件（issue #16）", () => {
  it("未完了の member にはダイアログとチェックリストを表示する", async () => {
    setup({});

    const html = await render();

    expect(html).toContain('data-testid="welcome-dialog"');
    expect(html).toContain('data-testid="getting-started"');
  });

  it("trial にはプランのステップを含め、active には含めない", async () => {
    setup({ userStatus: "trial" });
    const trialHtml = await render();
    expect(stepsOf(trialHtml)).toEqual(["welcome", "how-to-learn", "plan", "help"]);

    setup({ userStatus: "active" });
    const activeHtml = await render();
    expect(stepsOf(activeHtml)).toEqual(["welcome", "how-to-learn", "help"]);
  });

  it("開けるコンテンツがあれば、最後にテーマを選ぶステップと各テーマの最初の画面を渡す", async () => {
    const orderedContents = [
      { id: 3, title: "A", contentType: "video", themeId: 1, themeName: "GAS学習", phaseId: 10 },
      { id: 4, title: "B", contentType: "exercise", themeId: 1, themeName: "GAS学習", phaseId: 10 },
      { id: 8, title: "C", contentType: "video", themeId: 2, themeName: "Web", phaseId: 20 },
    ];
    setup({ userStatus: "trial", orderedContents });

    const html = await render();

    expect(stepsOf(html)).toEqual(["welcome", "how-to-learn", "plan", "help", "choose-theme"]);
    expect(startsOf(html)).toBe("/learn/1/10/3,/learn/2/20/8");
  });

  it("完了済み・全達成の member にはいずれも表示しない", async () => {
    setup({
      completedAt: "2026-09-22T00:00:00+00:00",
      completedContents: 2,
      hasSubmission: true,
      hasCompletedReview: true,
    });

    const html = await render();

    expect(html).not.toContain('data-testid="welcome-dialog"');
    expect(html).not.toContain('data-testid="getting-started"');
  });

  it.each(["admin", "maintainer"] as const)("%s にはいずれも表示しない", async (userRole) => {
    setup({ userRole });

    const html = await render();

    expect(html).not.toContain('data-testid="welcome-dialog"');
    expect(html).not.toContain('data-testid="getting-started"');
  });

  it("完了状態の取得に失敗したときダイアログを出さない", async () => {
    setup({ onboardingError: { message: "db error" } });

    const html = await render();

    expect(html).not.toContain('data-testid="welcome-dialog"');
  });
});

describe("ダッシュボードの未読のお知らせ（issue #254）", () => {
  const announcement = (id: number, isRead: boolean) => ({
    id,
    title: `お知らせ${id}`,
    image_url: null,
    published_at: "2026-10-01T00:00:00Z",
    target_statuses: ["active"],
    target_membership_types: null,
    isRead,
  });

  it("未読のお知らせを最大3件表示し、既読は表示しない", async () => {
    setup({ completedAt: "2026-09-01T00:00:00Z" });
    vi.mocked(getViewerAnnouncements).mockResolvedValue({
      data: [
        announcement(1, false),
        announcement(2, true),
        announcement(3, false),
        announcement(4, false),
        announcement(5, false),
      ],
      error: null,
    });

    const html = await render();

    expect(html).toContain("未読のお知らせ");
    expect(html).toContain('href="/announcements/1"');
    expect(html).toContain('href="/announcements/3"');
    expect(html).toContain('href="/announcements/4"');
    expect(html).not.toContain('href="/announcements/5"');
    expect(html).not.toContain('href="/announcements/2"');
  });

  it("未読が無ければお知らせの枠を表示しない", async () => {
    setup({ completedAt: "2026-09-01T00:00:00Z" });
    vi.mocked(getViewerAnnouncements).mockResolvedValue({
      data: [announcement(1, true)],
      error: null,
    });

    const html = await render();

    expect(html).not.toContain("未読のお知らせ");
  });
});

describe("ダッシュボードの「次のステップ」カード（issue #288）", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("全完了の trial member には Stripe 有効で CTA 付きのカードを表示する", async () => {
    vi.stubEnv("STRIPE_ENABLED", "true");
    setup({ userStatus: "trial", completedContents: 2 });

    const html = await render();

    expect(html).toContain("お試しコンテンツをすべて完了しました");
    expect(html).toContain('href="/upgrade"');
    expect(html).toContain('data-analytics-source="dashboard_card"');
    expect(html).toContain("月額1,500円（税込）");
    expect(html.indexOf("次のステップ")).toBeLessThan(
      html.indexOf('data-testid="getting-started"') === -1
        ? Number.POSITIVE_INFINITY
        : html.indexOf('data-testid="getting-started"')
    );
  });

  it("Stripe 無効時は承認の案内のみで /upgrade への導線を出さない", async () => {
    vi.stubEnv("STRIPE_ENABLED", "false");
    setup({ userStatus: "trial", completedContents: 2 });

    const html = await render();

    expect(html).toContain("本登録は運営の承認で行います");
    expect(html).not.toContain('href="/upgrade"');
    expect(fetchUpgradePriceLabel).not.toHaveBeenCalled();
  });

  it.each([
    ["未完了", { userStatus: "trial", completedContents: 1 }],
    ["active", { userStatus: "active", completedContents: 2 }],
    ["admin", { userStatus: "trial", userRole: "admin", completedContents: 2 }],
  ] as const)("%s には表示しない", async (_label, options) => {
    setup(options);

    const html = await render();

    expect(html).not.toContain("お試しコンテンツをすべて完了しました");
  });
});

describe("ダッシュボードの修了証カード（issue #291）", () => {
  const certificate = {
    id: 7,
    user_id: 2,
    theme_id: 1,
    certificate_no: "SS-202610-ABC123",
    recipient_name: "山田 太郎",
    theme_name: "GAS学習",
    issued_at: "2026-10-04T00:00:00Z",
    created_at: "2026-10-04T00:00:00Z",
  };

  it("直近に発行された修了証があれば、リンク付きのカードを表示する", async () => {
    setup({ completedAt: "2026-09-01T00:00:00Z" });
    vi.mocked(fetchRecentCertificate).mockResolvedValue(certificate);

    const html = await render();

    expect(html).toContain("修了証が発行されました");
    expect(html).toContain('href="/certificates/7"');
  });

  it("修了証が無ければ表示しない", async () => {
    setup({ completedAt: "2026-09-01T00:00:00Z" });

    const html = await render();

    expect(html).not.toContain("修了証が発行されました");
  });

  it.each([
    ["trial", "member", "trial"],
    ["admin", "admin", "active"],
  ] as const)("%s には修了証を取得しない（発行対象外）", async (_label, userRole, userStatus) => {
    setup({ userRole, userStatus, completedAt: "2026-09-01T00:00:00Z" });

    await render();

    expect(fetchRecentCertificate).not.toHaveBeenCalled();
  });
});
