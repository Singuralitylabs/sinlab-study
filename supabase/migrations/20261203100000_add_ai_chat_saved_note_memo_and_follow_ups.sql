-- ai_chat_saved_notes: the learner's memo on a saved answer, and whole conversations (#607 PR 3).
-- Additive only (two nullable columns, one UPDATE policy), so existing rows and readers keep working.

-- A saved conversation keeps its first turn in question / answer (so every existing reader and
-- CHECK still applies) and the later turns here, oldest first. NULL = a single saved answer.
ALTER TABLE public.ai_chat_saved_notes
  ADD COLUMN IF NOT EXISTS follow_ups JSONB NULL,
  ADD COLUMN IF NOT EXISTS memo TEXT NULL;

-- Shape and per-turn lengths are checked by the API (AiChatSavedNoteCreateSchema). The DB keeps
-- the outer bounds: an array of at most AI_CHAT_SAVED_CONVERSATION_MAX_TURNS - 1 turns, and a byte
-- cap with room for 9 x (500 + 2000) chars of multibyte text.
ALTER TABLE public.ai_chat_saved_notes
  DROP CONSTRAINT IF EXISTS ai_chat_saved_notes_follow_ups_shape;
ALTER TABLE public.ai_chat_saved_notes
  ADD CONSTRAINT ai_chat_saved_notes_follow_ups_shape CHECK (
    follow_ups IS NULL
    OR (
      jsonb_typeof(follow_ups) = 'array'
      AND jsonb_array_length(follow_ups) BETWEEN 1 AND 9
      AND octet_length(follow_ups::text) <= 100000
    )
  );

-- Same cap as AI_CHAT_SAVED_NOTE_MEMO_MAX_LENGTH. Blank memos are stored as NULL by the API.
ALTER TABLE public.ai_chat_saved_notes
  DROP CONSTRAINT IF EXISTS ai_chat_saved_notes_memo_length;
ALTER TABLE public.ai_chat_saved_notes
  ADD CONSTRAINT ai_chat_saved_notes_memo_length CHECK (memo IS NULL OR char_length(memo) <= 500);

COMMENT ON COLUMN public.ai_chat_saved_notes.follow_ups IS
  '会話をまとめて残したときの2往復目以降（[{question, answer}]、古い順）。1件だけ残したときは NULL';
COMMENT ON COLUMN public.ai_chat_saved_notes.memo IS '受講生が保存した回答に付けたメモ（500文字まで）';

-- Only the memo changes after saving (column grant below), so the content needs no re-check.
DROP POLICY IF EXISTS "Owners can update own ai chat saved notes" ON public.ai_chat_saved_notes;
CREATE POLICY "Owners can update own ai chat saved notes"
  ON public.ai_chat_saved_notes FOR UPDATE
  TO authenticated
  USING (user_id = (select get_user_id()))
  WITH CHECK (user_id = (select get_user_id()));

REVOKE UPDATE ON public.ai_chat_saved_notes FROM authenticated;
GRANT UPDATE (memo) ON public.ai_chat_saved_notes TO authenticated;
