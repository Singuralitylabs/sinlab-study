import { createVerify, generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildMarkdown,
  buildReportRequests,
  buildSignedJwt,
  buildSlackPayload,
  buildSummaryPrompt,
  computeReportPeriods,
  ctaClicks,
  ctaRate,
  DEFAULT_LP_PATH_PREFIX,
  formatChange,
  type GaReportResponse,
  LP_EVENTS,
  mayBeIncomplete,
  parseArgs,
  parseReports,
  parseServiceAccountKey,
} from "../../scripts/ga-weekly-report";

const fixture = JSON.parse(
  readFileSync(resolve(__dirname, "fixtures/ga-weekly-report.json"), "utf8")
) as GaReportResponse[];

const periods = computeReportPeriods(new Date("2026-11-30T00:00:00Z"));
const report = parseReports(fixture, periods, DEFAULT_LP_PATH_PREFIX);

describe("computeReportPeriods", () => {
  it("reports the Sunday–Saturday week ending the day before for the Sunday 08:00 JST run", () => {
    // 2026-12-05 23:00 UTC = Sunday 2026-12-06 08:00 JST (the scheduled run)
    expect(computeReportPeriods(new Date("2026-12-05T23:00:00Z"))).toEqual({
      current: { startDate: "2026-11-29", endDate: "2026-12-05" },
      previous: { startDate: "2026-11-22", endDate: "2026-11-28" },
    });
  });

  it("uses the JST date, not the UTC date", () => {
    // Saturday 14:00 UTC = Saturday 23:00 JST: that week is not over yet.
    expect(computeReportPeriods(new Date("2026-12-05T14:00:00Z")).current).toEqual({
      startDate: "2026-11-22",
      endDate: "2026-11-28",
    });
    // Saturday 15:00 UTC = Sunday 00:00 JST: the week ending Saturday is complete.
    expect(computeReportPeriods(new Date("2026-12-05T15:00:00Z")).current).toEqual({
      startDate: "2026-11-29",
      endDate: "2026-12-05",
    });
  });

  it("reports the last complete week on a mid-week run", () => {
    // Wednesday 2026-12-02 12:00 JST
    expect(computeReportPeriods(new Date("2026-12-02T03:00:00Z")).current).toEqual({
      startDate: "2026-11-22",
      endDate: "2026-11-28",
    });
  });

  it("accepts an explicit Saturday and rejects other days or bad input", () => {
    expect(computeReportPeriods(new Date(), "2026-11-14")).toEqual({
      current: { startDate: "2026-11-08", endDate: "2026-11-14" },
      previous: { startDate: "2026-11-01", endDate: "2026-11-07" },
    });
    expect(() => computeReportPeriods(new Date(), "2026-11-15")).toThrow("土曜日");
    expect(() => computeReportPeriods(new Date(), "2026-02-30")).toThrow("存在しない");
    expect(() => computeReportPeriods(new Date(), "11/15")).toThrow("YYYY-MM-DD");
  });
});

describe("mayBeIncomplete", () => {
  const scheduled = computeReportPeriods(new Date("2026-12-05T23:00:00Z"));

  it("flags the scheduled Sunday run and the day after, but not later or back-filled weeks", () => {
    expect(mayBeIncomplete(scheduled, new Date("2026-12-05T23:00:00Z"))).toBe(true); // Sun
    expect(mayBeIncomplete(scheduled, new Date("2026-12-07T03:00:00Z"))).toBe(true); // Mon
    expect(mayBeIncomplete(scheduled, new Date("2026-12-08T03:00:00Z"))).toBe(false); // Tue
    expect(mayBeIncomplete(computeReportPeriods(new Date(), "2026-11-14"), new Date())).toBe(false);
  });

  it("adds the caveat to Slack, Markdown, and the Gemini prompt only when flagged", () => {
    const flagged = { ...report, mayBeIncomplete: true };
    expect(JSON.stringify(buildSlackPayload(flagged, null))).toContain("確定前");
    expect(buildMarkdown(flagged, null)).toContain("確定前");
    expect(buildSummaryPrompt(flagged)).toContain("確定前");
    expect(JSON.stringify(buildSlackPayload(report, null))).not.toContain("確定前");
    expect(buildMarkdown(report, null)).not.toContain("確定前");
    expect(buildSummaryPrompt(report)).not.toContain("確定前");
  });
});

describe("buildReportRequests", () => {
  const requests = buildReportRequests(periods, "/sinlab-study");

  it("builds six reports, each limited to the LP path and named date ranges", () => {
    expect(requests).toHaveLength(6);
    for (const request of requests) {
      expect(request.dateRanges).toEqual([
        { startDate: "2026-11-22", endDate: "2026-11-28", name: "current" },
        { startDate: "2026-11-15", endDate: "2026-11-21", name: "previous" },
      ]);
      expect(JSON.stringify(request.dimensionFilter)).toContain(
        '"fieldName":"pagePath","stringFilter":{"matchType":"BEGINS_WITH","value":"/sinlab-study"}'
      );
    }
  });

  it("limits the event report to the LP's own events", () => {
    expect(JSON.stringify(requests[5].dimensionFilter)).toContain(
      JSON.stringify({ values: LP_EVENTS.map((event) => event.name) })
    );
  });
});

describe("parseReports", () => {
  it("reads totals for both ranges", () => {
    expect(report.totals.sessions).toEqual({ current: 240, previous: 200 });
    expect(report.totals.engagementRate).toEqual({ current: 0.62, previous: 0.58 });
  });

  it("fills a range missing from GA's rows with zero and sorts by this week", () => {
    expect(report.sources.map((row) => row.key)).toEqual([
      "google / organic",
      "(direct) / (none)",
      "t.co / referral",
      "youtube.com / referral",
    ]);
    expect(report.sources.find((row) => row.key === "youtube.com / referral")).toEqual({
      key: "youtube.com / referral",
      current: 0,
      previous: 20,
    });
  });

  it("lists every LP event in fixed order, including ones with no data", () => {
    expect(report.events.map((row) => row.key)).toEqual(LP_EVENTS.map((event) => event.name));
    expect(report.events.find((row) => row.key === "sinlab_link_click")).toEqual({
      key: "sinlab_link_click",
      current: 0,
      previous: 0,
    });
  });

  it("does not depend on the position of the dateRange dimension", () => {
    const swapped: GaReportResponse = {
      dimensionHeaders: [{ name: "dateRange" }, { name: "deviceCategory" }],
      metricHeaders: [{ name: "sessions" }],
      rows: [
        {
          dimensionValues: [{ value: "current" }, { value: "mobile" }],
          metricValues: [{ value: "3" }],
        },
      ],
    };
    const parsed = parseReports(
      [fixture[0], fixture[1], fixture[2], fixture[3], swapped, fixture[5]],
      periods,
      DEFAULT_LP_PATH_PREFIX
    );
    expect(parsed.devices).toEqual([{ key: "mobile", current: 3, previous: 0 }]);
  });

  it("treats an empty week as zeros", () => {
    const empty = parseReports(
      Array.from({ length: 6 }, () => ({})),
      periods,
      DEFAULT_LP_PATH_PREFIX
    );
    expect(empty.totals.sessions).toEqual({ current: 0, previous: 0 });
    expect(ctaRate(empty)).toEqual({ current: 0, previous: 0 });
    expect(buildMarkdown(empty, null)).toContain("データなし");
  });

  it("rejects an unexpected number of reports", () => {
    expect(() => parseReports([{}], periods, DEFAULT_LP_PATH_PREFIX)).toThrow("レポート数");
  });
});

describe("formatChange", () => {
  it("formats increases, decreases, and zero baselines", () => {
    expect(formatChange({ current: 120, previous: 100 })).toBe("+20.0%");
    expect(formatChange({ current: 80, previous: 100 })).toBe("−20.0%");
    expect(formatChange({ current: 100, previous: 100 })).toBe("±0%");
    expect(formatChange({ current: 5, previous: 0 })).toBe("新規");
    expect(formatChange({ current: 0, previous: 0 })).toBe("±0");
  });
});

describe("CTA totals", () => {
  it("sums only the signup buttons and divides by sessions", () => {
    // free_start 18+12, trial_signup 6+8, pricing 4+0; demo_click is not a signup button.
    expect(ctaClicks(report)).toEqual({ current: 28, previous: 20 });
    expect(ctaRate(report).current).toBeCloseTo(28 / 240);
    expect(ctaRate(report).previous).toBeCloseTo(20 / 200);
  });
});

describe("buildSlackPayload", () => {
  it("puts the period in the header and the summary right after totals", () => {
    const payload = buildSlackPayload(report, "変化\n- 増えた");
    const blocks = payload.blocks as { type: string; text?: { text: string } }[];
    expect(blocks[0].text?.text).toBe("Sinlab Study LP 週次レポート（11/22〜11/28）");
    expect(blocks[2].text?.text).toContain("セッション: *240*（前週 200, +20.0%）");
    expect(blocks[2].text?.text).toContain("登録ボタンのクリック率: *11.7%*（前週 10.0%, +1.7pt）");
    expect(blocks[3].text?.text).toContain("*AI の所見*\n変化\n- 増えた");
  });

  it("omits the summary block when there is no summary", () => {
    const text = JSON.stringify(buildSlackPayload(report, null));
    expect(text).not.toContain("AI の所見");
  });

  it("escapes Slack control characters from GA values and the summary", () => {
    const tricky = parseReports(
      [
        fixture[0],
        fixture[1],
        {
          dimensionHeaders: [{ name: "sessionSourceMedium" }, { name: "dateRange" }],
          metricHeaders: [{ name: "sessions" }],
          rows: [
            {
              dimensionValues: [{ value: "<!channel> & x" }, { value: "current" }],
              metricValues: [{ value: "1" }],
            },
          ],
        },
        fixture[3],
        fixture[4],
        fixture[5],
      ],
      periods,
      DEFAULT_LP_PATH_PREFIX
    );
    const text = JSON.stringify(buildSlackPayload(tricky, "<!here>"));
    expect(text).not.toContain("<!channel>");
    expect(text).not.toContain("<!here>");
    expect(text).toContain("&lt;!channel&gt; &amp; x");
  });

  it("keeps every section under Slack's 3000-char limit", () => {
    const long = buildSlackPayload(report, "あ".repeat(5000));
    for (const block of long.blocks as { text?: { text: string } }[]) {
      expect((block.text?.text ?? "").length).toBeLessThanOrEqual(3000);
    }
  });
});

describe("buildMarkdown", () => {
  it("escapes pipes in table cells", () => {
    const piped = parseReports(
      [
        fixture[0],
        fixture[1],
        fixture[2],
        {
          dimensionHeaders: [{ name: "pagePath" }, { name: "dateRange" }],
          metricHeaders: [{ name: "screenPageViews" }],
          rows: [
            {
              dimensionValues: [{ value: "/sinlab-study/?a|b" }, { value: "current" }],
              metricValues: [{ value: "1" }],
            },
          ],
        },
        fixture[4],
        fixture[5],
      ],
      periods,
      DEFAULT_LP_PATH_PREFIX
    );
    expect(buildMarkdown(piped, null)).toContain("| /sinlab-study/?a\\|b | 1 | 0 | 新規 |");
  });
});

describe("service account auth", () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();

  it("signs a JWT for the read-only Analytics scope", () => {
    const key = parseServiceAccountKey(
      JSON.stringify({ client_email: "report@example.iam.gserviceaccount.com", private_key: pem })
    );
    const jwt = buildSignedJwt(key, 1_000);
    const [header, claims, signature] = jwt.split(".");
    expect(JSON.parse(Buffer.from(claims, "base64url").toString())).toEqual({
      iss: "report@example.iam.gserviceaccount.com",
      scope: "https://www.googleapis.com/auth/analytics.readonly",
      aud: "https://oauth2.googleapis.com/token",
      iat: 1_000,
      exp: 4_600,
    });
    const verifier = createVerify("RSA-SHA256");
    verifier.update(`${header}.${claims}`);
    expect(verifier.verify(publicKey, Buffer.from(signature, "base64url"))).toBe(true);
  });

  it("does not echo the raw key when it cannot be parsed", () => {
    expect(() => parseServiceAccountKey("not-json SECRET")).toThrow(/^(?!.*SECRET).*$/);
    expect(() => parseServiceAccountKey("{}")).toThrow("client_email");
  });
});

describe("parseArgs", () => {
  it("parses flags and rejects unknown or valueless ones", () => {
    expect(parseArgs(["--dry-run", "--end", "2026-11-28"])).toEqual({
      dryRun: true,
      end: "2026-11-28",
    });
    expect(() => parseArgs(["--end"])).toThrow("値がありません");
    expect(() => parseArgs(["--nope"])).toThrow("不明な引数");
  });
});
