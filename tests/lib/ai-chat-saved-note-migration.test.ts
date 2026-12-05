import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  AI_CHAT_SAVED_CONVERSATION_MAX_TURNS,
  AI_CHAT_SAVED_NOTE_MEMO_MAX_LENGTH,
} from "@/app/constants/ai-chat";

const migration = readFileSync(
  join(
    process.cwd(),
    "supabase/migrations/20261203100000_add_ai_chat_saved_note_memo_and_follow_ups.sql"
  ),
  "utf8"
);

describe("ai_chat_saved_notes のメモ・会話のマイグレーション (#607)", () => {
  it("CHECK の上限が定数と同じ", () => {
    expect(migration).toContain(
      `jsonb_array_length(follow_ups) BETWEEN 1 AND ${AI_CHAT_SAVED_CONVERSATION_MAX_TURNS - 1}`
    );
    expect(migration).toContain(`char_length(memo) <= ${AI_CHAT_SAVED_NOTE_MEMO_MAX_LENGTH}`);
  });

  it("受講生が変えられるのはメモだけ", () => {
    expect(migration).toContain(
      "GRANT UPDATE (memo) ON public.ai_chat_saved_notes TO authenticated"
    );
  });
});
