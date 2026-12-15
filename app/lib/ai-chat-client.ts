import {
  AI_CHAT_HISTORY_MAX_MESSAGES,
  AI_CHAT_MESSAGE_MAX_LENGTH,
  AI_CHAT_SAVED_CONVERSATION_MAX_TURNS,
  type AiChatKind,
} from "@/app/constants/ai-chat";
import type { ChatUsageSummary } from "./ai-chat-limits";

export interface ChatTurn {
  id: number;
  question: string;
  /** null while the answer is on its way; failed questions are dropped instead of kept. */
  answer: string | null;
  /** Put back from a saved note by 「続けて聞く」: already in the review list, so no save button. */
  restored?: boolean;
}

/**
 * The turns 「この会話をまとめて残す」 saves: answered ones only, the latest
 * AI_CHAT_SAVED_CONVERSATION_MAX_TURNS, oldest first. The API takes the first as question / answer
 * and the rest as followUps.
 */
export function conversationToSave(
  turns: readonly ChatTurn[]
): { question: string; answer: string; followUps: { question: string; answer: string }[] } | null {
  const answered = turns
    .filter((turn): turn is ChatTurn & { answer: string } => !!turn.answer)
    .slice(-AI_CHAT_SAVED_CONVERSATION_MAX_TURNS)
    .map((turn) => ({ question: turn.question, answer: turn.answer }));
  const [first, ...rest] = answered;
  if (!first || rest.length === 0) {
    return null;
  }
  return { question: first.question, answer: first.answer, followUps: rest };
}

/**
 * The history sent with the next question: answered turns only, newest last, within the API's
 * cap. An unanswered turn is never sent, so the server never sees a question without its reply.
 */
export function buildChatHistory(
  turns: readonly ChatTurn[]
): { role: "user" | "assistant"; content: string }[] {
  const answered = turns.filter((turn): turn is ChatTurn & { answer: string } => !!turn.answer);
  return answered
    .flatMap((turn) => [
      { role: "user" as const, content: turn.question },
      { role: "assistant" as const, content: turn.answer },
    ])
    .slice(-AI_CHAT_HISTORY_MAX_MESSAGES);
}

export function formatChatRemaining(usage: ChatUsageSummary): string {
  return usage.period === "daily"
    ? `今日はあと ${usage.remaining} 回`
    : `お試しであと ${usage.remaining} 回`;
}

/** Starter questions shown before the first message; tapping one fills the input. */
/** A slide with an article (#589) arrives as "text", so it gets the article suggestions. */
export function chatSuggestions(contentType: AiChatKind): string[] {
  return contentType === "text"
    ? [
        "この記事の要点を3行で教えて",
        "〇〇がよく分からないので、やさしく説明して",
        "この記事の例をもう1つ見せて",
      ]
    : ["この課題は何から始めればいい？", "エラーの読み方を教えて", "提出のどこが足りないか教えて"];
}

const ASK_STATUS_LABEL = { partial: "部分的", unmet: "未達成" } as const;

/**
 * The question 「シンラビに聞く」 puts in the box (not sent: the learner may edit it first). Built on
 * the content page from the learner's own latest review, so the comment never travels in the URL.
 * The comment is shortened to keep the whole question within AI_CHAT_MESSAGE_MAX_LENGTH.
 */
export function buildReviewItemQuestion(item: {
  requirementName: string;
  comment: string;
  status: "partial" | "unmet";
}): string {
  const head = `AIレビューで「${item.requirementName}」が${ASK_STATUS_LABEL[item.status]}だったよ。`;
  const tail = "どこをどう直せばいいか、考え方を教えて。";
  const comment = item.comment.trim().replace(/\s+/g, " ");
  if (comment === "") {
    return `${head}${tail}`.slice(0, AI_CHAT_MESSAGE_MAX_LENGTH);
  }
  const frame = (text: string) => `${head}コメントは「${text}」だった。${tail}`;
  const room = AI_CHAT_MESSAGE_MAX_LENGTH - frame("").length;
  if (room <= 1) {
    return `${head}${tail}`.slice(0, AI_CHAT_MESSAGE_MAX_LENGTH);
  }
  return frame(comment.length <= room ? comment : `${comment.slice(0, room - 1)}…`);
}
