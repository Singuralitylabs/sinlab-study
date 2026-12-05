import { describe, expect, it } from "vitest";
import {
  AI_CHAT_HISTORY_MAX_MESSAGES,
  AI_CHAT_MESSAGE_MAX_LENGTH,
  AI_CHAT_SAVED_CONVERSATION_MAX_TURNS,
} from "@/app/constants/ai-chat";
import {
  buildChatHistory,
  buildReviewItemQuestion,
  conversationToSave,
  formatChatRemaining,
} from "@/app/lib/ai-chat-client";

describe("buildChatHistory", () => {
  it("回答済みの往復だけを古い順に入れる", () => {
    expect(
      buildChatHistory([
        { id: 1, question: "q1", answer: "a1" },
        { id: 2, question: "q2", answer: null },
      ])
    ).toEqual([
      { role: "user", content: "q1" },
      { role: "assistant", content: "a1" },
    ]);
  });

  it(`直近 ${AI_CHAT_HISTORY_MAX_MESSAGES} 件までにする（質問から始まる）`, () => {
    const turns = Array.from({ length: 5 }, (_, i) => ({
      id: i,
      question: `q${i}`,
      answer: `a${i}`,
    }));
    const history = buildChatHistory(turns);
    expect(history).toHaveLength(AI_CHAT_HISTORY_MAX_MESSAGES);
    expect(history[0]).toEqual({ role: "user", content: "q2" });
    expect(history.at(-1)).toEqual({ role: "assistant", content: "a4" });
  });
});

describe("formatChatRemaining", () => {
  it("有料会員は今日、お試しは通算の残りを出す", () => {
    expect(formatChatRemaining({ remaining: 18, limit: 20, period: "daily", resetsAt: "x" })).toBe(
      "今日はあと 18 回"
    );
    expect(
      formatChatRemaining({ remaining: 3, limit: 5, period: "lifetime", resetsAt: null })
    ).toBe("お試しであと 3 回");
  });
});

describe("buildReviewItemQuestion", () => {
  it("要件名・状態・コメントを入れた質問にする", () => {
    expect(
      buildReviewItemQuestion({
        requirementName: "入力チェック",
        comment: "空のときの\n扱いがない",
        status: "partial",
      })
    ).toBe(
      "AIレビューで「入力チェック」が部分的だったよ。コメントは「空のときの 扱いがない」だった。どこをどう直せばいいか、考え方を教えて。"
    );
    expect(
      buildReviewItemQuestion({ requirementName: "出力", comment: " ", status: "unmet" })
    ).toBe("AIレビューで「出力」が未達成だったよ。どこをどう直せばいいか、考え方を教えて。");
  });

  it(`長いコメントは縮めて ${AI_CHAT_MESSAGE_MAX_LENGTH} 文字に収める`, () => {
    const question = buildReviewItemQuestion({
      requirementName: "要件",
      comment: "あ".repeat(1000),
      status: "unmet",
    });
    expect(question.length).toBe(AI_CHAT_MESSAGE_MAX_LENGTH);
    expect(question).toContain("…」だった。");
  });
});

describe("conversationToSave", () => {
  it("回答済みの往復が2つ以上のときだけ、最初とそれ以降に分ける", () => {
    expect(conversationToSave([{ id: 1, question: "q1", answer: "a1" }])).toBeNull();
    expect(
      conversationToSave([
        { id: 1, question: "q1", answer: "a1" },
        { id: 2, question: "q2", answer: "a2" },
        { id: 3, question: "q3", answer: null },
      ])
    ).toEqual({ question: "q1", answer: "a1", followUps: [{ question: "q2", answer: "a2" }] });
  });

  it(`${AI_CHAT_SAVED_CONVERSATION_MAX_TURNS} 往復を超えたら最後の分だけ残す`, () => {
    const turns = Array.from({ length: 12 }, (_, i) => ({
      id: i,
      question: `q${i}`,
      answer: `a${i}`,
    }));
    const saved = conversationToSave(turns);
    expect(saved?.question).toBe("q2");
    expect(saved?.followUps).toHaveLength(AI_CHAT_SAVED_CONVERSATION_MAX_TURNS - 1);
  });
});
