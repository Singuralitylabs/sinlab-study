import { createSign } from "node:crypto";
import { readFileSync } from "node:fs";
import { GoogleGenAI } from "@google/genai";
import { GEMINI_MODEL_CONFIGS } from "../app/constants/gemini";

const GA_DATA_API_BASE = "https://analyticsdata.googleapis.com/v1beta";
const GA_SCOPE = "https://www.googleapis.com/auth/analytics.readonly";
const DEFAULT_TOKEN_URI = "https://oauth2.googleapis.com/token";
const HTTP_TIMEOUT_MS = 30_000;
const GEMINI_TIMEOUT_MS = 60_000;
const GEMINI_SUMMARY_MAX_OUTPUT_TOKENS = 2000;
/** batchRunReports accepts at most 5 requests per call. */
const GA_BATCH_LIMIT = 5;
/** Slack rejects section text over 3000 chars; keep a margin for the ellipsis. */
const SLACK_SECTION_MAX_CHARS = 2900;
const TOP_N = 8;
const DAY_MS = 24 * 60 * 60 * 1000;
/** JST has no DST, so a fixed offset is exact. */
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

/**
 * The measurement ID is shared with the WordPress site, so every report is narrowed to the LP's
 * path; without this, blog and event pages would be counted as LP traffic.
 */
export const DEFAULT_LP_PATH_PREFIX = "/sinlab-study";

/** Event names the LP sends via gtag (LP repo on GitLab). Unknown names are ignored. */
export const LP_EVENTS: readonly { name: string; label: string; isCta: boolean }[] = [
  { name: "free_start_click", label: "無料で始める", isCta: true },
  { name: "trial_signup_click", label: "お試し登録", isCta: true },
  { name: "pricing_cta_click", label: "料金プランのボタン", isCta: true },
  { name: "trial_cta_click", label: "お試し案内へ移動", isCta: false },
  { name: "demo_click", label: "デモを見る", isCta: false },
  { name: "sample_video_click", label: "サンプル動画", isCta: false },
  { name: "course_topics_open", label: "講座の内容を開く", isCta: false },
  { name: "contact_form_submit_success", label: "お問い合わせ送信", isCta: false },
  { name: "sinlab_link_click", label: "シンラボへのリンク", isCta: false },
  { name: "legal_link_click", label: "規約・プライバシーのリンク", isCta: false },
];

export type Period = { startDate: string; endDate: string };
export type ReportPeriods = { current: Period; previous: Period };

export type Pair = { current: number; previous: number };
export type BreakdownRow = { key: string } & Pair;

export type WeeklyReport = {
  periods: ReportPeriods;
  pathPrefix: string;
  totals: {
    sessions: Pair;
    activeUsers: Pair;
    newUsers: Pair;
    screenPageViews: Pair;
    engagementRate: Pair;
  };
  channels: BreakdownRow[];
  sources: BreakdownRow[];
  pages: BreakdownRow[];
  devices: BreakdownRow[];
  events: BreakdownRow[];
  /** Current week ends within GA4's 48h finalization window; set by the caller from "now". */
  mayBeIncomplete?: boolean;
};

const INCOMPLETE_NOTE = "直近 1〜2 日は GA4 の集計が確定前で、少なめに出ることがあります";

/**
 * True when the current week ended less than 2 full days before today (JST). Only then is the
 * "may run low" note shown, so back-filled or mid-week runs do not carry a stale caveat.
 */
export function mayBeIncomplete(periods: ReportPeriods, now: Date): boolean {
  const jstToday = Math.floor((now.getTime() + JST_OFFSET_MS) / DAY_MS) * DAY_MS;
  return jstToday - parseIsoDate(periods.current.endDate) <= 2 * DAY_MS;
}

type GaRow = {
  dimensionValues?: { value?: string }[];
  metricValues?: { value?: string }[];
};

export type GaReportResponse = {
  dimensionHeaders?: { name?: string }[];
  metricHeaders?: { name?: string }[];
  rows?: GaRow[];
};

type GaReportRequest = Record<string, unknown>;

// ---------------------------------------------------------------------------
// Periods

function formatIsoDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function parseIsoDate(value: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error(`日付は YYYY-MM-DD で指定してください: ${value}`);
  }
  const ms = Date.parse(`${value}T00:00:00Z`);
  if (Number.isNaN(ms) || formatIsoDate(ms) !== value) {
    throw new Error(`存在しない日付です: ${value}`);
  }
  return ms;
}

/**
 * Latest Sunday–Saturday week that ended before today (JST), and the week before it. The owner
 * reviews the report at a Sunday 09:00 meeting and wants Saturday included, so the Sunday 08:00
 * run reports the week ending the day before. GA4 needs 24-48h to finalize a day, so the last
 * one or two days of the current week can run low; the Slack note and the Gemini prompt say so.
 * `endDate` (a Saturday) picks an older week instead.
 */
export function computeReportPeriods(now: Date, endDate?: string): ReportPeriods {
  let currentEnd: number;
  if (endDate) {
    currentEnd = parseIsoDate(endDate);
    if (new Date(currentEnd).getUTCDay() !== 6) {
      throw new Error(`--end には土曜日を指定してください: ${endDate}`);
    }
  } else {
    // Shift to JST wall-clock, then truncate to the date so getUTC* reads JST calendar fields.
    const jstToday = Math.floor((now.getTime() + JST_OFFSET_MS) / DAY_MS) * DAY_MS;
    // Days back to the latest Saturday strictly before today: Sunday → 1, Saturday → 7.
    const daysBack = (new Date(jstToday).getUTCDay() + 1) % 7 || 7;
    currentEnd = jstToday - daysBack * DAY_MS;
  }
  const currentStart = currentEnd - 6 * DAY_MS;
  return {
    current: { startDate: formatIsoDate(currentStart), endDate: formatIsoDate(currentEnd) },
    previous: {
      startDate: formatIsoDate(currentStart - 7 * DAY_MS),
      endDate: formatIsoDate(currentEnd - 7 * DAY_MS),
    },
  };
}

// ---------------------------------------------------------------------------
// GA4 requests

function pathFilter(pathPrefix: string) {
  return {
    filter: {
      fieldName: "pagePath",
      stringFilter: { matchType: "BEGINS_WITH", value: pathPrefix },
    },
  };
}

/**
 * Report order is fixed; parseReports() reads responses by index. Names on dateRanges make the
 * auto-added `dateRange` dimension carry "current"/"previous" instead of date_range_0/1.
 */
export function buildReportRequests(periods: ReportPeriods, pathPrefix: string): GaReportRequest[] {
  const dateRanges = [
    { ...periods.current, name: "current" },
    { ...periods.previous, name: "previous" },
  ];
  const lpOnly = pathFilter(pathPrefix);
  const breakdown = (dimension: string, metric: string): GaReportRequest => ({
    dateRanges,
    dimensions: [{ name: dimension }],
    metrics: [{ name: metric }],
    dimensionFilter: lpOnly,
    orderBys: [{ metric: { metricName: metric }, desc: true }],
    limit: 100,
  });
  return [
    {
      dateRanges,
      metrics: [
        { name: "sessions" },
        { name: "activeUsers" },
        { name: "newUsers" },
        { name: "screenPageViews" },
        { name: "engagementRate" },
      ],
      dimensionFilter: lpOnly,
    },
    breakdown("sessionDefaultChannelGroup", "sessions"),
    breakdown("sessionSourceMedium", "sessions"),
    breakdown("pagePath", "screenPageViews"),
    breakdown("deviceCategory", "sessions"),
    {
      dateRanges,
      dimensions: [{ name: "eventName" }],
      metrics: [{ name: "eventCount" }],
      dimensionFilter: {
        andGroup: {
          expressions: [
            lpOnly,
            {
              filter: {
                fieldName: "eventName",
                inListFilter: { values: LP_EVENTS.map((event) => event.name) },
              },
            },
          ],
        },
      },
      limit: 100,
    },
  ];
}

function headerIndex(headers: { name?: string }[] | undefined, name: string): number {
  return (headers ?? []).findIndex((header) => header.name === name);
}

function toNumber(value: string | undefined): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** Rows absent from a range mean zero (GA omits empty rows), not "unknown". */
function readBreakdown(response: GaReportResponse): BreakdownRow[] {
  const rangeIndex = headerIndex(response.dimensionHeaders, "dateRange");
  const keyIndex = (response.dimensionHeaders ?? []).findIndex(
    (header) => header.name !== "dateRange"
  );
  const byKey = new Map<string, BreakdownRow>();
  for (const row of response.rows ?? []) {
    const key = row.dimensionValues?.[keyIndex]?.value ?? "(not set)";
    const range = row.dimensionValues?.[rangeIndex]?.value;
    const value = toNumber(row.metricValues?.[0]?.value);
    const entry = byKey.get(key) ?? { key, current: 0, previous: 0 };
    if (range === "current") entry.current += value;
    else if (range === "previous") entry.previous += value;
    byKey.set(key, entry);
  }
  return [...byKey.values()].sort(
    (a, b) => b.current - a.current || b.previous - a.previous || a.key.localeCompare(b.key)
  );
}

function readTotals(response: GaReportResponse): WeeklyReport["totals"] {
  const rangeIndex = headerIndex(response.dimensionHeaders, "dateRange");
  const metric = (name: string): Pair => {
    const index = headerIndex(response.metricHeaders, name);
    const pair: Pair = { current: 0, previous: 0 };
    for (const row of response.rows ?? []) {
      const range = row.dimensionValues?.[rangeIndex]?.value;
      const value = toNumber(row.metricValues?.[index]?.value);
      if (range === "current") pair.current = value;
      else if (range === "previous") pair.previous = value;
    }
    return pair;
  };
  return {
    sessions: metric("sessions"),
    activeUsers: metric("activeUsers"),
    newUsers: metric("newUsers"),
    screenPageViews: metric("screenPageViews"),
    engagementRate: metric("engagementRate"),
  };
}

export function parseReports(
  responses: GaReportResponse[],
  periods: ReportPeriods,
  pathPrefix: string
): WeeklyReport {
  if (responses.length !== 6) {
    throw new Error(`GA4 のレポート数が想定と違います: ${responses.length}`);
  }
  const [totals, channels, sources, pages, devices, events] = responses;
  const eventRows = readBreakdown(events);
  return {
    periods,
    pathPrefix,
    totals: readTotals(totals),
    channels: readBreakdown(channels),
    sources: readBreakdown(sources),
    pages: readBreakdown(pages),
    devices: readBreakdown(devices),
    // Fixed LP_EVENTS order so the same button sits on the same line every week; a CTA that
    // stopped firing then shows as 0 next to last week's count instead of dropping out.
    events: LP_EVENTS.map(
      (event) =>
        eventRows.find((row) => row.key === event.name) ?? {
          key: event.name,
          current: 0,
          previous: 0,
        }
    ),
  };
}

// ---------------------------------------------------------------------------
// Auth

type ServiceAccountKey = { client_email: string; private_key: string; token_uri?: string };

function base64Url(input: string | Buffer): string {
  return Buffer.from(input).toString("base64url");
}

export function parseServiceAccountKey(raw: string): ServiceAccountKey {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // Never echo the raw value: it is a private key.
    throw new Error("GA_SERVICE_ACCOUNT_KEY が JSON として読めません");
  }
  const key = parsed as Partial<ServiceAccountKey>;
  if (typeof key.client_email !== "string" || typeof key.private_key !== "string") {
    throw new Error("GA_SERVICE_ACCOUNT_KEY に client_email / private_key がありません");
  }
  return {
    client_email: key.client_email,
    private_key: key.private_key,
    token_uri: typeof key.token_uri === "string" ? key.token_uri : undefined,
  };
}

export function buildSignedJwt(key: ServiceAccountKey, nowSeconds: number): string {
  const header = base64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64Url(
    JSON.stringify({
      iss: key.client_email,
      scope: GA_SCOPE,
      aud: key.token_uri ?? DEFAULT_TOKEN_URI,
      iat: nowSeconds,
      exp: nowSeconds + 3600,
    })
  );
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${claims}`);
  return `${header}.${claims}.${base64Url(signer.sign(key.private_key))}`;
}

async function fetchAccessToken(env: NodeJS.ProcessEnv): Promise<string> {
  // A pre-minted token (e.g. Workload Identity Federation) wins, for orgs that forbid JSON keys.
  if (env.GA_ACCESS_TOKEN) return env.GA_ACCESS_TOKEN;
  const raw = env.GA_SERVICE_ACCOUNT_KEY;
  if (!raw) {
    throw new Error("GA_SERVICE_ACCOUNT_KEY（または GA_ACCESS_TOKEN）が未設定です");
  }
  const key = parseServiceAccountKey(raw);
  const response = await fetch(key.token_uri ?? DEFAULT_TOKEN_URI, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: buildSignedJwt(key, Math.floor(Date.now() / 1000)),
    }),
    signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
  });
  if (!response.ok) {
    // Status only: the error body can quote the assertion.
    throw new Error(`アクセストークンの取得に失敗しました: status=${response.status}`);
  }
  const body = (await response.json()) as { access_token?: string };
  if (!body.access_token) throw new Error("アクセストークンが返りませんでした");
  return body.access_token;
}

async function runReports(
  propertyId: string,
  token: string,
  requests: GaReportRequest[]
): Promise<GaReportResponse[]> {
  const results: GaReportResponse[] = [];
  for (let i = 0; i < requests.length; i += GA_BATCH_LIMIT) {
    const response = await fetch(
      `${GA_DATA_API_BASE}/properties/${encodeURIComponent(propertyId)}:batchRunReports`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ requests: requests.slice(i, i + GA_BATCH_LIMIT) }),
        signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
      }
    );
    if (!response.ok) {
      // GA error messages name the property / missing permission, never the token, so they are
      // safe to log and are what a human needs to fix the setup.
      const detail = (await response.text()).slice(0, 500);
      throw new Error(`GA4 Data API がエラーを返しました: status=${response.status} ${detail}`);
    }
    const body = (await response.json()) as { reports?: GaReportResponse[] };
    results.push(...(body.reports ?? []));
  }
  return results;
}

// ---------------------------------------------------------------------------
// Formatting

const numberFormat = new Intl.NumberFormat("ja-JP");

function formatCount(value: number): string {
  return numberFormat.format(Math.round(value));
}

function formatPercent(rate: number): string {
  return `${(rate * 100).toFixed(1)}%`;
}

/** Week-over-week change. Zero baselines get words, not Infinity/NaN. */
export function formatChange(pair: Pair): string {
  if (pair.previous === 0) return pair.current === 0 ? "±0" : "新規";
  const ratio = (pair.current - pair.previous) / pair.previous;
  if (Math.abs(ratio) < 0.0005) return "±0%";
  const sign = ratio > 0 ? "+" : "−";
  return `${sign}${Math.abs(ratio * 100).toFixed(1)}%`;
}

/** Rate change in percentage points; a relative change of a rate is easy to misread. */
function formatPointChange(pair: Pair): string {
  const diff = (pair.current - pair.previous) * 100;
  if (Math.abs(diff) < 0.05) return "±0pt";
  return `${diff > 0 ? "+" : "−"}${Math.abs(diff).toFixed(1)}pt`;
}

export function ctaClicks(report: WeeklyReport): Pair {
  const ctaNames = new Set(LP_EVENTS.filter((event) => event.isCta).map((event) => event.name));
  return report.events
    .filter((row) => ctaNames.has(row.key))
    .reduce(
      (sum, row) => ({ current: sum.current + row.current, previous: sum.previous + row.previous }),
      {
        current: 0,
        previous: 0,
      }
    );
}

export function ctaRate(report: WeeklyReport): Pair {
  const clicks = ctaClicks(report);
  const sessions = report.totals.sessions;
  return {
    current: sessions.current > 0 ? clicks.current / sessions.current : 0,
    previous: sessions.previous > 0 ? clicks.previous / sessions.previous : 0,
  };
}

function shortDate(iso: string): string {
  const [, month, day] = iso.split("-");
  return `${Number(month)}/${Number(day)}`;
}

export function periodLabel(period: Period): string {
  return `${shortDate(period.startDate)}〜${shortDate(period.endDate)}`;
}

function eventLabel(name: string): string {
  return LP_EVENTS.find((event) => event.name === name)?.label ?? name;
}

function topRows(rows: BreakdownRow[], limit = TOP_N): BreakdownRow[] {
  return rows.filter((row) => row.current > 0 || row.previous > 0).slice(0, limit);
}

function breakdownLines(
  rows: BreakdownRow[],
  label: (key: string) => string = (k) => k,
  limit = TOP_N
): string {
  const visible = topRows(rows, limit);
  if (visible.length === 0) return "データなし";
  return visible
    .map(
      (row) =>
        `• ${label(row.key)}: ${formatCount(row.current)}（前週 ${formatCount(row.previous)}, ${formatChange(row)}）`
    )
    .join("\n");
}

function totalsLines(report: WeeklyReport): string {
  const { totals } = report;
  const clicks = ctaClicks(report);
  const rate = ctaRate(report);
  const line = (label: string, pair: Pair) =>
    `• ${label}: *${formatCount(pair.current)}*（前週 ${formatCount(pair.previous)}, ${formatChange(pair)}）`;
  return [
    line("セッション", totals.sessions),
    line("ユーザー", totals.activeUsers),
    line("新規ユーザー", totals.newUsers),
    line("ページ表示回数", totals.screenPageViews),
    `• エンゲージメント率: *${formatPercent(totals.engagementRate.current)}*（前週 ${formatPercent(totals.engagementRate.previous)}, ${formatPointChange(totals.engagementRate)}）`,
    line("登録ボタンのクリック", clicks),
    `• 登録ボタンのクリック率: *${formatPercent(rate.current)}*（前週 ${formatPercent(rate.previous)}, ${formatPointChange(rate)}）`,
  ].join("\n");
}

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/** Slack mrkdwn treats &, <, > as control characters; GA values (paths, sources) are untrusted. */
function escapeSlack(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function section(title: string, body: string) {
  return {
    type: "section",
    text: {
      type: "mrkdwn",
      text: truncate(`*${title}*\n${body}`, SLACK_SECTION_MAX_CHARS),
    },
  };
}

export function buildSlackPayload(report: WeeklyReport, summary: string | null) {
  const { current, previous } = report.periods;
  const esc = (key: string) => escapeSlack(key);
  const ctaNames = LP_EVENTS.filter((event) => event.isCta).map((event) => event.label);
  const blocks: unknown[] = [
    {
      type: "header",
      text: {
        type: "plain_text",
        text: `Sinlab Study LP 週次レポート（${periodLabel(current)}）`,
      },
    },
    {
      type: "context",
      elements: [
        {
          type: "mrkdwn",
          text: `前週 ${periodLabel(previous)} と比較 ・ 対象: ${escapeSlack(report.pathPrefix)} 以下 ・ 登録ボタン = ${ctaNames.join(" / ")}${report.mayBeIncomplete ? ` ・ ${INCOMPLETE_NOTE}` : ""}`,
        },
      ],
    },
    section("全体", totalsLines(report)),
  ];
  if (summary) {
    blocks.push(section("AI の所見", escapeSlack(summary)));
  }
  blocks.push(
    { type: "divider" },
    section("流入チャネル（セッション）", breakdownLines(report.channels, esc)),
    section("参照元 / メディア（セッション）", breakdownLines(report.sources, esc)),
    section("ページ（表示回数）", breakdownLines(report.pages, esc)),
    section("デバイス（セッション）", breakdownLines(report.devices, esc)),
    section(
      "LP のボタン・操作（イベント数）",
      breakdownLines(report.events, eventLabel, LP_EVENTS.length)
    )
  );
  return {
    // Fallback text for notifications and clients that do not render blocks.
    text: `Sinlab Study LP 週次レポート（${periodLabel(current)}）`,
    blocks,
  };
}

function markdownTable(
  rows: BreakdownRow[],
  label: (key: string) => string = (k) => k,
  limit = TOP_N
): string {
  const visible = topRows(rows, limit);
  if (visible.length === 0) return "データなし\n";
  const escapeCell = (text: string) => text.replace(/\|/g, "\\|");
  return [
    "| 項目 | 今週 | 前週 | 前週比 |",
    "|:--|--:|--:|--:|",
    ...visible.map(
      (row) =>
        `| ${escapeCell(label(row.key))} | ${formatCount(row.current)} | ${formatCount(row.previous)} | ${formatChange(row)} |`
    ),
    "",
  ].join("\n");
}

export function buildMarkdown(report: WeeklyReport, summary: string | null): string {
  const { current, previous } = report.periods;
  return [
    `# Sinlab Study LP 週次レポート（${current.startDate} 〜 ${current.endDate}）`,
    "",
    `前週（${previous.startDate} 〜 ${previous.endDate}）と比較。対象: \`${report.pathPrefix}\` 以下のページ。${report.mayBeIncomplete ? `${INCOMPLETE_NOTE}。` : ""}`,
    "",
    "## 全体",
    "",
    totalsLines(report).replace(/^• /gm, "- ").replace(/\*/g, "**"),
    "",
    ...(summary ? ["## AI の所見", "", summary, ""] : []),
    "## 流入チャネル（セッション）",
    "",
    markdownTable(report.channels),
    "## 参照元 / メディア（セッション）",
    "",
    markdownTable(report.sources),
    "## ページ（表示回数）",
    "",
    markdownTable(report.pages),
    "## デバイス（セッション）",
    "",
    markdownTable(report.devices),
    "## LP のボタン・操作（イベント数）",
    "",
    markdownTable(report.events, eventLabel, LP_EVENTS.length),
  ].join("\n");
}

// ---------------------------------------------------------------------------
// Gemini summary

export function buildSummaryPrompt(report: WeeklyReport): string {
  const rate = ctaRate(report);
  const data = {
    period: report.periods,
    totals: report.totals,
    signupButtonClicks: ctaClicks(report),
    signupButtonClickRate: rate,
    channels: topRows(report.channels),
    sourceMedium: topRows(report.sources),
    pages: topRows(report.pages),
    devices: topRows(report.devices),
    events: report.events.map((row) => ({ ...row, label: eventLabel(row.key) })),
  };
  return [
    "あなたは小さなオンライン学習サービスのマーケティング担当です。",
    "次の JSON は、サービス紹介 LP の Google アナリティクス 4 の集計（今週 current / 前週 previous）です。",
    "「登録ボタン」は、無料で始める・お試し登録・料金プランのボタンのクリックの合計です。",
    "これを読んで、日本語で次の 3 つを書いてください。",
    "1. 前週から大きく変わった点（数字を添えて 2〜3 個）",
    "2. 考えられる理由（推測であることが分かる書き方で 1〜2 個）",
    "3. 来週試すとよいこと（具体的に 1〜2 個）",
    "条件: 全体で 400 字以内。見出しは「変化」「理由の推測」「次に試すこと」。箇条書きは「- 」で始める。",
    "Markdown の太字・表・リンクは使わない。セッションが少ない週は、差が偶然の範囲かもしれないと一言添える。",
    ...(report.mayBeIncomplete
      ? [
          "今週の最後の 1〜2 日は GA4 の集計が確定前で少なめに出ることがあるので、小さな減少を理由に強く結論づけない。",
        ]
      : []),
    "",
    JSON.stringify(data),
  ].join("\n");
}

/**
 * Summary is optional: a missing key or any Gemini failure returns null so the numbers still
 * reach Slack. Models are tried in the app's configured order.
 */
async function generateSummary(
  report: WeeklyReport,
  apiKey: string | undefined
): Promise<string | null> {
  if (!apiKey) {
    console.warn("GA_REPORT_GEMINI_API_KEY が未設定のため、AI の所見を省略します");
    return null;
  }
  const ai = new GoogleGenAI({ apiKey });
  const prompt = buildSummaryPrompt(report);
  for (const model of GEMINI_MODEL_CONFIGS) {
    try {
      const response = await ai.models.generateContent({
        model: model.name,
        contents: prompt,
        config: {
          maxOutputTokens: GEMINI_SUMMARY_MAX_OUTPUT_TOKENS,
          temperature: 0.3,
          responseMimeType: "text/plain",
          thinkingConfig: { thinkingLevel: model.thinkingLevel },
          abortSignal: AbortSignal.timeout(GEMINI_TIMEOUT_MS),
        },
      });
      const text = response.text?.trim();
      if (text) return text;
      console.warn(`Gemini（${model.name}）の応答が空でした`);
    } catch (error) {
      // SDK errors carry status/message only, not the key.
      const message = error instanceof Error ? error.message : "unknown error";
      console.warn(`Gemini（${model.name}）の呼び出しに失敗しました: ${message.slice(0, 300)}`);
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Slack

async function postToSlack(webhookUrl: string, payload: unknown): Promise<void> {
  const response = await fetch(webhookUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
  });
  if (!response.ok) {
    // The webhook URL is the credential; never include it in the message.
    const detail = (await response.text()).slice(0, 200);
    throw new Error(`Slack への投稿に失敗しました: status=${response.status} ${detail}`);
  }
}

// ---------------------------------------------------------------------------
// CLI

type CliOptions = { dryRun: boolean; fixture?: string; end?: string };

export function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = { dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--dry-run") options.dryRun = true;
    else if (arg === "--fixture" || arg === "--end") {
      const value = argv[i + 1];
      if (!value || value.startsWith("--")) throw new Error(`${arg} に値がありません`);
      if (arg === "--fixture") options.fixture = value;
      else options.end = value;
      i++;
    } else {
      throw new Error(`不明な引数です: ${arg}`);
    }
  }
  return options;
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  const env = process.env;
  const pathPrefix = env.GA_LP_PATH_PREFIX || DEFAULT_LP_PATH_PREFIX;
  const periods = computeReportPeriods(new Date(), options.end);

  let responses: GaReportResponse[];
  if (options.fixture) {
    responses = JSON.parse(readFileSync(options.fixture, "utf8")) as GaReportResponse[];
  } else {
    const propertyId = env.GA4_PROPERTY_ID;
    if (!propertyId || !/^\d+$/.test(propertyId)) {
      throw new Error("GA4_PROPERTY_ID（数字のプロパティ ID）が未設定か形式が違います");
    }
    const token = await fetchAccessToken(env);
    responses = await runReports(propertyId, token, buildReportRequests(periods, pathPrefix));
  }

  const report = {
    ...parseReports(responses, periods, pathPrefix),
    mayBeIncomplete: mayBeIncomplete(periods, new Date()),
  };
  const summary = await generateSummary(report, env.GA_REPORT_GEMINI_API_KEY);
  if (options.dryRun) {
    console.log(buildMarkdown(report, summary));
    console.log(JSON.stringify(buildSlackPayload(report, summary), null, 2));
    return;
  }

  const webhookUrl = env.GA_REPORT_SLACK_WEBHOOK_URL;
  if (!webhookUrl) throw new Error("GA_REPORT_SLACK_WEBHOOK_URL が未設定です");
  await postToSlack(webhookUrl, buildSlackPayload(report, summary));
  console.log(`Slack に送信しました（${periods.current.startDate} 〜 ${periods.current.endDate}）`);
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : "unknown error";
    console.error(message);
    process.exit(1);
  });
}
