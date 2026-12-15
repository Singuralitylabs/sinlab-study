import {
  ApiError,
  FinishReason,
  type GenerateContentResponse,
  type GenerateContentResponseUsageMetadata,
  GoogleGenAI,
  type Schema,
  Type,
} from "@google/genai";
import type { ZodType } from "zod";
import { CODE_LANGUAGES, type CodeLanguage } from "@/app/components/code-editor-utils";
import {
  AI_CHAT_CUT_NOTE,
  AI_CHAT_MAX_OUTPUT_TOKENS,
  AI_CHAT_REQUEST_TIMEOUT_MS,
  AI_CHAT_TEMPERATURE,
  AI_CHAT_THINKING_LEVEL,
  AI_CHAT_TOTAL_BUDGET_MS,
} from "@/app/constants/ai-chat";
import {
  GEMINI_API_KEY_ENV,
  GEMINI_API_KEY_TRIAL_ENV,
  GEMINI_MAX_CODE_LENGTH,
  GEMINI_MAX_OUTPUT_TOKENS,
  GEMINI_MAX_RETRIES,
  GEMINI_MODEL_CONFIGS,
  GEMINI_REQUEST_TIMEOUT_MS,
  GEMINI_RETRY_BASE_DELAY_MS,
  GEMINI_RETRY_MIN_ATTEMPT_MS,
  GEMINI_RETRYABLE_STATUSES,
  GEMINI_TEMPERATURE,
  GEMINI_THINKING_LEVEL,
  GEMINI_TOTAL_BUDGET_MS,
  GEMINI_VALIDATION_ATTEMPTS,
  type GeminiModelConfig,
} from "@/app/constants/gemini";
import {
  GRADING_RUBRIC_DRAFT_MAX_REQUIREMENTS,
  GRADING_RUBRIC_DRAFT_MIN_REQUIREMENTS,
  QUALITY_LEVELS,
  REQUIREMENT_STATUSES,
  REVIEW_MAX_ANNOTATIONS,
  REVIEW_MAX_SUGGESTIONS,
} from "@/app/constants/grading";
import { USER_STATUS } from "@/app/constants/user";
import { computeReviewScore, isReviewPassed, renderReviewMarkdown } from "@/app/lib/grading";
import {
  buildRubricReviewSchema,
  EstimatedReviewSchema,
  GradingRubricDraftSchema,
  UrlReviewSchema,
} from "@/app/lib/grading-schema";
import { fenceFor } from "@/app/lib/prompt-fence";
import {
  normalizeAnnotations,
  normalizeHint,
  reviewFileLabel,
  splitCodeLines,
} from "@/app/lib/review-annotations";
import { addTokenCount, type TokenUsage } from "@/app/lib/token-usage";
import type { CodeFile, GradingRubric, ReviewJson, ScoreKind, UserStatusType } from "@/app/types";

export const SYSTEM_PROMPT = `Web技術講座のAI採点アシスタントです。提出物を評価し、指定されたJSON形式のみで返してください（日本語・初学者向け・建設的に）。

- 各要件を met（達成）/ partial（部分的）/ unmet（未達成）のいずれかで判定し、根拠を comment に1文で書く
- code_quality.level はコードの構造・命名・ベストプラクティスから good / fair / poor のいずれかで判定し、根拠を comment に書く
- suggestions は改善提案を最大${REVIEW_MAX_SUGGESTIONS}件（要点のみ。コード例は必要な場合のみ）
- advice は次のステップを1〜2文で書く
- annotations には、提出コードの中で要件が partial / unmet になった原因の箇所や、直すとよい箇所を最大${REVIEW_MAX_ANNOTATIONS}件挙げる。file は提出コードの見出しのファイル名、start_line / end_line は各行の先頭の「行番号 | 」の番号（この番号はコードの一部ではない）、comment は何が問題でどう直すかを1文で書き、関係する要件があれば requirement_key にその key を入れる。直す箇所がなければ空の配列にする
- hint は status が partial / unmet の要件にだけ書き、met の要件には書かない。直し方の手がかりを、該当箇所だけの短いコード例（10行以内のコードブロック）か、画面操作・設定・コマンドが関わる場合は5手順以内の番号付きの手順で示す。答え全体やファイル全体の書き直しは書かない
- 次の違いだけでは、要件の判定もコード品質も下げず、suggestions・annotations にも挙げない: 表示する文字列・コメントの中の全角/半角や、意味が同じ文言の違い、空白・改行、HTML の属性値・CSS・JavaScript の文字列を囲む ' と " の違い、省略しても動くセミコロン、指定のない変数名のうち意味が読める名前の違い。文法や処理の理解、課題の指示に沿った動作を中心に評価する
- ただし次は通常どおり判定に反映する: コードの構文や動作が変わるもの（文字列の中身が識別子・セレクタ・イベント名として使われる場合、文字列・コメントの外の全角記号、必要なセミコロンの欠落、JSON の引用符、YAML・Python などインデントで構造が決まる記法のインデント、シェルなど空白に意味がある記法の空白、\${} を使うときのバッククォートなど記法で決まっているもの）、意味が読めない名前（命名の改善提案は可）、課題が指定した関数名・変数名・ファイル名、採点基準が「表記も含めて」と求めている文字列、指示と明らかに異なる意味の出力や動作
- 点数・合否・パーセンテージは出力しない（点数はシステムが判定ラベルから計算する）`;

export type { TokenUsage };

export interface ReviewResult extends TokenUsage {
  reviewJson: ReviewJson;
  scoreKind: ScoreKind;
  /** Rubric version used for grading; null unless scoreKind is "rubric". */
  rubricVersion: number | null;
  /** Rendered from reviewJson for display compatibility (ai_reviews.review_content). */
  reviewContent: string;
  overallScore: number | null;
  /** null unless scoreKind is "rubric" and CERTIFICATE_PASS_SCORE is enabled. */
  passed: boolean | null;
  modelUsed: string;
}

/**
 * Why the last Gemini call failed, from the status the chain stopped on. Only the operator-fixable
 * kinds (key, billing, quota, removed model, malformed request) raise a Slack alert
 * (isAlertableGeminiFailure); the rest are transient or the model's own output.
 */
export type GeminiFailureKind =
  | "api_key_invalid"
  | "permission_or_billing"
  | "quota_exceeded"
  | "model_not_found"
  | "bad_request"
  | "overloaded"
  | "timeout"
  | "invalid_response"
  | "unknown";

/**
 * Carries the tokens already billed so a failed review row can record them (a failed attempt is
 * still charged), plus the failure kind and HTTP status for the operator alert. The message stays
 * the learner-facing text.
 */
export class ReviewGenerationError extends Error {
  readonly usage: TokenUsage;
  readonly failureKind: GeminiFailureKind;
  readonly failureStatus: number | null;

  constructor(
    message: string,
    usage: TokenUsage,
    failureKind: GeminiFailureKind = "invalid_response",
    failureStatus: number | null = null
  ) {
    super(message);
    this.name = "ReviewGenerationError";
    this.usage = usage;
    this.failureKind = failureKind;
    this.failureStatus = failureStatus;
  }
}

export type ReviewSubmission =
  | { type: "url"; content: string }
  | { type: "code"; files: CodeFile[] };

export interface GenerateReviewParams {
  exerciseInstructions: string;
  submission: ReviewSubmission;
  referenceAnswer?: string | null;
  gradingRubric?: GradingRubric | null;
  /** Learner-visible starter; when set, the prompt asks the model to focus on changes beyond it. */
  starterFiles?: CodeFile[] | null;
  /**
   * learning_themes.ai_review_code_examples. false for themes where learners don't write code by
   * hand (AI駆動開発): hints then describe what to ask the AI instead of showing code. Default true.
   */
  codeExamples?: boolean;
  apiKey: string;
  /**
   * Dry-run only. Pins one model so a fallback does not mix graders in a comparison.
   * Omitted in production, which walks GEMINI_MODEL_CONFIGS.
   */
  modelName?: string;
}

/**
 * Picks the key by userStatus: active uses GEMINI_API_KEY; trial uses GEMINI_API_KEY_TRIAL,
 * falling back to the member key; anything else (rejected / null) yields undefined (caller
 * returns 403).
 */
export function resolveGeminiApiKey(userStatus: UserStatusType | null): string | undefined {
  const memberKey = process.env[GEMINI_API_KEY_ENV];
  if (userStatus === USER_STATUS.ACTIVE) {
    return memberKey || undefined;
  }
  if (userStatus === USER_STATUS.TRIAL) {
    return process.env[GEMINI_API_KEY_TRIAL_ENV] || memberKey || undefined;
  }
  return undefined;
}

/**
 * Which env key resolveGeminiApiKey() picks, for the operator alert only (the key itself never
 * leaves the server). Must follow the same fallback: a trial user without GEMINI_API_KEY_TRIAL
 * uses the member key.
 */
export function resolveGeminiKeyType(userStatus: UserStatusType | null): "member" | "trial" {
  return userStatus === USER_STATUS.TRIAL && process.env[GEMINI_API_KEY_TRIAL_ENV]
    ? "trial"
    : "member";
}

// Applied per file in the multi-file branch too: codeFiles has no length limit at the API, and a
// long README or data file would otherwise go into the prompt whole.
function truncateCode(content: string, numbered = false): string {
  if (content.length <= GEMINI_MAX_CODE_LENGTH) {
    return numbered ? numberLines(content) : content;
  }
  const kept = content.substring(0, GEMINI_MAX_CODE_LENGTH);
  // The omission marker stays unnumbered so the model can't point an annotation at it.
  return `${numbered ? numberLines(kept) : kept}\n\n... (${content.length - GEMINI_MAX_CODE_LENGTH}文字省略)`;
}

/**
 * Last line an annotation may point at: the lines the model actually saw. When the file was cut,
 * the cut line is only half sent, so it is excluded unless it is the only line.
 */
function reviewedLineCount(content: string): number {
  if (content.length <= GEMINI_MAX_CODE_LENGTH) {
    return splitCodeLines(content).length;
  }
  const sentLines = splitCodeLines(content.substring(0, GEMINI_MAX_CODE_LENGTH)).length;
  return Math.max(1, sentLines - 1);
}

/** The submission as far as annotations may reach; used to bound them, never for display. */
function reviewedFiles(files: readonly CodeFile[]): CodeFile[] {
  return files.map((file) => ({
    ...file,
    content: splitCodeLines(file.content).slice(0, reviewedLineCount(file.content)).join("\n"),
  }));
}

/**
 * Prefixes each line with its 1-based number so annotations can point at lines (#610). The width
 * is fixed per file so indentation-sensitive code (Python, YAML) keeps its relative indentation.
 */
function numberLines(content: string): string {
  const lines = splitCodeLines(content);
  const width = String(lines.length).length;
  return lines.map((line, index) => `${String(index + 1).padStart(width)} | ${line}`).join("\n");
}

/**
 * `numbered` is for the learner's submission only: annotations point at its lines, and the
 * starter is shown for comparison. A numbered single unnamed file also gets the heading
 * `reviewFileLabel()` gives it, since annotations name the file.
 */
function buildCodeSection(files: CodeFile[], numbered = false): string {
  const prepare = (content: string) => truncateCode(content, numbered);

  if (files.length === 1 && !files[0].filename) {
    const truncated = prepare(files[0].content);
    // language comes from the submission body unchecked; anything outside the known list could
    // carry spaces, newlines or backticks and break the fence, so it is dropped. "gas" is not a
    // Markdown fence language, so it is sent as the JavaScript it is.
    const language = files[0].language === "gas" ? "javascript" : files[0].language;
    const fenceLanguage = CODE_LANGUAGES.includes(language as CodeLanguage) ? language : "";
    const fence = fenceFor(truncated);
    const heading = numbered ? `### ${reviewFileLabel(files[0], 0)}\n` : "";
    return `${heading}${fence}${fenceLanguage}\n${truncated}\n${fence}`;
  }

  return files
    .map((file, index) => {
      const name = reviewFileLabel(file, index);
      const header = file.language ? `${name} (${file.language})` : name;
      const content = prepare(file.content);
      const fence = fenceFor(content);
      return `### ${header}\n${fence}\n${content}\n${fence}`;
    })
    .join("\n\n");
}

function buildRubricSection(gradingRubric: GradingRubric): string {
  const lines = gradingRubric.requirements.map(
    (requirement) =>
      `- key: ${requirement.key} / 名前: ${requirement.name}${
        requirement.description ? ` / 説明: ${requirement.description}` : ""
      }`
  );
  return `\n## 採点基準（要件）\n${lines.join("\n")}\n\n上記の key をすべて、重複なく、そのままの綴りで requirements に含めて判定してください。key を追加・変更・省略しないでください。\n`;
}

const ESTIMATED_RUBRIC_NOTE = `
## 採点基準
採点基準は未設定です。課題内容と模範回答から要件を${GRADING_RUBRIC_DRAFT_MIN_REQUIREMENTS}〜${GRADING_RUBRIC_DRAFT_MAX_REQUIREMENTS}件推測し、key（r1, r2, ... の連番）と name（短い要件名）を付けて判定してください。
`;

const NO_CODE_EXAMPLES_NOTE = `
## ヒントの書き方
この課題では、受講生はコードを手で書かず、AI に作らせて動作を確かめます。hint と annotations の comment には、書き直したコードを書かないでください。代わりに、AI に何を伝えて直してもらうかと、直ったことの確かめ方を短く書いてください。
`;

export function buildUserPrompt(
  exerciseInstructions: string,
  submission: ReviewSubmission,
  referenceAnswer?: string | null,
  gradingRubric?: GradingRubric | null,
  starterFiles?: CodeFile[] | null,
  codeExamples = true
): string {
  const referenceSection = referenceAnswer ? `\n## 模範回答\n${referenceAnswer}\n` : "";
  const starterSection =
    starterFiles && starterFiles.length > 0
      ? `\n## 初期コード\n以下は課題に用意された初期コードです。受講生が初期コードから書き足した・変更した部分を中心に評価してください。\n${buildCodeSection(starterFiles)}\n`
      : "";

  if (submission.type === "url") {
    return `## 課題内容
${exerciseInstructions}
${referenceSection}
## 提出内容（URL）
${submission.content}

※ URL提出のため、URLの内容を直接確認することはできません。要件ごとの判定は行わず、URL形式の妥当性と、課題要件への適合性（URLの構造やドメインから推測できる範囲）のみ code_quality.comment・suggestions・advice に書いてください。`;
  }

  const rubricSection = gradingRubric ? buildRubricSection(gradingRubric) : ESTIMATED_RUBRIC_NOTE;
  const hintSection = codeExamples ? "" : NO_CODE_EXAMPLES_NOTE;

  return `## 課題内容
${exerciseInstructions}
${referenceSection}${rubricSection}${hintSection}${starterSection}
## 提出コード
${buildCodeSection(submission.files, true)}`;
}

const REVIEW_TEXT_SCHEMA: Schema = { type: Type.STRING };

function buildReviewResponseSchema(
  mode: ScoreKind,
  gradingRubric: GradingRubric | null,
  files: readonly CodeFile[] = []
): Schema {
  const body = {
    suggestions: {
      type: Type.ARRAY,
      items: REVIEW_TEXT_SCHEMA,
      maxItems: String(REVIEW_MAX_SUGGESTIONS),
    },
    advice: REVIEW_TEXT_SCHEMA,
  };
  const qualityLevel: Schema = {
    type: Type.STRING,
    enum: [...QUALITY_LEVELS],
  };

  if (mode === "none") {
    return {
      type: Type.OBJECT,
      properties: {
        code_quality: {
          type: Type.OBJECT,
          properties: { comment: REVIEW_TEXT_SCHEMA },
          required: ["comment"],
        },
        ...body,
      },
      required: ["code_quality", "suggestions", "advice"],
    };
  }

  const requirementProperties: Record<string, Schema> = {
    key:
      mode === "rubric" && gradingRubric
        ? { type: Type.STRING, enum: gradingRubric.requirements.map((r) => r.key) }
        : REVIEW_TEXT_SCHEMA,
    status: { type: Type.STRING, enum: [...REQUIREMENT_STATUSES] },
    comment: REVIEW_TEXT_SCHEMA,
    hint: REVIEW_TEXT_SCHEMA,
  };
  const requirementRequired = ["key", "status", "comment"];
  if (mode === "estimated") {
    requirementProperties.name = REVIEW_TEXT_SCHEMA;
    requirementRequired.push("name");
  }

  const requirements: Schema = {
    type: Type.ARRAY,
    items: {
      type: Type.OBJECT,
      properties: requirementProperties,
      required: requirementRequired,
    },
  };
  if (mode === "rubric" && gradingRubric) {
    requirements.minItems = String(gradingRubric.requirements.length);
    requirements.maxItems = String(gradingRubric.requirements.length);
  }

  const fileLabels = [...new Set(files.map((file, index) => reviewFileLabel(file, index)))];
  const annotationProperties: Record<string, Schema> = {
    file: fileLabels.length > 0 ? { type: Type.STRING, enum: fileLabels } : REVIEW_TEXT_SCHEMA,
    start_line: { type: Type.INTEGER },
    end_line: { type: Type.INTEGER },
    comment: REVIEW_TEXT_SCHEMA,
    requirement_key: REVIEW_TEXT_SCHEMA,
  };
  const annotations: Schema = {
    type: Type.ARRAY,
    items: {
      type: Type.OBJECT,
      properties: annotationProperties,
      required: ["file", "start_line", "end_line", "comment"],
    },
    maxItems: String(REVIEW_MAX_ANNOTATIONS),
  };

  return {
    type: Type.OBJECT,
    properties: {
      requirements,
      code_quality: {
        type: Type.OBJECT,
        properties: { level: qualityLevel, comment: REVIEW_TEXT_SCHEMA },
        required: ["level", "comment"],
      },
      ...body,
      annotations,
    },
    // annotations is required (an empty array is fine) so the model always considers it; a
    // missing or malformed one still parses, see normalizeAnnotations().
    required: ["requirements", "code_quality", "suggestions", "advice", "annotations"],
  };
}

type ParsedReview = { ok: true; reviewJson: ReviewJson } | { ok: false; reason: string };

const EMPTY_RESPONSE_MESSAGE = "Gemini APIからレビュー結果を取得できませんでした";
const INVALID_REVIEW_JSON_MESSAGE = "AIレビューの結果をJSONとして解釈できませんでした";

function describeValidationFailure(error: {
  issues: readonly { path: readonly PropertyKey[]; message: string }[];
}): string {
  const issue = error.issues[0];
  const where = issue.path.length > 0 ? `${issue.path.map(String).join(".")}: ` : "";
  return `AIレビューの結果の形式が不正でした（${where}${issue.message}）`.slice(0, 200);
}

/** Shared by review parsing and rubric-draft parsing so a new check is not added in only one. */
function parseModelJson<T>(
  text: string | undefined,
  schema: ZodType<T>,
  invalidJsonMessage: string
): { ok: true; data: T } | { ok: false; reason: string } {
  if (!text?.trim()) {
    return { ok: false, reason: EMPTY_RESPONSE_MESSAGE };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, reason: invalidJsonMessage };
  }
  const parsed = schema.safeParse(raw);
  return parsed.success
    ? { ok: true, data: parsed.data }
    : { ok: false, reason: describeValidationFailure(parsed.error) };
}

/**
 * Validates the model's JSON with zod and normalises it. The AI's output never decides the score:
 * only its labels are kept, and for URL submissions the quality level is pinned to "fair".
 */
export function parseReviewResponse(
  text: string | undefined,
  mode: ScoreKind,
  gradingRubric: GradingRubric | null,
  files: readonly CodeFile[] = []
): ParsedReview {
  if (mode === "none") {
    const parsed = parseModelJson(text, UrlReviewSchema, INVALID_REVIEW_JSON_MESSAGE);
    if (!parsed.ok) {
      return parsed;
    }
    return {
      ok: true,
      reviewJson: {
        requirements: [],
        code_quality: { level: "fair", comment: parsed.data.code_quality.comment },
        suggestions: parsed.data.suggestions,
        advice: parsed.data.advice,
      },
    };
  }

  if (mode === "rubric" && gradingRubric) {
    const parsed = parseModelJson(
      text,
      buildRubricReviewSchema(gradingRubric),
      INVALID_REVIEW_JSON_MESSAGE
    );
    if (!parsed.ok) {
      return parsed;
    }
    const byKey = new Map(parsed.data.requirements.map((item) => [item.key, item]));
    const { annotations, ...body } = parsed.data;
    return {
      ok: true,
      reviewJson: {
        ...body,
        requirements: gradingRubric.requirements.flatMap((requirement) => {
          const item = byKey.get(requirement.key);
          return item
            ? [
                withHint(
                  {
                    key: item.key,
                    name: requirement.name,
                    status: item.status,
                    comment: item.comment,
                  },
                  item.hint
                ),
              ]
            : [];
        }),
        annotations: normalizeAnnotations(
          annotations,
          files,
          gradingRubric.requirements.map((requirement) => requirement.key)
        ),
      },
    };
  }

  const parsed = parseModelJson(text, EstimatedReviewSchema, INVALID_REVIEW_JSON_MESSAGE);
  if (!parsed.ok) {
    return parsed;
  }
  const { annotations, requirements, ...body } = parsed.data;
  return {
    ok: true,
    reviewJson: {
      ...body,
      requirements: requirements.map(({ hint, ...item }) => withHint(item, hint)),
      annotations: normalizeAnnotations(
        annotations,
        files,
        requirements.map((requirement) => requirement.key)
      ),
    },
  };
}

function withHint<T extends { status: string }>(item: T, hint: unknown): T & { hint?: string } {
  const normalized = normalizeHint(item.status, hint);
  return normalized === undefined ? item : { ...item, hint: normalized };
}

export function isRateLimitError(error: unknown): boolean {
  return error instanceof ApiError && error.status === 429;
}

/** Transient errors worth a backoff retry; see GEMINI_RETRYABLE_STATUSES for the choice. */
export function isRetryableError(error: unknown): error is ApiError {
  return error instanceof ApiError && GEMINI_RETRYABLE_STATUSES.includes(error.status);
}

/**
 * Whether the error came from config.abortSignal (AbortSignal.timeout()/any()).
 * The SDK wraps the caller's signal in its own AbortController and calls `controller.abort()`
 * without a reason, so the observed error is normally DOMException "AbortError" (not
 * "TimeoutError"). Callers pass only the timeout signal, so AbortError can be treated as a
 * timeout. Both names are accepted in case a future SDK lets reasoned aborts ("TimeoutError")
 * through.
 * This relies on private @google/genai internals: re-verify after SDK upgrades.
 */
export function isTimeoutError(error: unknown): boolean {
  return (
    error instanceof DOMException && (error.name === "AbortError" || error.name === "TimeoutError")
  );
}

// Gemini answers an unknown or revoked key with 400 INVALID_ARGUMENT, not 401; only the body
// tells it apart from a malformed request.
const INVALID_API_KEY_PATTERN = /API key not valid|API_KEY_INVALID/i;

/**
 * Maps the error the chain stopped on to a GeminiFailureKind. 402 is depleted prepaid credit and
 * 403 a key without permission or an unpaid project (Gemini API troubleshooting guide); a 429
 * that survived every retry and model switch is a quota, not a burst.
 */
export function classifyGeminiFailure(error: unknown): GeminiFailureKind {
  if (isTimeoutError(error)) {
    return "timeout";
  }
  if (!(error instanceof ApiError)) {
    return "unknown";
  }
  const status = error.status;
  if (status === 401 || (status === 400 && INVALID_API_KEY_PATTERN.test(error.message))) {
    return "api_key_invalid";
  }
  if (status === 402 || status === 403) {
    return "permission_or_billing";
  }
  if (status === 429) {
    return "quota_exceeded";
  }
  if (status === 404) {
    return "model_not_found";
  }
  if (status === 400) {
    return "bad_request";
  }
  if (status >= 500) {
    return "overloaded";
  }
  return "unknown";
}

export function redactApiKey(text: string, apiKey: string): string {
  if (!apiKey || !text.includes(apiKey)) {
    return text;
  }
  return text.split(apiKey).join("[redacted]");
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const RATE_LIMIT_MESSAGE =
  "Gemini APIの利用上限に達しました。しばらく時間を置いてから再試行してください。";
const OVERLOADED_MESSAGE = "AIが混み合っています。しばらく時間を置いてから再試行してください。";
const TIMEOUT_MESSAGE =
  "Gemini APIの応答がタイムアウトしました。しばらく時間を置いてから再試行してください。";
const UNKNOWN_ERROR_MESSAGE =
  "AIレビューの生成中にエラーが発生しました。しばらく時間を置いてから再試行してください。";

/**
 * The message stored in ai_reviews.error_message and shown to the learner as is, so no error's own
 * text goes there: an ApiError carries the raw English JSON body, and a network failure ("fetch
 * failed", ECONNRESET) is just as raw. The status code alone is enough for an operator, who gets
 * the full (redacted) text from the server log (logGeminiFailure()).
 */
export function toUserFacingErrorMessage(error: unknown): string {
  if (isRateLimitError(error)) {
    return RATE_LIMIT_MESSAGE;
  }
  if (isRetryableError(error)) {
    return OVERLOADED_MESSAGE;
  }
  if (isTimeoutError(error)) {
    return TIMEOUT_MESSAGE;
  }
  if (error instanceof ApiError) {
    return `AIレビューの生成中にエラーが発生しました（コード: ${error.status}）。`;
  }
  return UNKNOWN_ERROR_MESSAGE;
}

function logGeminiFailure(error: unknown, apiKey: string): void {
  if (isTimeoutError(error)) {
    return;
  }
  const label = error instanceof ApiError ? `status=${error.status}` : "(no status)";
  console.error(`Gemini APIエラー ${label}:`, toSafeError(error, apiKey).message);
}

function toSafeError(error: unknown, apiKey: string): Error {
  if (error instanceof Error) {
    return new Error(redactApiKey(error.message, apiKey));
  }
  return new Error(
    error
      ? redactApiKey(String(error), apiKey)
      : "Gemini APIリクエスト中に不明なエラーが発生しました。"
  );
}

function addUsage(
  total: TokenUsage,
  usageMetadata: GenerateContentResponseUsageMetadata | undefined
): TokenUsage {
  return {
    promptTokens: addTokenCount(total.promptTokens, usageMetadata?.promptTokenCount ?? null),
    completionTokens: addTokenCount(
      total.completionTokens,
      usageMetadata?.candidatesTokenCount ?? null
    ),
    thoughtsTokens: addTokenCount(total.thoughtsTokens, usageMetadata?.thoughtsTokenCount ?? null),
  };
}

/** Per-call knobs. Review and rubric drafts use the defaults; the chat passes its own. */
interface GenerationTuning {
  maxOutputTokens: number;
  temperature: number;
  requestTimeoutMs: number;
  totalBudgetMs: number;
}

const REVIEW_TUNING: GenerationTuning = {
  maxOutputTokens: GEMINI_MAX_OUTPUT_TOKENS,
  temperature: GEMINI_TEMPERATURE,
  requestTimeoutMs: GEMINI_REQUEST_TIMEOUT_MS,
  totalBudgetMs: GEMINI_TOTAL_BUDGET_MS,
};

interface StructuredRequest<T> {
  apiKey: string;
  systemInstruction: string;
  contents: string;
  /** null asks for plain text (the chat answers in Markdown, not JSON). */
  responseSchema: Schema | null;
  parse: (
    text: string | undefined,
    response: GenerateContentResponse
  ) => { ok: true; value: T } | { ok: false; reason: string };
  models: readonly GeminiModelConfig[];
  tuning?: GenerationTuning;
}

function modelChainFor(modelName?: string): readonly GeminiModelConfig[] {
  if (!modelName) {
    return GEMINI_MODEL_CONFIGS;
  }
  const registered = GEMINI_MODEL_CONFIGS.find((model) => model.name === modelName);
  // A dry-run candidate may not be registered yet; it still needs a thinking level.
  return [registered ?? { name: modelName, thinkingLevel: GEMINI_THINKING_LEVEL }];
}

function hasTimeForAttempt(deadlineAt: number, delayMs = 0): boolean {
  return Date.now() + delayMs + GEMINI_RETRY_MIN_ATTEMPT_MS < deadlineAt;
}

function isModelMissingError(error: unknown): error is ApiError {
  return error instanceof ApiError && error.status === 404;
}

/** Per-attempt timeout only. An overall-deadline abort is not a reason to start another model. */
function isPerAttemptTimeout(error: unknown, overallSignal: AbortSignal): boolean {
  return isTimeoutError(error) && !overallSignal.aborted;
}

function isSwitchableGeminiError(error: unknown, overallSignal: AbortSignal): boolean {
  return (
    isRetryableError(error) ||
    isModelMissingError(error) ||
    isPerAttemptTimeout(error, overallSignal)
  );
}

function switchLabel(error: unknown): string {
  if (error instanceof ApiError) {
    return `status=${error.status}`;
  }
  return "timeout";
}

interface ChainResponse {
  response: GenerateContentResponse;
  modelIndex: number;
}

interface ChainStop {
  response?: undefined;
  error: unknown;
}

/**
 * Calls Gemini for validated JSON. A response that fails validation is regenerated once, on the
 * model that produced it. Every generation, model switch, and backoff wait shares one
 * GEMINI_TOTAL_BUDGET_MS deadline so the route's maxDuration still holds. Tokens of every
 * response are summed, including a failed first one, because Gemini bills them.
 * Congestion (429/500/503), a per-attempt timeout, and 404 move to the next model without waiting.
 * A 404, a per-attempt timeout, or a 400 from a later model drops only that model. When time
 * remains, the rest of that round is still called; a model never called is not retried later.
 * Models that already failed with a retryable status are still backed off. A 400 from the first
 * model stops the chain, as do 401, 403, and 504: the request, the key, or the prompt is at fault.
 */
async function generateValidatedJson<T>({
  apiKey,
  systemInstruction,
  contents,
  responseSchema,
  parse,
  models,
  tuning = REVIEW_TUNING,
}: StructuredRequest<T>): Promise<{ value: T; usage: TokenUsage; modelUsed: string }> {
  if (!apiKey) {
    throw new Error("Gemini APIキーが設定されていません");
  }
  if (models.length === 0) {
    throw new Error("Geminiモデルが設定されていません");
  }

  const ai = new GoogleGenAI({ apiKey });
  let usage: TokenUsage = { promptTokens: null, completionTokens: null, thoughtsTokens: null };
  let lastReason = EMPTY_RESPONSE_MESSAGE;
  // Validation retries stay on the model that answered, so two graders are not mixed into one score.
  let startIndex = 0;

  // Cap attempts plus waits at GEMINI_TOTAL_BUDGET_MS even when a call hangs until its own timeout
  // instead of failing fast (maxDuration guard).
  const deadlineAt = Date.now() + tuning.totalBudgetMs;
  const overallSignal = AbortSignal.timeout(tuning.totalBudgetMs);

  const callModel = (model: GeminiModelConfig) =>
    ai.models.generateContent({
      model: model.name,
      contents,
      config: {
        systemInstruction,
        maxOutputTokens: tuning.maxOutputTokens,
        temperature: tuning.temperature,
        ...(responseSchema
          ? { responseMimeType: "application/json", responseSchema }
          : { responseMimeType: "text/plain" }),
        thinkingConfig: {
          thinkingLevel: model.thinkingLevel,
        },
        abortSignal: AbortSignal.any([AbortSignal.timeout(tuning.requestTimeoutMs), overallSignal]),
      },
    });

  const requestChain = async (chainStart: number): Promise<ChainResponse | ChainStop> => {
    const skipped = new Set<number>();
    const retryableIndexes = new Set<number>();
    // Shown to the learner when a later model is simply missing or rejects its own parameters.
    let lastRetryable: ApiError | undefined;
    let lastError: unknown;

    const hasRetryableLeft = () =>
      [...retryableIndexes].some((index) => index >= chainStart && !skipped.has(index));

    for (let round = 0; round <= GEMINI_MAX_RETRIES; round++) {
      if (round > 0) {
        const delay = GEMINI_RETRY_BASE_DELAY_MS * 2 ** (round - 1);
        // A retry with less than GEMINI_RETRY_MIN_ATTEMPT_MS left is aborted before Gemini
        // answers, and the prompt is still billed.
        if (!lastRetryable || !hasTimeForAttempt(deadlineAt, delay)) {
          return { error: lastRetryable ?? lastError };
        }
        console.warn(
          `Gemini API一時エラー status=${lastRetryable.status} (試行 ${round}/${GEMINI_MAX_RETRIES + 1})、${delay}ms後にリトライ`
        );
        await sleep(delay);
      }

      const planned: number[] = [];
      for (let index = chainStart; index < models.length; index++) {
        if (skipped.has(index)) {
          continue;
        }
        // Later rounds call only models that were congested. A 404 or a timeout stays out.
        if (round > 0 && !retryableIndexes.has(index)) {
          continue;
        }
        planned.push(index);
      }

      let attempted = 0;
      for (let position = 0; position < planned.length; position++) {
        if (overallSignal.aborted || (attempted > 0 && !hasTimeForAttempt(deadlineAt))) {
          break;
        }
        attempted++;
        const index = planned[position];
        const model = models[index];
        const next = planned[position + 1];
        try {
          const response = await callModel(model);
          return { response, modelIndex: index };
        } catch (error) {
          // A call cut off by the overall deadline says nothing new. Keep the status that caused
          // the retry so a 503 is not reported as a timeout. A per-attempt timeout is a slow answer.
          const cutByDeadline = isTimeoutError(error) && overallSignal.aborted;
          if (cutByDeadline) {
            return { error: lastRetryable ?? error };
          }

          // A model that this round never reaches is absent from later retries, which only
          // call indexes that already returned 429/500/503.
          const canTryNext = next !== undefined && hasTimeForAttempt(deadlineAt);
          const switchToNext = canTryNext && isSwitchableGeminiError(error, overallSignal);
          const warnSwitch = () => {
            if (next === undefined) {
              return;
            }
            // Congestion is usually per model, so skip it instead of waiting on the same id.
            console.warn(
              `Geminiモデルを切り替えます ${model.name} → ${models[next].name} (${switchLabel(error)})`
            );
          };

          if (isModelMissingError(error)) {
            // Retrying a removed id will not bring it back. The pinned constant has to change.
            console.error(
              `Geminiモデルが見つかりません model=${model.name} status=404。` +
                "app/constants/gemini.ts を更新してください"
            );
            skipped.add(index);
            lastError = error;
            if (switchToNext) {
              warnSwitch();
              continue;
            }
            break;
          }

          if (isPerAttemptTimeout(error, overallSignal)) {
            skipped.add(index);
            retryableIndexes.delete(index);
            lastError = error;
            if (!hasRetryableLeft()) {
              lastRetryable = undefined;
            }
            if (switchToNext) {
              warnSwitch();
              continue;
            }
            break;
          }

          if (isRetryableError(error)) {
            lastRetryable = error;
            retryableIndexes.add(index);
            lastError = error;
            if (switchToNext) {
              warnSwitch();
              continue;
            }
            break;
          }

          if (error instanceof ApiError && error.status === 400) {
            // The first model's 400 is the request itself. A later model's 400 is its own
            // parameters: drop only that model and keep walking while time remains.
            if (index === chainStart) {
              return { error };
            }
            skipped.add(index);
            lastError = error;
            if (canTryNext) {
              warnSwitch();
              continue;
            }
            break;
          }

          return { error };
        }
      }

      // attempted === 0 keeps the previous error (the deadline closed before a new call).
      if (attempted === 0 || !hasRetryableLeft()) {
        return { error: lastRetryable ?? lastError };
      }
    }

    return { error: lastRetryable ?? lastError };
  };

  for (
    let validationAttempt = 0;
    validationAttempt < GEMINI_VALIDATION_ATTEMPTS;
    validationAttempt++
  ) {
    // Regeneration needs a full attempt window. Less than that is aborted, and still billed.
    if (validationAttempt > 0 && Date.now() + tuning.requestTimeoutMs > deadlineAt) {
      break;
    }

    const outcome = await requestChain(startIndex);
    // Once the call itself failed, the first response's validation reason no longer explains it
    // (a 503 must still read as "busy"). usage keeps tokens from responses already received.
    if (!outcome.response) {
      logGeminiFailure(outcome.error, apiKey);
      throw new ReviewGenerationError(
        toUserFacingErrorMessage(outcome.error),
        usage,
        classifyGeminiFailure(outcome.error),
        outcome.error instanceof ApiError ? outcome.error.status : null
      );
    }

    usage = addUsage(usage, outcome.response.usageMetadata);

    const parsed = parse(outcome.response.text, outcome.response);
    if (parsed.ok) {
      return {
        value: parsed.value,
        usage,
        modelUsed: models[outcome.modelIndex].name,
      };
    }
    lastReason = parsed.reason;
    startIndex = outcome.modelIndex;
    console.warn(
      `Gemini応答の検証に失敗 (試行 ${validationAttempt + 1}/${GEMINI_VALIDATION_ATTEMPTS}): ${parsed.reason}`
    );
  }

  throw new ReviewGenerationError(lastReason, usage, "invalid_response");
}

export function resolveScoreKind(
  submission: ReviewSubmission,
  gradingRubric: GradingRubric | null | undefined
): ScoreKind {
  if (submission.type === "url") {
    return "none";
  }
  return gradingRubric ? "rubric" : "estimated";
}

export async function generateReview({
  exerciseInstructions,
  submission,
  referenceAnswer,
  gradingRubric,
  starterFiles,
  codeExamples = true,
  apiKey,
  modelName,
}: GenerateReviewParams): Promise<ReviewResult> {
  const scoreKind = resolveScoreKind(submission, gradingRubric);
  const rubric = scoreKind === "rubric" ? (gradingRubric ?? null) : null;
  const files = submission.type === "code" ? submission.files : [];

  const {
    value: reviewJson,
    usage,
    modelUsed,
  } = await generateValidatedJson<ReviewJson>({
    apiKey,
    systemInstruction: SYSTEM_PROMPT,
    contents: buildUserPrompt(
      exerciseInstructions,
      submission,
      referenceAnswer,
      rubric,
      starterFiles,
      codeExamples
    ),
    responseSchema: buildReviewResponseSchema(scoreKind, rubric, files),
    parse: (text) => {
      const parsed = parseReviewResponse(text, scoreKind, rubric, reviewedFiles(files));
      return parsed.ok ? { ok: true, value: parsed.reviewJson } : parsed;
    },
    models: modelChainFor(modelName),
  });

  const overallScore = computeReviewScore(reviewJson);

  return {
    reviewJson,
    scoreKind,
    rubricVersion: rubric?.version ?? null,
    reviewContent: renderReviewMarkdown(reviewJson, overallScore, scoreKind),
    overallScore,
    passed: scoreKind === "rubric" ? isReviewPassed(reviewJson, overallScore) : null,
    modelUsed,
    ...usage,
  };
}

export const RUBRIC_DRAFT_SYSTEM_PROMPT = `Web技術講座の採点基準を作るアシスタントです。演習課題の内容と模範回答から、受講生の提出物が満たすべき要件（採点基準）を日本語で${GRADING_RUBRIC_DRAFT_MIN_REQUIREMENTS}〜${GRADING_RUBRIC_DRAFT_MAX_REQUIREMENTS}件作成し、指定されたJSON形式のみで返してください。

- name は短い要件名（100文字以内）
- description は達成/部分的/未達成を判定できる具体的な観点（500文字以内）
- 要件は互いに重複させず、課題文に書かれた内容を超える要求を足さない`;

export function buildRubricDraftPrompt(
  exerciseInstructions: string,
  referenceAnswer?: string | null
): string {
  const referenceSection = referenceAnswer ? `\n## 模範回答\n${referenceAnswer}\n` : "";
  return `## 課題内容\n${exerciseInstructions}\n${referenceSection}`;
}

const RUBRIC_DRAFT_RESPONSE_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    requirements: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: { name: REVIEW_TEXT_SCHEMA, description: REVIEW_TEXT_SCHEMA },
        required: ["name", "description"],
      },
      minItems: String(GRADING_RUBRIC_DRAFT_MIN_REQUIREMENTS),
      maxItems: String(GRADING_RUBRIC_DRAFT_MAX_REQUIREMENTS),
    },
  },
  required: ["requirements"],
};

export type GradingRubricDraft = { name: string; description: string }[];

/** Draft only: the caller expands it into the form; nothing is saved without an instructor. */
export async function generateGradingRubricDraft({
  exerciseInstructions,
  referenceAnswer,
  apiKey,
}: {
  exerciseInstructions: string;
  referenceAnswer?: string | null;
  apiKey: string;
}): Promise<GradingRubricDraft> {
  const { value } = await generateValidatedJson<GradingRubricDraft>({
    apiKey,
    systemInstruction: RUBRIC_DRAFT_SYSTEM_PROMPT,
    contents: buildRubricDraftPrompt(exerciseInstructions, referenceAnswer),
    responseSchema: RUBRIC_DRAFT_RESPONSE_SCHEMA,
    parse: (text) => {
      const parsed = parseModelJson(
        text,
        GradingRubricDraftSchema,
        "採点基準の下書きをJSONとして解釈できませんでした"
      );
      return parsed.ok
        ? { ok: true, value: parsed.data.requirements }
        : { ok: false, reason: parsed.reason };
    },
    models: modelChainFor(),
  });
  return value;
}

export interface ChatReplyResult extends TokenUsage {
  answer: string;
  modelUsed: string;
}

/**
 * One シンラビ chat answer in plain Markdown. Same model chain and key routing as the review, with
 * the chat's own output cap and time budget. A failure throws ReviewGenerationError with the tokens
 * already billed, so the caller can record them on the failed usage row.
 */
export async function generateChatReply({
  systemInstruction,
  contents,
  apiKey,
}: {
  systemInstruction: string;
  contents: string;
  apiKey: string;
}): Promise<ChatReplyResult> {
  const { value, usage, modelUsed } = await generateValidatedJson<string>({
    apiKey,
    systemInstruction,
    contents,
    responseSchema: null,
    parse: (text, response) => {
      const answer = text?.trim() ?? "";
      if (answer.length === 0) {
        return { ok: false, reason: "empty" };
      }
      // Plain text has no JSON to break, so a reply cut at the output cap would otherwise read as
      // complete. Say so instead of regenerating (a second call costs as much and may stop again).
      const cut = response.candidates?.[0]?.finishReason === FinishReason.MAX_TOKENS;
      return { ok: true, value: cut ? `${answer}${AI_CHAT_CUT_NOTE}` : answer };
    },
    models: GEMINI_MODEL_CONFIGS.map((model) => ({
      ...model,
      thinkingLevel: AI_CHAT_THINKING_LEVEL,
    })),
    tuning: {
      maxOutputTokens: AI_CHAT_MAX_OUTPUT_TOKENS,
      temperature: AI_CHAT_TEMPERATURE,
      requestTimeoutMs: AI_CHAT_REQUEST_TIMEOUT_MS,
      totalBudgetMs: AI_CHAT_TOTAL_BUDGET_MS,
    },
  });
  return { answer: value, modelUsed, ...usage };
}
