import { ApiError } from "@google/genai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  GEMINI_ALTERNATE_MODEL_NAME,
  GEMINI_API_KEY_ENV,
  GEMINI_API_KEY_TRIAL_ENV,
  GEMINI_MAX_CODE_LENGTH,
  GEMINI_MAX_OUTPUT_TOKENS,
  GEMINI_MAX_RETRIES,
  GEMINI_MODEL_CONFIGS,
  GEMINI_MODEL_NAME,
  GEMINI_REQUEST_TIMEOUT_MS,
  GEMINI_RETRY_BASE_DELAY_MS,
  GEMINI_RETRY_MIN_ATTEMPT_MS,
  GEMINI_TEMPERATURE,
  GEMINI_THINKING_LEVEL,
  GEMINI_TOTAL_BUDGET_MS,
} from "@/app/constants/gemini";
import { REVIEW_MAX_ANNOTATIONS } from "@/app/constants/grading";
import { USER_STATUS } from "@/app/constants/user";

const { generateContentMock, GoogleGenAIMock } = vi.hoisted(() => {
  const generateContentMock = vi.fn();
  const GoogleGenAIMock = vi.fn(function googleGenAI() {
    return { models: { generateContent: generateContentMock } };
  });
  return { generateContentMock, GoogleGenAIMock };
});

vi.mock("@google/genai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@google/genai")>();
  return {
    ...actual,
    GoogleGenAI: GoogleGenAIMock,
  };
});

import {
  buildRubricDraftPrompt,
  buildUserPrompt,
  classifyGeminiFailure,
  generateGradingRubricDraft,
  generateReview,
  isRateLimitError,
  isRetryableError,
  isTimeoutError,
  parseReviewResponse,
  ReviewGenerationError,
  RUBRIC_DRAFT_SYSTEM_PROMPT,
  redactApiKey,
  resolveGeminiApiKey,
  resolveGeminiKeyType,
  SYSTEM_PROMPT,
  toUserFacingErrorMessage,
} from "@/app/services/api/gemini";

const MEMBER_KEY = "member-api-key";
const TRIAL_KEY = "trial-api-key";

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv(GEMINI_API_KEY_ENV, "");
  vi.stubEnv(GEMINI_API_KEY_TRIAL_ENV, "");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("resolveGeminiApiKey", () => {
  it("active は会員用キーを返す（コミュニティ/一般有料の差はない）", () => {
    vi.stubEnv(GEMINI_API_KEY_ENV, MEMBER_KEY);
    vi.stubEnv(GEMINI_API_KEY_TRIAL_ENV, TRIAL_KEY);

    expect(resolveGeminiApiKey(USER_STATUS.ACTIVE)).toBe(MEMBER_KEY);
  });

  it("active で会員用キーのみでもそのキーを返す", () => {
    vi.stubEnv(GEMINI_API_KEY_ENV, MEMBER_KEY);

    expect(resolveGeminiApiKey(USER_STATUS.ACTIVE)).toBe(MEMBER_KEY);
  });

  it("active で会員用キー未設定ならお試し用キーがあっても undefined", () => {
    vi.stubEnv(GEMINI_API_KEY_TRIAL_ENV, TRIAL_KEY);

    expect(resolveGeminiApiKey(USER_STATUS.ACTIVE)).toBeUndefined();
  });

  it("trial はお試し用キーを返す", () => {
    vi.stubEnv(GEMINI_API_KEY_ENV, MEMBER_KEY);
    vi.stubEnv(GEMINI_API_KEY_TRIAL_ENV, TRIAL_KEY);

    expect(resolveGeminiApiKey(USER_STATUS.TRIAL)).toBe(TRIAL_KEY);
  });

  it("trial でお試し用キー未設定なら会員用キーにフォールバックする", () => {
    vi.stubEnv(GEMINI_API_KEY_ENV, MEMBER_KEY);

    expect(resolveGeminiApiKey(USER_STATUS.TRIAL)).toBe(MEMBER_KEY);
  });

  it("trial でお試し用キーが空文字なら会員用キーにフォールバックする", () => {
    vi.stubEnv(GEMINI_API_KEY_ENV, MEMBER_KEY);
    vi.stubEnv(GEMINI_API_KEY_TRIAL_ENV, "");

    expect(resolveGeminiApiKey(USER_STATUS.TRIAL)).toBe(MEMBER_KEY);
  });

  it("trial でお試し用キーのみならそのキーを返す", () => {
    vi.stubEnv(GEMINI_API_KEY_TRIAL_ENV, TRIAL_KEY);

    expect(resolveGeminiApiKey(USER_STATUS.TRIAL)).toBe(TRIAL_KEY);
  });

  it("trial で両方未設定なら undefined", () => {
    expect(resolveGeminiApiKey(USER_STATUS.TRIAL)).toBeUndefined();
  });

  it("rejected / null はキーを返さない", () => {
    vi.stubEnv(GEMINI_API_KEY_ENV, MEMBER_KEY);
    vi.stubEnv(GEMINI_API_KEY_TRIAL_ENV, TRIAL_KEY);

    expect(resolveGeminiApiKey(USER_STATUS.REJECTED)).toBeUndefined();
    expect(resolveGeminiApiKey(null)).toBeUndefined();
  });
});

describe("resolveGeminiKeyType", () => {
  it("お試し用キーがあるお試しユーザーだけ trial、それ以外は member（resolveGeminiApiKey と同じ振り分け）", () => {
    vi.stubEnv(GEMINI_API_KEY_TRIAL_ENV, TRIAL_KEY);
    expect(resolveGeminiKeyType(USER_STATUS.TRIAL)).toBe("trial");
    expect(resolveGeminiKeyType(USER_STATUS.ACTIVE)).toBe("member");
    vi.stubEnv(GEMINI_API_KEY_TRIAL_ENV, "");
    expect(resolveGeminiKeyType(USER_STATUS.TRIAL)).toBe("member");
  });
});

describe("classifyGeminiFailure", () => {
  const apiError = (status: number, message = "{}") => new ApiError({ message, status });

  it("キーの誤りは 400 の本文か 401 で見分ける", () => {
    const body =
      '{"error":{"code":400,"message":"API key not valid. Please pass a valid API key.","status":"INVALID_ARGUMENT"}}';
    expect(classifyGeminiFailure(apiError(400, body))).toBe("api_key_invalid");
    expect(classifyGeminiFailure(apiError(400, '{"reason":"API_KEY_INVALID"}'))).toBe(
      "api_key_invalid"
    );
    expect(classifyGeminiFailure(apiError(401))).toBe("api_key_invalid");
  });

  it("402・403 は権限・支払い、429 は上限、404 はモデル、その他の 400 は不正なリクエスト", () => {
    expect(classifyGeminiFailure(apiError(402))).toBe("permission_or_billing");
    expect(classifyGeminiFailure(apiError(403))).toBe("permission_or_billing");
    expect(classifyGeminiFailure(apiError(429))).toBe("quota_exceeded");
    expect(classifyGeminiFailure(apiError(404))).toBe("model_not_found");
    expect(classifyGeminiFailure(apiError(400, '{"message":"Invalid JSON payload"}'))).toBe(
      "bad_request"
    );
  });

  it("5xx は混雑、タイムアウトはタイムアウト、それ以外は不明", () => {
    expect(classifyGeminiFailure(apiError(500))).toBe("overloaded");
    expect(classifyGeminiFailure(apiError(503))).toBe("overloaded");
    expect(classifyGeminiFailure(apiError(504))).toBe("overloaded");
    expect(classifyGeminiFailure(new DOMException("aborted", "AbortError"))).toBe("timeout");
    expect(classifyGeminiFailure(new Error("fetch failed"))).toBe("unknown");
    expect(classifyGeminiFailure(undefined)).toBe("unknown");
    expect(classifyGeminiFailure(apiError(409))).toBe("unknown");
  });
});

describe("isRateLimitError", () => {
  it("ApiError の status が 429 なら true", () => {
    expect(isRateLimitError(new ApiError({ message: "quota", status: 429 }))).toBe(true);
  });

  it("ApiError でも 429 以外は false", () => {
    expect(isRateLimitError(new ApiError({ message: "server", status: 500 }))).toBe(false);
  });

  it("メッセージに 429 を含む通常の Error は false（型ベース判定）", () => {
    expect(isRateLimitError(new Error("429 Too Many Requests"))).toBe(false);
  });

  it("Error 以外は false", () => {
    expect(isRateLimitError({ status: 429 })).toBe(false);
    expect(isRateLimitError(null)).toBe(false);
  });
});

describe("isRetryableError", () => {
  it.each([429, 500, 503])("ApiError の status が %i なら true（一時的なエラー）", (status) => {
    expect(isRetryableError(new ApiError({ message: "transient", status }))).toBe(true);
  });

  it.each([400, 401, 403, 404, 504])("ApiError でも %i は false（恒久的なエラー）", (status) => {
    expect(isRetryableError(new ApiError({ message: "permanent", status }))).toBe(false);
  });

  it("ApiError 以外は false（型ベース判定）", () => {
    expect(isRetryableError(new Error("503 Service Unavailable"))).toBe(false);
    expect(isRetryableError({ status: 503 })).toBe(false);
    expect(isRetryableError(null)).toBe(false);
  });
});

describe("toUserFacingErrorMessage", () => {
  const rawBody = JSON.stringify({
    error: {
      code: 503,
      message: "This model is currently experiencing high demand.",
      status: "UNAVAILABLE",
    },
  });

  it("503 / 500 は混雑の案内にし、API応答の生JSONを含めない", () => {
    for (const status of [500, 503]) {
      const message = toUserFacingErrorMessage(new ApiError({ message: rawBody, status }));
      expect(message).toBe("AIが混み合っています。しばらく時間を置いてから再試行してください。");
      expect(message).not.toContain("{");
    }
  });

  it("400 などの ApiError もステータスコードのみを示し、生JSON・キーを含めない", () => {
    const message = toUserFacingErrorMessage(
      new ApiError({
        message: `{"error":{"code":400,"message":"bad ${MEMBER_KEY}"}}`,
        status: 400,
      })
    );
    expect(message).toBe("AIレビューの生成中にエラーが発生しました（コード: 400）。");
  });

  it("ApiError でないエラー（ネットワーク断など）も固定の日本語文言にし、元のメッセージを含めない", () => {
    for (const error of [new TypeError("fetch failed"), new Error("ECONNRESET"), "boom", null]) {
      expect(toUserFacingErrorMessage(error)).toBe(
        "AIレビューの生成中にエラーが発生しました。しばらく時間を置いてから再試行してください。"
      );
    }
  });
});

describe("isTimeoutError", () => {
  it("DOMException(AbortError) は true（SDK内部のAbortControllerがreasonなしでabortするため）", () => {
    expect(isTimeoutError(new DOMException("The operation was aborted.", "AbortError"))).toBe(true);
  });

  it("DOMException(TimeoutError) も true（SDKがreason付きでabortするようになった場合の保険）", () => {
    expect(isTimeoutError(new DOMException("timed out", "TimeoutError"))).toBe(true);
  });

  it("名前が異なる DOMException や通常の Error は false", () => {
    expect(isTimeoutError(new DOMException("aborted", "SyntaxError"))).toBe(false);
    expect(isTimeoutError(new Error("timeout"))).toBe(false);
    expect(isTimeoutError(null)).toBe(false);
  });
});

describe("buildUserPrompt", () => {
  it("URL提出のプロンプトを組み立てる", () => {
    const prompt = buildUserPrompt("フォームを作る", {
      type: "url",
      content: "https://example.com/work",
    });

    expect(prompt).toContain("## 課題内容\nフォームを作る");
    expect(prompt).toContain("## 提出内容（URL）\nhttps://example.com/work");
    expect(prompt).toContain("URL提出のため");
    expect(prompt).not.toContain("## 模範回答");
  });

  it("模範回答がある場合はセクションを挿入する", () => {
    const prompt = buildUserPrompt(
      "課題",
      { type: "url", content: "https://example.com" },
      "これが模範"
    );

    expect(prompt).toContain("## 模範回答\nこれが模範");
  });

  it("単一ファイル（ファイル名なし）はコードフェンスのみ", () => {
    const prompt = buildUserPrompt("課題", {
      type: "code",
      files: [{ filename: "", language: "", content: "const x = 1;" }],
    });

    expect(prompt).toContain("## 提出コード\n### ファイル1\n```\n1 | const x = 1;\n```");
  });

  it("単一ファイル（ファイル名なし）に言語があればコードフェンスに付ける", () => {
    const prompt = buildUserPrompt("課題", {
      type: "code",
      files: [{ filename: "", language: "sql", content: "SELECT 1;" }],
    });

    expect(prompt).toContain("## 提出コード\n### ファイル1\n```sql\n1 | SELECT 1;\n```");
  });

  it("単一ファイルの gas は Markdown で通じる javascript としてフェンスに付ける", () => {
    const prompt = buildUserPrompt("課題", {
      type: "code",
      files: [{ filename: "", language: "gas", content: "function main() {}" }],
    });

    expect(prompt).toContain(
      "## 提出コード\n### ファイル1\n```javascript\n1 | function main() {}\n```"
    );
  });

  it("単一ファイルの言語が既知の値でなければコードフェンスに付けない（フェンスを壊さない）", () => {
    const prompt = buildUserPrompt("課題", {
      type: "code",
      files: [{ filename: "", language: "sql\n```", content: "SELECT 1;" }],
    });

    expect(prompt).toContain("## 提出コード\n### ファイル1\n```\n1 | SELECT 1;\n```");
  });

  it("コード中のバッククォートより長いフェンスで囲み、提出内容でフェンスが閉じないようにする", () => {
    const readme = "# 手順\n```bash\nnpm install\n```\n以降の文";
    const single = buildUserPrompt("課題", {
      type: "code",
      files: [{ filename: "", language: "markdown", content: readme }],
    });
    expect(single).toContain(
      "## 提出コード\n### ファイル1\n````markdown\n1 | # 手順\n2 | ```bash\n3 | npm install\n4 | ```\n5 | 以降の文\n````"
    );

    const multi = buildUserPrompt("課題", {
      type: "code",
      files: [
        { filename: "README.md", language: "markdown", content: "````js\nx\n````" },
        { filename: "main.js", language: "javascript", content: "const a = 1;" },
      ],
    });
    expect(multi).toContain("### README.md (markdown)\n`````\n1 | ````js\n2 | x\n3 | ````\n`````");
    expect(multi).toContain("### main.js (javascript)\n```\n1 | const a = 1;\n```");
  });

  it("単一ファイル（ファイル名なし）は上限を超えた分を省略する", () => {
    const content = "a".repeat(GEMINI_MAX_CODE_LENGTH + 12);
    const prompt = buildUserPrompt("課題", {
      type: "code",
      files: [{ filename: "", language: "", content }],
    });

    expect(prompt).toContain("a".repeat(GEMINI_MAX_CODE_LENGTH));
    expect(prompt).toContain(`... (12文字省略)`);
    expect(prompt).not.toContain(content);
  });

  it("複数ファイルもファイルごとに上限を超えた分を省略する", () => {
    const long = "b".repeat(GEMINI_MAX_CODE_LENGTH + 5);
    const prompt = buildUserPrompt("課題", {
      type: "code",
      files: [
        { filename: "README.md", language: "markdown", content: long },
        { filename: "main.js", language: "javascript", content: "const a = 1;" },
      ],
    });

    expect(prompt).toContain(`1 | ${"b".repeat(GEMINI_MAX_CODE_LENGTH)}\n\n... (5文字省略)`);
    expect(prompt).not.toContain(long);
    expect(prompt).toContain("### main.js (javascript)\n```\n1 | const a = 1;\n```");
  });

  it("複数ファイルはファイル名・言語付きで並べる", () => {
    const prompt = buildUserPrompt("課題", {
      type: "code",
      files: [
        { filename: "コード.gs", language: "javascript", content: "function main() {}" },
        { filename: "index.html", language: "html", content: "<p>hi</p>" },
      ],
    });

    expect(prompt).toContain("### コード.gs (javascript)\n```\n1 | function main() {}\n```");
    expect(prompt).toContain("### index.html (html)\n```\n1 | <p>hi</p>\n```");
  });

  it("初期コードがあるときは ## 初期コード を入れ、書き足し部分を中心に評価する旨を書く", () => {
    const prompt = buildUserPrompt(
      "課題",
      {
        type: "code",
        files: [
          { filename: "index.html", language: "html", content: "<div class='cards'>x</div>" },
        ],
      },
      null,
      null,
      [{ filename: "index.html", language: "html", content: '<div class="cards"></div>' }]
    );

    expect(prompt).toContain("## 初期コード");
    expect(prompt).toContain("書き足した・変更した部分を中心に評価");
    expect(prompt).toContain('<div class="cards"></div>');
    expect(prompt.indexOf("## 初期コード")).toBeLessThan(prompt.indexOf("## 提出コード"));
  });

  it("初期コードが無いときは ## 初期コード を入れない（既存挙動）", () => {
    const prompt = buildUserPrompt("課題", {
      type: "code",
      files: [{ filename: "", language: "", content: "const x = 1;" }],
    });
    expect(prompt).not.toContain("## 初期コード");
  });
});

describe("redactApiKey", () => {
  it("メッセージ中の API キーを伏せる", () => {
    expect(redactApiKey(`invalid ${MEMBER_KEY} key`, MEMBER_KEY)).toBe("invalid [redacted] key");
  });

  it("キーを含まない場合はそのまま返す", () => {
    expect(redactApiKey("no secret", MEMBER_KEY)).toBe("no secret");
  });
});

const RUBRIC = {
  version: 3,
  requirements: [
    { key: "r1", name: "フォームがある", description: "入力欄と送信ボタン" },
    { key: "r2", name: "検証する", description: "" },
  ],
};

const CODE_SUBMISSION = {
  type: "code" as const,
  files: [{ filename: "", language: "", content: "const x = 1;" }],
};

function rubricResponse(overrides: Record<string, unknown> = {}) {
  return JSON.stringify({
    requirements: [
      { key: "r1", status: "met", comment: "ok" },
      { key: "r2", status: "partial", comment: "一部" },
    ],
    code_quality: { level: "good", comment: "読みやすい" },
    suggestions: ["a"],
    advice: "次へ",
    ...overrides,
  });
}

describe("buildUserPrompt (行番号・ヒントの方針, #610)", () => {
  it("提出コードには桁をそろえた行番号を付け、初期コードには付けない", () => {
    const content = Array.from({ length: 10 }, (_, i) => `line${i + 1}`).join("\n");
    const prompt = buildUserPrompt(
      "課題",
      { type: "code", files: [{ filename: "main.py", language: "python", content }] },
      null,
      null,
      [{ filename: "main.py", language: "python", content: "    pass" }]
    );
    expect(prompt).toContain(" 1 | line1\n 2 | line2");
    expect(prompt).toContain("10 | line10");
    expect(prompt).toContain("```\n    pass\n```");
  });

  it("codeExamples が false のときだけ、コードを書かない方針を入れる", () => {
    const withCode = buildUserPrompt("課題", CODE_SUBMISSION, null, RUBRIC);
    const withoutCode = buildUserPrompt("課題", CODE_SUBMISSION, null, RUBRIC, null, false);
    expect(withCode).not.toContain("## ヒントの書き方");
    expect(withoutCode).toContain("## ヒントの書き方");
    expect(withoutCode).toContain("書き直したコードを書かないでください");
  });

  it("URL 提出には方針を入れない", () => {
    const prompt = buildUserPrompt(
      "課題",
      { type: "url", content: "https://e.com" },
      null,
      null,
      null,
      false
    );
    expect(prompt).not.toContain("## ヒントの書き方");
  });
});

describe("buildUserPrompt (採点基準)", () => {
  it("採点基準がある場合は key と名前を列挙し、AI に key の変更を禁じる", () => {
    const prompt = buildUserPrompt("課題", CODE_SUBMISSION, null, RUBRIC);

    expect(prompt).toContain("## 採点基準（要件）");
    expect(prompt).toContain("key: r1 / 名前: フォームがある / 説明: 入力欄と送信ボタン");
    expect(prompt).toContain("key: r2 / 名前: 検証する");
    expect(prompt).not.toContain("名前: 検証する / 説明");
    expect(prompt).toContain("key を追加・変更・省略しないでください");
  });

  it("採点基準がないコード提出は要件の推測を指示する", () => {
    const prompt = buildUserPrompt("課題", CODE_SUBMISSION);

    expect(prompt).toContain("採点基準は未設定です");
    expect(prompt).not.toContain("## 採点基準（要件）");
  });

  it("URL 提出には採点基準セクションを入れない", () => {
    const prompt = buildUserPrompt("課題", { type: "url", content: "https://e.com" }, null, RUBRIC);

    expect(prompt).not.toContain("採点基準");
  });
});

describe("parseReviewResponse", () => {
  it("指摘箇所は提出ファイルの行に合うものだけ残し、ヒントは partial / unmet だけ残す（#610）", () => {
    const text = rubricResponse({
      requirements: [
        { key: "r1", status: "met", comment: "ok", hint: "不要" },
        { key: "r2", status: "partial", comment: "一部", hint: "```js\nif (!x) return;\n```" },
      ],
      annotations: [
        { file: "ファイル1", start_line: 1, end_line: 1, comment: "ここ", requirement_key: "r2" },
        { file: "ファイル1", start_line: 9, end_line: 9, comment: "範囲外" },
        { file: "other.js", start_line: 1, end_line: 1, comment: "無いファイル" },
      ],
    });

    const result = parseReviewResponse(text, "rubric", RUBRIC, CODE_SUBMISSION.files);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.reviewJson.requirements[0]).not.toHaveProperty("hint");
      expect(result.reviewJson.requirements[1].hint).toBe("```js\nif (!x) return;\n```");
      expect(result.reviewJson.annotations).toEqual([
        { file: "ファイル1", start_line: 1, end_line: 1, comment: "ここ", requirement_key: "r2" },
      ]);
    }
  });

  it("指摘箇所が壊れていてもレビュー自体は成功する（再生成しない）", () => {
    const text = rubricResponse({ annotations: "broken" });
    const result = parseReviewResponse(text, "rubric", RUBRIC, CODE_SUBMISSION.files);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.reviewJson.annotations).toEqual([]);
    }
  });

  it("estimated でもヒントと指摘箇所を整える", () => {
    const text = JSON.stringify({
      requirements: [{ key: "r1", name: "要件A", status: "unmet", comment: "c", hint: "手順" }],
      code_quality: { level: "fair", comment: "c" },
      suggestions: [],
      advice: "a",
      annotations: [
        { file: "ファイル1", start_line: 1, end_line: 1, comment: "x", requirement_key: "r1" },
      ],
    });
    const result = parseReviewResponse(text, "estimated", null, CODE_SUBMISSION.files);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.reviewJson.requirements[0].hint).toBe("手順");
      expect(result.reviewJson.annotations).toHaveLength(1);
    }
  });

  it("rubric: 名前は採点基準から補い、基準の並び順に揃える", () => {
    const text = rubricResponse({
      requirements: [
        { key: "r2", status: "unmet", comment: "x" },
        { key: "r1", status: "met", comment: "y" },
      ],
    });

    const result = parseReviewResponse(text, "rubric", RUBRIC);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.reviewJson.requirements.map((r) => [r.key, r.name, r.status])).toEqual([
        ["r1", "フォームがある", "met"],
        ["r2", "検証する", "unmet"],
      ]);
    }
  });

  it("JSON として不正なら失敗", () => {
    expect(parseReviewResponse("not json", "rubric", RUBRIC)).toMatchObject({ ok: false });
  });

  it.each([undefined, "", "  "])("本文が空（%j）なら失敗", (text) => {
    expect(parseReviewResponse(text, "rubric", RUBRIC)).toMatchObject({ ok: false });
  });

  it("採点基準にない key は失敗", () => {
    const text = rubricResponse({
      requirements: [
        { key: "r1", status: "met", comment: "a" },
        { key: "r9", status: "met", comment: "b" },
      ],
    });
    expect(parseReviewResponse(text, "rubric", RUBRIC)).toMatchObject({ ok: false });
  });

  it("要件が不足・過剰・重複していたら失敗", () => {
    const one = rubricResponse({ requirements: [{ key: "r1", status: "met", comment: "a" }] });
    const three = rubricResponse({
      requirements: [
        { key: "r1", status: "met", comment: "a" },
        { key: "r2", status: "met", comment: "a" },
        { key: "r2", status: "met", comment: "a" },
      ],
    });
    const dup = rubricResponse({
      requirements: [
        { key: "r1", status: "met", comment: "a" },
        { key: "r1", status: "met", comment: "a" },
      ],
    });
    expect(parseReviewResponse(one, "rubric", RUBRIC).ok).toBe(false);
    expect(parseReviewResponse(three, "rubric", RUBRIC).ok).toBe(false);
    expect(parseReviewResponse(dup, "rubric", RUBRIC).ok).toBe(false);
  });

  it("改善提案が上限を超えたら失敗", () => {
    expect(
      parseReviewResponse(rubricResponse({ suggestions: ["a", "b", "c"] }), "rubric", RUBRIC).ok
    ).toBe(false);
  });

  it("status が列挙外なら失敗", () => {
    const text = rubricResponse({
      requirements: [
        { key: "r1", status: "great", comment: "a" },
        { key: "r2", status: "met", comment: "a" },
      ],
    });
    expect(parseReviewResponse(text, "rubric", RUBRIC).ok).toBe(false);
  });

  it("estimated: AI が付けた key と name を使う", () => {
    const text = JSON.stringify({
      requirements: [{ key: "r1", name: "要件A", status: "met", comment: "c" }],
      code_quality: { level: "fair", comment: "c" },
      suggestions: [],
      advice: "a",
    });

    const result = parseReviewResponse(text, "estimated", null);

    expect(result.ok && result.reviewJson.requirements[0].name).toBe("要件A");
  });

  it("none: 品質レベルは fair に固定し、要件は空にする", () => {
    const text = JSON.stringify({
      code_quality: { comment: "URL形式は妥当" },
      suggestions: ["x"],
      advice: "a",
      // Extra number written by the AI must never leak into the result.
      score: 99,
    });

    const result = parseReviewResponse(text, "none", null);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.reviewJson.requirements).toEqual([]);
      expect(result.reviewJson.code_quality.level).toBe("fair");
      expect(JSON.stringify(result.reviewJson)).not.toContain("99");
    }
  });
});

describe("generateReview", () => {
  const calledModels = () => generateContentMock.mock.calls.map((call) => call[0].model as string);

  const baseParams = {
    exerciseInstructions: "ログイン画面を作る",
    submission: CODE_SUBMISSION,
    referenceAnswer: null,
    gradingRubric: RUBRIC,
    apiKey: MEMBER_KEY,
  };

  it("構造化JSON設定で呼び、点数はコードが計算して返す（rubric）", async () => {
    generateContentMock.mockResolvedValue({
      text: rubricResponse(),
      usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 40, thoughtsTokenCount: 300 },
    });

    const result = await generateReview(baseParams);

    expect(GoogleGenAIMock).toHaveBeenCalledWith({ apiKey: MEMBER_KEY });
    expect(generateContentMock).toHaveBeenCalledWith({
      model: GEMINI_MODEL_NAME,
      contents: buildUserPrompt("ログイン画面を作る", CODE_SUBMISSION, null, RUBRIC),
      config: {
        systemInstruction: SYSTEM_PROMPT,
        maxOutputTokens: GEMINI_MAX_OUTPUT_TOKENS,
        temperature: GEMINI_TEMPERATURE,
        responseMimeType: "application/json",
        responseSchema: expect.objectContaining({ type: "OBJECT" }),
        thinkingConfig: { thinkingLevel: GEMINI_THINKING_LEVEL },
        abortSignal: expect.any(AbortSignal),
      },
    });
    expect(GEMINI_TEMPERATURE).toBe(0);
    // (1 + 0.5) / 2 * 80 + good(1) * 20 = 80
    expect(result).toMatchObject({
      scoreKind: "rubric",
      rubricVersion: 3,
      overallScore: 80,
      passed: true,
      modelUsed: GEMINI_MODEL_NAME,
      promptTokens: 120,
      completionTokens: 40,
      thoughtsTokens: 300,
    });
    expect(result.reviewContent).toContain("**80/100**");
    expect(JSON.stringify(result)).not.toContain(MEMBER_KEY);
  });

  it("responseSchema は採点基準の key を enum で縛り、件数を固定する", async () => {
    generateContentMock.mockResolvedValue({ text: rubricResponse() });

    await generateReview(baseParams);

    const schema = generateContentMock.mock.calls[0][0].config.responseSchema;
    expect(schema.properties.requirements.minItems).toBe("2");
    expect(schema.properties.requirements.maxItems).toBe("2");
    expect(schema.properties.requirements.items.properties.key.enum).toEqual(["r1", "r2"]);
    expect(schema.properties.suggestions.maxItems).toBe("2");
  });

  it("responseSchema の指摘箇所はファイル名を enum で縛り、件数に上限を付ける（#610）", async () => {
    generateContentMock.mockResolvedValue({ text: rubricResponse() });

    await generateReview({
      ...baseParams,
      submission: {
        type: "code",
        files: [
          { filename: "a.js", language: "javascript", content: "1" },
          { filename: "", language: "", content: "2" },
        ],
      },
    });

    const schema = generateContentMock.mock.calls[0][0].config.responseSchema;
    expect(schema.required).toContain("annotations");
    expect(schema.properties.annotations.maxItems).toBe(String(REVIEW_MAX_ANNOTATIONS));
    expect(schema.properties.annotations.items.properties.file.enum).toEqual(["a.js", "ファイル2"]);
    expect(schema.properties.requirements.items.properties.hint).toBeDefined();
    expect(schema.properties.requirements.items.required).not.toContain("hint");
  });

  it("長いファイルは、送った行のうち途中で切れた行より後への指摘を捨てる", async () => {
    const line = "x".repeat(99);
    const lineCount = Math.ceil(GEMINI_MAX_CODE_LENGTH / 100) + 5;
    const content = Array.from({ length: lineCount }, () => line).join("\n");
    const lastFull = Math.floor(GEMINI_MAX_CODE_LENGTH / 100);
    generateContentMock.mockResolvedValue({
      text: rubricResponse({
        annotations: [
          { file: "ファイル1", start_line: lastFull, end_line: lastFull, comment: "残る" },
          {
            file: "ファイル1",
            start_line: lastFull + 1,
            end_line: lastFull + 1,
            comment: "途中の行",
          },
          {
            file: "ファイル1",
            start_line: lineCount,
            end_line: lineCount,
            comment: "見ていない行",
          },
        ],
      }),
    });

    const result = await generateReview({
      ...baseParams,
      submission: { type: "code", files: [{ filename: "", language: "", content }] },
    });

    expect(result.reviewJson.annotations?.map((item) => item.comment)).toEqual(["残る"]);
    expect(generateContentMock.mock.calls[0][0].contents).toMatch(
      /\n\n\.\.\. \(\d+文字省略\)\n```/
    );
  });

  it("codeExamples: false はプロンプトに方針を入れる", async () => {
    generateContentMock.mockResolvedValue({ text: rubricResponse() });

    await generateReview({ ...baseParams, codeExamples: false });

    expect(generateContentMock.mock.calls[0][0].contents).toContain("## ヒントの書き方");
  });

  it("採点基準なしのコード提出は estimated（rubric_version なし）", async () => {
    generateContentMock.mockResolvedValue({
      text: JSON.stringify({
        requirements: [{ key: "r1", name: "要件A", status: "unmet", comment: "c" }],
        code_quality: { level: "poor", comment: "c" },
        suggestions: [],
        advice: "a",
      }),
    });

    const result = await generateReview({ ...baseParams, gradingRubric: null });

    expect(result).toMatchObject({
      scoreKind: "estimated",
      rubricVersion: null,
      overallScore: 0,
      passed: null,
    });
    expect(result.reviewContent).toContain("参考採点");
  });

  it("URL 提出は none（点数なし）", async () => {
    generateContentMock.mockResolvedValue({
      text: JSON.stringify({ code_quality: { comment: "ok" }, suggestions: [], advice: "a" }),
    });

    const result = await generateReview({
      ...baseParams,
      submission: { type: "url", content: "https://example.com" },
    });

    expect(result).toMatchObject({
      scoreKind: "none",
      rubricVersion: null,
      overallScore: null,
      passed: null,
    });
    const schema = generateContentMock.mock.calls[0][0].config.responseSchema;
    expect(schema.properties.requirements).toBeUndefined();
  });

  it("usageMetadata が無い、または thoughtsTokenCount が無い場合は該当トークンを null にする", async () => {
    generateContentMock.mockResolvedValueOnce({ text: rubricResponse() });
    const none = await generateReview(baseParams);
    expect(none.promptTokens).toBeNull();
    expect(none.completionTokens).toBeNull();
    expect(none.thoughtsTokens).toBeNull();

    generateContentMock.mockResolvedValueOnce({
      text: rubricResponse(),
      usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 6 },
    });
    const noThoughts = await generateReview(baseParams);
    expect(noThoughts.promptTokens).toBe(5);
    expect(noThoughts.thoughtsTokens).toBeNull();
  });

  it("検証に失敗したら1回だけ再生成し、両方のトークンを合算する", async () => {
    generateContentMock
      .mockResolvedValueOnce({
        text: "not json",
        usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 10, thoughtsTokenCount: 50 },
      })
      .mockResolvedValueOnce({
        text: rubricResponse(),
        usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 30, thoughtsTokenCount: 70 },
      });

    const result = await generateReview(baseParams);

    expect(generateContentMock).toHaveBeenCalledTimes(2);
    expect(calledModels()).toEqual([GEMINI_MODEL_NAME, GEMINI_MODEL_NAME]);
    expect(result.modelUsed).toBe(GEMINI_MODEL_NAME);
    expect(result).toMatchObject({
      promptTokens: 200,
      completionTokens: 40,
      thoughtsTokens: 120,
    });
  });

  it("再生成でも検証に失敗したら ReviewGenerationError を投げ、消費トークンを持たせる", async () => {
    generateContentMock.mockResolvedValue({
      text: JSON.stringify({ requirements: [] }),
      usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 10, thoughtsTokenCount: 50 },
    });

    const error = await generateReview(baseParams).catch((e: unknown) => e);

    expect(generateContentMock).toHaveBeenCalledTimes(2);
    expect(error).toBeInstanceOf(ReviewGenerationError);
    expect((error as ReviewGenerationError).failureKind).toBe("invalid_response");
    expect((error as ReviewGenerationError).usage).toEqual({
      promptTokens: 200,
      completionTokens: 20,
      thoughtsTokens: 100,
    });
  });

  it.each([undefined, "", "   "])("本文が空（%j）でも1回再生成し、なお空なら例外", async (text) => {
    generateContentMock.mockResolvedValue({ text });

    await expect(generateReview(baseParams)).rejects.toThrow(
      "Gemini APIからレビュー結果を取得できませんでした"
    );
    expect(generateContentMock).toHaveBeenCalledTimes(2);
  });

  it("再生成の後半が失敗した場合も最初の応答の消費トークンを引き継ぐ", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    generateContentMock
      .mockResolvedValueOnce({
        text: "bad",
        usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 1 },
      })
      .mockRejectedValueOnce(new Error("boom"));

    const error = await generateReview(baseParams).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ReviewGenerationError);
    expect((error as ReviewGenerationError).usage.promptTokens).toBe(10);
    expect((error as ReviewGenerationError).failureKind).toBe("unknown");
    expect((error as ReviewGenerationError).failureStatus).toBeNull();
  });

  it("無効なキー（400）は最初のモデルで止まり、分類とステータスを ReviewGenerationError に持たせる", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    generateContentMock.mockRejectedValue(
      new ApiError({
        message:
          '{"error":{"code":400,"message":"API key not valid. Please pass a valid API key."}}',
        status: 400,
      })
    );

    const error = await generateReview(baseParams).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ReviewGenerationError);
    expect((error as ReviewGenerationError).failureKind).toBe("api_key_invalid");
    expect((error as ReviewGenerationError).failureStatus).toBe(400);
    expect((error as Error).message).not.toContain("API key");
    expect(generateContentMock).toHaveBeenCalledTimes(1);
  });

  it("再生成が 503 でリトライを使い切ったら、検証失敗の理由ではなく混雑の案内を出し、status をログに残す", async () => {
    vi.useFakeTimers();
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    generateContentMock
      .mockResolvedValueOnce({
        text: "not json",
        usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 1 },
      })
      .mockRejectedValue(new ApiError({ message: '{"error":{"code":503}}', status: 503 }));

    const settled = generateReview(baseParams).catch((e: unknown) => e);
    await vi.runAllTimersAsync();
    const error = await settled;

    expect(error).toBeInstanceOf(ReviewGenerationError);
    expect((error as Error).message).toBe(
      "AIが混み合っています。しばらく時間を置いてから再試行してください。"
    );
    expect((error as ReviewGenerationError).usage.promptTokens).toBe(10);
    expect(generateContentMock).toHaveBeenCalledTimes(
      1 + GEMINI_MODEL_CONFIGS.length * (GEMINI_MAX_RETRIES + 1)
    );
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining("status=503"),
      expect.any(String)
    );
  });

  it("全モデルが 429 のときは指数バックオフで最大2回リトライする", async () => {
    vi.useFakeTimers();
    const setTimeoutSpy = vi.spyOn(global, "setTimeout");
    const rateLimitError = new ApiError({ message: "Too Many Requests", status: 429 });
    generateContentMock
      .mockRejectedValueOnce(rateLimitError)
      .mockRejectedValueOnce(rateLimitError)
      .mockRejectedValueOnce(rateLimitError)
      .mockRejectedValueOnce(rateLimitError)
      .mockResolvedValueOnce({
        text: rubricResponse(),
        usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 2 },
      });

    const resultPromise = generateReview(baseParams);
    await vi.runAllTimersAsync();
    const result = await resultPromise;

    expect(generateContentMock).toHaveBeenCalledTimes(GEMINI_MODEL_CONFIGS.length * 2 + 1);
    expect(calledModels()).toEqual([
      GEMINI_MODEL_NAME,
      GEMINI_ALTERNATE_MODEL_NAME,
      GEMINI_MODEL_NAME,
      GEMINI_ALTERNATE_MODEL_NAME,
      GEMINI_MODEL_NAME,
    ]);
    expect(setTimeoutSpy).toHaveBeenCalledWith(expect.any(Function), GEMINI_RETRY_BASE_DELAY_MS);
    expect(setTimeoutSpy).toHaveBeenCalledWith(
      expect.any(Function),
      GEMINI_RETRY_BASE_DELAY_MS * 2
    );
    expect(result.overallScore).toBe(80);
    expect(result.modelUsed).toBe(GEMINI_MODEL_NAME);
  });

  it("429 がリトライ上限を超えたら日本語の上限メッセージを投げる", async () => {
    vi.useFakeTimers();
    generateContentMock.mockRejectedValue(
      new ApiError({ message: "Too Many Requests", status: 429 })
    );

    const startedAt = Date.now();
    const resultPromise = generateReview(baseParams);
    const assertion = expect(resultPromise).rejects.toMatchObject({
      message: "Gemini APIの利用上限に達しました。しばらく時間を置いてから再試行してください。",
      failureKind: "quota_exceeded",
      failureStatus: 429,
    });
    await vi.runAllTimersAsync();
    await assertion;
    expect(generateContentMock).toHaveBeenCalledTimes(
      GEMINI_MODEL_CONFIGS.length * (GEMINI_MAX_RETRIES + 1)
    );
    expect(Date.now() - startedAt).toBeLessThanOrEqual(GEMINI_TOTAL_BUDGET_MS);
  });

  it("503 は待たずに代替モデルへ切り替え、成功すれば modelUsed は代替になる", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const setTimeoutSpy = vi.spyOn(global, "setTimeout");
    const overloadedError = new ApiError({
      message: `{"error":{"code":503,"message":"high demand ${MEMBER_KEY}"}}`,
      status: 503,
    });
    const startedAt = Date.now();
    generateContentMock.mockImplementation((request: { model: string }) => {
      if (request.model === GEMINI_MODEL_NAME) {
        return Promise.reject(overloadedError);
      }
      return Promise.resolve({
        text: rubricResponse(),
        usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 6, thoughtsTokenCount: 8 },
      });
    });

    const result = await generateReview(baseParams);

    expect(Date.now() - startedAt).toBeLessThanOrEqual(GEMINI_TOTAL_BUDGET_MS);
    expect(calledModels()).toEqual([GEMINI_MODEL_NAME, GEMINI_ALTERNATE_MODEL_NAME]);
    expect(result.modelUsed).toBe(GEMINI_ALTERNATE_MODEL_NAME);
    expect(result).toMatchObject({ promptTokens: 4, completionTokens: 6, thoughtsTokens: 8 });
    expect(setTimeoutSpy).not.toHaveBeenCalledWith(
      expect.any(Function),
      GEMINI_RETRY_BASE_DELAY_MS
    );
    expect(JSON.stringify(warnSpy.mock.calls)).not.toContain(MEMBER_KEY);
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("status=503"));
    expect(generateContentMock.mock.calls[1][0].config.thinkingConfig.thinkingLevel).toBe(
      GEMINI_MODEL_CONFIGS[1].thinkingLevel
    );
  });

  it("503 が続いてリトライが尽きたら日本語の混雑メッセージを投げ、生JSONを含めない", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const rawBody =
      '{"error":{"code":503,"message":"This model is currently experiencing high demand.","status":"UNAVAILABLE"}}';
    generateContentMock.mockRejectedValue(new ApiError({ message: rawBody, status: 503 }));

    const startedAt = Date.now();
    const resultPromise = generateReview(baseParams);
    const settled = resultPromise.catch((e: unknown) => e);
    await vi.runAllTimersAsync();
    const error = await settled;

    expect(error).toBeInstanceOf(ReviewGenerationError);
    expect((error as Error).message).toBe(
      "AIが混み合っています。しばらく時間を置いてから再試行してください。"
    );
    expect((error as Error).message).not.toContain("UNAVAILABLE");
    expect(generateContentMock).toHaveBeenCalledTimes(
      GEMINI_MODEL_CONFIGS.length * (GEMINI_MAX_RETRIES + 1)
    );
    expect(Date.now() - startedAt).toBeLessThanOrEqual(GEMINI_TOTAL_BUDGET_MS);
  });

  it("503 が即座に返らず全体予算を使い切った場合は、リトライ回数が残っていても待機せず打ち切る", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const overloadedError = new ApiError({ message: "overloaded", status: 503 });
    generateContentMock.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          setTimeout(() => reject(overloadedError), GEMINI_TOTAL_BUDGET_MS - 1000);
        })
    );

    const startedAt = Date.now();
    const resultPromise = generateReview(baseParams);
    const assertion = expect(resultPromise).rejects.toThrow(
      "AIが混み合っています。しばらく時間を置いてから再試行してください。"
    );
    await vi.runAllTimersAsync();
    await assertion;

    expect(generateContentMock).toHaveBeenCalledTimes(1);
    expect(Date.now() - startedAt).toBeLessThanOrEqual(GEMINI_TOTAL_BUDGET_MS);
  });

  it.each([400, 401, 403])(
    "%i は切り替えもリトライもせず、ステータスコードだけを示す",
    async (status) => {
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      generateContentMock.mockRejectedValue(
        new ApiError({
          message: `{"error":{"code":${status},"message":"key ${MEMBER_KEY}"}}`,
          status,
        })
      );

      await expect(generateReview(baseParams)).rejects.toThrow(
        `AIレビューの生成中にエラーが発生しました（コード: ${status}）。`
      );
      expect(calledModels()).toEqual([GEMINI_MODEL_NAME]);
      expect(JSON.stringify(errorSpy.mock.calls)).not.toContain(MEMBER_KEY);
    }
  );

  it("504 は切り替えもリトライもしない", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    generateContentMock.mockRejectedValue(new ApiError({ message: "deadline", status: 504 }));

    await expect(generateReview(baseParams)).rejects.toThrow(
      "AIレビューの生成中にエラーが発生しました（コード: 504）。"
    );
    expect(calledModels()).toEqual([GEMINI_MODEL_NAME]);
  });

  it("ApiError でないエラーはリトライせず、受講生には固定の文言、ログにはキーを伏せた元のメッセージを出す", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    generateContentMock.mockRejectedValue(new TypeError(`fetch failed ${MEMBER_KEY}`));

    const error = await generateReview(baseParams).catch((e: unknown) => e);

    expect((error as Error).message).toBe(
      "AIレビューの生成中にエラーが発生しました。しばらく時間を置いてから再試行してください。"
    );
    expect(generateContentMock).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(errorSpy.mock.calls);
    expect(logged).toContain("fetch failed [redacted]");
    expect(logged).not.toContain(MEMBER_KEY);
  });

  it("GEMINI_REQUEST_TIMEOUT_MS でリクエストごとのタイムアウトを設定する", async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout");
    generateContentMock.mockResolvedValue({ text: rubricResponse() });

    await generateReview(baseParams);

    expect(timeoutSpy).toHaveBeenCalledWith(GEMINI_REQUEST_TIMEOUT_MS);
  });

  it("個々の試行タイムアウトと、全試行共有のGEMINI_TOTAL_BUDGET_MSをAbortSignal.anyで合成する", async () => {
    const anySpy = vi.spyOn(AbortSignal, "any");
    generateContentMock.mockResolvedValue({ text: rubricResponse() });

    await generateReview(baseParams);

    expect(anySpy).toHaveBeenCalledWith([expect.any(AbortSignal), expect.any(AbortSignal)]);
  });

  it("429が即座に返らず全体予算を使い切った場合は、リトライ回数が残っていても待機せず打ち切る", async () => {
    vi.useFakeTimers();
    const rateLimitError = new ApiError({ message: "Too Many Requests", status: 429 });
    generateContentMock.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          setTimeout(() => reject(rateLimitError), GEMINI_TOTAL_BUDGET_MS - 1000);
        })
    );

    const resultPromise = generateReview(baseParams);
    const assertion = expect(resultPromise).rejects.toThrow(
      "Gemini APIの利用上限に達しました。しばらく時間を置いてから再試行してください。"
    );
    await vi.runAllTimersAsync();
    await assertion;

    expect(generateContentMock).toHaveBeenCalledTimes(1);
  });

  describe("リトライ中のタイムアウト", () => {
    // The AbortSignal.timeout spy must not leak into the tests after this block.
    afterEach(() => {
      vi.restoreAllMocks();
    });

    // AbortSignal.timeout runs on Node's own timers; route it through the faked setTimeout so the
    // per-attempt and overall deadlines fire in fake time.
    const installFakeSignals = () => {
      vi.useFakeTimers();
      vi.spyOn(AbortSignal, "timeout").mockImplementation((ms: number) => {
        const controller = new AbortController();
        setTimeout(() => controller.abort(new DOMException("timed out", "TimeoutError")), ms);
        return controller.signal;
      });
    };
    const rejectAfter = (ms: number, error: unknown) => () =>
      new Promise((_resolve, reject) => setTimeout(() => reject(error), ms));
    const hangUntilAborted = (request: { config: { abortSignal: AbortSignal } }) =>
      new Promise((_resolve, reject) =>
        request.config.abortSignal.addEventListener("abort", () =>
          reject(new DOMException("The operation was aborted.", "AbortError"))
        )
      );
    const overloaded = new ApiError({ message: "overloaded", status: 503 });

    it("503 のリトライが全体の期限で打ち切られたら、混雑として報告し status をログに残す", async () => {
      installFakeSignals();
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      // 503 at 30s, retry at 35s: the overall 45s deadline fires before the attempt's own 25s.
      generateContentMock
        .mockImplementationOnce(rejectAfter(30_000, overloaded))
        .mockImplementationOnce(hangUntilAborted);

      const settled = generateReview(baseParams).catch((e: unknown) => e);
      await vi.runAllTimersAsync();
      const error = await settled;

      expect((error as Error).message).toBe(
        "AIが混み合っています。しばらく時間を置いてから再試行してください。"
      );
      expect(generateContentMock).toHaveBeenCalledTimes(2);
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining("status=503"),
        expect.any(String)
      );
    });

    it("リトライが試行ごとの上限で切れた（実際に遅かった）場合はタイムアウトとして報告する", async () => {
      installFakeSignals();
      generateContentMock
        .mockRejectedValueOnce(overloaded)
        .mockImplementationOnce(hangUntilAborted);

      const settled = generateReview({ ...baseParams, modelName: GEMINI_MODEL_NAME }).catch(
        (e: unknown) => e
      );
      await vi.runAllTimersAsync();
      const error = await settled;

      expect((error as Error).message).toBe(
        "Gemini APIの応答がタイムアウトしました。しばらく時間を置いてから再試行してください。"
      );
      expect(calledModels()).toEqual([GEMINI_MODEL_NAME, GEMINI_MODEL_NAME]);
    });

    it("切り替え後も待機に GEMINI_RETRY_MIN_ATTEMPT_MS が残らないならバックオフしない", async () => {
      installFakeSignals();
      vi.spyOn(console, "error").mockImplementation(() => {});
      // 503 at 36s: 9s left can start the next model, but not a 5s wait plus a 5s attempt.
      generateContentMock
        .mockImplementationOnce(rejectAfter(36_000, overloaded))
        .mockRejectedValueOnce(overloaded);

      const settled = generateReview(baseParams).catch((e: unknown) => e);
      await vi.runAllTimersAsync();
      const error = await settled;

      expect((error as Error).message).toBe(
        "AIが混み合っています。しばらく時間を置いてから再試行してください。"
      );
      expect(calledModels()).toEqual([GEMINI_MODEL_NAME, GEMINI_ALTERNATE_MODEL_NAME]);
      expect(GEMINI_RETRY_MIN_ATTEMPT_MS).toBeGreaterThan(0);
    });
  });

  it("1試行のタイムアウトは次のモデルへ切り替え、全滅ならバックオフせずタイムアウト文言にする", async () => {
    generateContentMock.mockRejectedValue(
      new DOMException("The operation was aborted.", "AbortError")
    );

    await expect(generateReview(baseParams)).rejects.toThrow(
      "Gemini APIの応答がタイムアウトしました。しばらく時間を置いてから再試行してください。"
    );
    expect(calledModels()).toEqual(GEMINI_MODEL_CONFIGS.map((model) => model.name));
  });

  it("404 は代替モデルへ切り替え、定数更新が必要なことを error ログに出す", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const missing = new ApiError({ message: `not found ${MEMBER_KEY}`, status: 404 });
    generateContentMock.mockRejectedValueOnce(missing).mockResolvedValueOnce({
      text: rubricResponse(),
      usageMetadata: { promptTokenCount: 2, candidatesTokenCount: 3, thoughtsTokenCount: 4 },
    });

    const result = await generateReview(baseParams);

    expect(result.modelUsed).toBe(GEMINI_ALTERNATE_MODEL_NAME);
    expect(calledModels()).toEqual([GEMINI_MODEL_NAME, GEMINI_ALTERNATE_MODEL_NAME]);
    expect(result.promptTokens).toBe(2);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("status=404"));
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining(GEMINI_MODEL_NAME));
    expect(JSON.stringify(errorSpy.mock.calls)).not.toContain(MEMBER_KEY);
    expect(JSON.stringify(warnSpy.mock.calls)).not.toContain(MEMBER_KEY);
  });

  it("主が 503 で代替が 404 でも主をバックオフ再試行し、成功なら modelUsed は主になる", async () => {
    vi.useFakeTimers();
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const missing = new ApiError({ message: `gone ${MEMBER_KEY}`, status: 404 });
    const overloaded = new ApiError({ message: "busy", status: 503 });
    generateContentMock
      .mockRejectedValueOnce(overloaded)
      .mockRejectedValueOnce(missing)
      .mockResolvedValueOnce({ text: rubricResponse() });

    const pending = generateReview(baseParams);
    await vi.runAllTimersAsync();
    const result = await pending;

    expect(calledModels()).toEqual([
      GEMINI_MODEL_NAME,
      GEMINI_ALTERNATE_MODEL_NAME,
      GEMINI_MODEL_NAME,
    ]);
    expect(result.modelUsed).toBe(GEMINI_MODEL_NAME);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("status=404"));
    expect(JSON.stringify(errorSpy.mock.calls)).not.toContain(MEMBER_KEY);
  });

  it("代替の 404 で再試行が尽きても受講生には混雑の文言を出す", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const missing = new ApiError({ message: "gone", status: 404 });
    const overloaded = new ApiError({ message: "busy", status: 503 });
    generateContentMock.mockImplementation((request: { model: string }) =>
      Promise.reject(request.model === GEMINI_ALTERNATE_MODEL_NAME ? missing : overloaded)
    );

    const pending = generateReview(baseParams);
    const settled = pending.catch((e: unknown) => e);
    await vi.runAllTimersAsync();
    const error = await settled;

    expect((error as Error).message).toBe(
      "AIが混み合っています。しばらく時間を置いてから再試行してください。"
    );
    expect(calledModels()).toEqual([
      GEMINI_MODEL_NAME,
      GEMINI_ALTERNATE_MODEL_NAME,
      GEMINI_MODEL_NAME,
      GEMINI_MODEL_NAME,
    ]);
  });

  it("代替の 400 では主の混雑リトライを止めない", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => {});
    generateContentMock
      .mockRejectedValueOnce(new ApiError({ message: "busy", status: 503 }))
      .mockRejectedValueOnce(new ApiError({ message: `bad ${MEMBER_KEY}`, status: 400 }))
      .mockResolvedValueOnce({ text: rubricResponse() });

    const pending = generateReview(baseParams);
    await vi.runAllTimersAsync();
    const result = await pending;

    expect(calledModels()).toEqual([
      GEMINI_MODEL_NAME,
      GEMINI_ALTERNATE_MODEL_NAME,
      GEMINI_MODEL_NAME,
    ]);
    expect(result.modelUsed).toBe(GEMINI_MODEL_NAME);
  });

  it("主の再試行が 400 ならチェーンを止め、同じラウンドの代替を呼ばない", async () => {
    vi.useFakeTimers();
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    generateContentMock
      .mockRejectedValueOnce(new ApiError({ message: "busy", status: 503 }))
      .mockRejectedValueOnce(new ApiError({ message: "busy", status: 503 }))
      .mockRejectedValueOnce(new ApiError({ message: `bad ${MEMBER_KEY}`, status: 400 }));

    const pending = generateReview(baseParams);
    const settled = pending.catch((e: unknown) => e);
    await vi.runAllTimersAsync();
    const error = await settled;

    expect((error as Error).message).toBe(
      "AIレビューの生成中にエラーが発生しました（コード: 400）。"
    );
    expect(calledModels()).toEqual([
      GEMINI_MODEL_NAME,
      GEMINI_ALTERNATE_MODEL_NAME,
      GEMINI_MODEL_NAME,
    ]);
    expect(JSON.stringify(errorSpy.mock.calls)).not.toContain(MEMBER_KEY);
  });

  it("代替の 401 は主を再試行しない", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    generateContentMock
      .mockRejectedValueOnce(new ApiError({ message: "busy", status: 503 }))
      .mockRejectedValueOnce(new ApiError({ message: `key ${MEMBER_KEY}`, status: 401 }));

    await expect(generateReview(baseParams)).rejects.toThrow(
      "AIレビューの生成中にエラーが発生しました（コード: 401）。"
    );
    expect(calledModels()).toEqual([GEMINI_MODEL_NAME, GEMINI_ALTERNATE_MODEL_NAME]);
    expect(JSON.stringify(errorSpy.mock.calls)).not.toContain(MEMBER_KEY);
  });

  it("全モデルが 404 のときはバックオフせず、最後のステータスの文言で失敗する", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    generateContentMock.mockRejectedValue(
      new ApiError({ message: `missing ${MEMBER_KEY}`, status: 404 })
    );

    await expect(generateReview(baseParams)).rejects.toThrow(
      "AIレビューの生成中にエラーが発生しました（コード: 404）。"
    );
    expect(calledModels()).toEqual(GEMINI_MODEL_CONFIGS.map((model) => model.name));
  });

  it("500 も待たずに代替へ切り替える", async () => {
    generateContentMock
      .mockRejectedValueOnce(new ApiError({ message: "internal", status: 500 }))
      .mockResolvedValueOnce({ text: rubricResponse() });

    const result = await generateReview(baseParams);

    expect(calledModels()).toEqual([GEMINI_MODEL_NAME, GEMINI_ALTERNATE_MODEL_NAME]);
    expect(result.modelUsed).toBe(GEMINI_ALTERNATE_MODEL_NAME);
  });

  it("1試行のタイムアウトのあと代替が成功すれば modelUsed は代替になる", async () => {
    generateContentMock
      .mockRejectedValueOnce(new DOMException("The operation was aborted.", "AbortError"))
      .mockResolvedValueOnce({
        text: rubricResponse(),
        usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 1, thoughtsTokenCount: 0 },
      });

    const result = await generateReview(baseParams);

    expect(calledModels()).toEqual([GEMINI_MODEL_NAME, GEMINI_ALTERNATE_MODEL_NAME]);
    expect(result.modelUsed).toBe(GEMINI_ALTERNATE_MODEL_NAME);
    expect(result.promptTokens).toBe(7);
  });

  it("検証失敗の再生成は応答したモデルで行い、トークンは試行の累計になる", async () => {
    generateContentMock
      .mockRejectedValueOnce(new ApiError({ message: "busy", status: 503 }))
      .mockResolvedValueOnce({
        text: "not json",
        usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 1, thoughtsTokenCount: 2 },
      })
      .mockResolvedValueOnce({
        text: rubricResponse(),
        usageMetadata: { promptTokenCount: 11, candidatesTokenCount: 3, thoughtsTokenCount: 4 },
      });

    const result = await generateReview(baseParams);

    expect(calledModels()).toEqual([
      GEMINI_MODEL_NAME,
      GEMINI_ALTERNATE_MODEL_NAME,
      GEMINI_ALTERNATE_MODEL_NAME,
    ]);
    expect(result.modelUsed).toBe(GEMINI_ALTERNATE_MODEL_NAME);
    expect(result).toMatchObject({
      promptTokens: 21,
      completionTokens: 4,
      thoughtsTokens: 6,
    });
  });

  it("modelName を指定したときはそのモデルだけをバックオフ再試行する", async () => {
    vi.useFakeTimers();
    const setTimeoutSpy = vi.spyOn(global, "setTimeout");
    const overloaded = new ApiError({ message: "overloaded", status: 503 });
    generateContentMock
      .mockRejectedValueOnce(overloaded)
      .mockRejectedValueOnce(overloaded)
      .mockResolvedValueOnce({ text: rubricResponse() });

    const resultPromise = generateReview({ ...baseParams, modelName: "gemini-candidate-flash" });
    await vi.runAllTimersAsync();
    const result = await resultPromise;

    expect(calledModels()).toEqual([
      "gemini-candidate-flash",
      "gemini-candidate-flash",
      "gemini-candidate-flash",
    ]);
    expect(result.modelUsed).toBe("gemini-candidate-flash");
    expect(setTimeoutSpy).toHaveBeenCalledWith(expect.any(Function), GEMINI_RETRY_BASE_DELAY_MS);
    expect(setTimeoutSpy).toHaveBeenCalledWith(
      expect.any(Function),
      GEMINI_RETRY_BASE_DELAY_MS * 2
    );
    expect(generateContentMock.mock.calls[0][0].config.thinkingConfig.thinkingLevel).toBe(
      GEMINI_THINKING_LEVEL
    );
  });

  it("apiKey が空なら SDK を呼ばない", async () => {
    await expect(generateReview({ ...baseParams, apiKey: "" })).rejects.toThrow(
      "Gemini APIキーが設定されていません"
    );
    expect(GoogleGenAIMock).not.toHaveBeenCalled();
  });
});

describe("generateGradingRubricDraft", () => {
  const draft = {
    requirements: [
      { name: "A", description: "a" },
      { name: "B", description: "b" },
      { name: "C", description: "c" },
    ],
  };

  it("下書きを返し、構造化JSON設定で呼ぶ", async () => {
    generateContentMock.mockResolvedValue({ text: JSON.stringify(draft) });

    const result = await generateGradingRubricDraft({
      exerciseInstructions: "課題",
      referenceAnswer: "模範",
      apiKey: MEMBER_KEY,
    });

    expect(result).toEqual(draft.requirements);
    expect(generateContentMock).toHaveBeenCalledWith(
      expect.objectContaining({
        contents: buildRubricDraftPrompt("課題", "模範"),
        config: expect.objectContaining({
          systemInstruction: RUBRIC_DRAFT_SYSTEM_PROMPT,
          temperature: GEMINI_TEMPERATURE,
          responseMimeType: "application/json",
        }),
      })
    );
    expect(buildRubricDraftPrompt("課題", "模範")).toContain("## 模範回答\n模範");
  });

  it("件数が範囲外なら1回再生成し、なお不正なら例外", async () => {
    generateContentMock.mockResolvedValue({
      text: JSON.stringify({ requirements: [{ name: "A", description: "a" }] }),
    });

    await expect(
      generateGradingRubricDraft({ exerciseInstructions: "課題", apiKey: MEMBER_KEY })
    ).rejects.toBeInstanceOf(ReviewGenerationError);
    expect(generateContentMock).toHaveBeenCalledTimes(2);
  });
});
