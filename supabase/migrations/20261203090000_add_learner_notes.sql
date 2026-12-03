-- learner_notes: the learner's own notes in the review list (#607 PR 2).
-- A note belongs to a theme + content, a theme only (テーマ全体), or nothing (その他).
-- Existing free memos (review_notes.requirement_key IS NULL) are copied in once; the old rows
-- stay untouched so this migration is not destructive (docs/database.md 7章).

CREATE TABLE IF NOT EXISTS public.learner_notes (
  id BIGSERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  theme_id INTEGER NULL REFERENCES public.learning_themes(id) ON DELETE CASCADE,
  content_id INTEGER NULL REFERENCES public.learning_contents(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Same caps as LEARNER_NOTE_TITLE_MAX_LENGTH / LEARNER_NOTE_BODY_MAX_LENGTH.
  CONSTRAINT learner_notes_title_length CHECK (char_length(title) BETWEEN 1 AND 80),
  CONSTRAINT learner_notes_body_length CHECK (char_length(body) <= 2000),
  -- A content note always carries its theme, so その他 (both NULL) never hides a content note.
  CONSTRAINT learner_notes_content_needs_theme CHECK (content_id IS NULL OR theme_id IS NOT NULL)
);

COMMENT ON TABLE public.learner_notes IS
  '復習リストの「自分のメモ」。theme_id / content_id とも NULL は「その他」、content_id だけ NULL はテーマ全体のメモ';

CREATE INDEX IF NOT EXISTS idx_learner_notes_user_created
  ON public.learner_notes (user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_learner_notes_theme_id ON public.learner_notes (theme_id);
CREATE INDEX IF NOT EXISTS idx_learner_notes_content_id ON public.learner_notes (content_id);

CREATE TRIGGER update_learner_notes_updated_at
  BEFORE UPDATE ON public.learner_notes
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

ALTER TABLE public.learner_notes ENABLE ROW LEVEL SECURITY;

-- Owner only, staff included (a learner's own study record, like review_notes).
DROP POLICY IF EXISTS "Owners can view own learner notes" ON public.learner_notes;
CREATE POLICY "Owners can view own learner notes"
  ON public.learner_notes FOR SELECT
  TO authenticated
  USING (user_id = (select get_user_id()));

-- The EXISTS go through learning_themes / learning_contents / learning_phases' own SELECT RLS, so
-- a trial user cannot attach a note to something outside the trial set even via PostgREST, and the
-- content must sit in the given theme.
DROP POLICY IF EXISTS "Owners can insert own learner notes" ON public.learner_notes;
CREATE POLICY "Owners can insert own learner notes"
  ON public.learner_notes FOR INSERT
  TO authenticated
  WITH CHECK (
    user_id = (select get_user_id())
    AND (
      learner_notes.theme_id IS NULL
      OR EXISTS (SELECT 1 FROM public.learning_themes lt WHERE lt.id = learner_notes.theme_id)
    )
    AND (
      learner_notes.content_id IS NULL
      OR EXISTS (
        SELECT 1
        FROM public.learning_contents lc
        INNER JOIN public.learning_phases lp ON lp.id = lc.phase_id
        WHERE lc.id = learner_notes.content_id AND lp.theme_id = learner_notes.theme_id
      )
    )
  );

-- Only title / body change after creation (column grants below), so the target needs no re-check.
DROP POLICY IF EXISTS "Owners can update own learner notes" ON public.learner_notes;
CREATE POLICY "Owners can update own learner notes"
  ON public.learner_notes FOR UPDATE
  TO authenticated
  USING (user_id = (select get_user_id()))
  WITH CHECK (user_id = (select get_user_id()));

DROP POLICY IF EXISTS "Owners can delete own learner notes" ON public.learner_notes;
CREATE POLICY "Owners can delete own learner notes"
  ON public.learner_notes FOR DELETE
  TO authenticated
  USING (user_id = (select get_user_id()));

REVOKE UPDATE ON public.learner_notes FROM authenticated;
GRANT UPDATE (title, body) ON public.learner_notes TO authenticated;

-- ---------- copy existing free memos ----------

-- Runs as the migration owner (RLS bypassed). Only non-blank memos on contents that still exist.
-- The NOT EXISTS makes it safe to run again after deploy, to pick up memos written on the old screen
-- between this migration and the deploy (release steps: docs/database.md 3.31). Re-run only once, right
-- after the deploy: the match is on the body, so a copied note the learner later edited or deleted
-- would come back with its old text.
INSERT INTO public.learner_notes (user_id, theme_id, content_id, title, body, created_at, updated_at)
SELECT rn.user_id, lp.theme_id, rn.content_id, '学習メモ', rn.memo, rn.created_at, rn.updated_at
FROM public.review_notes rn
INNER JOIN public.learning_contents lc ON lc.id = rn.content_id
INNER JOIN public.learning_phases lp ON lp.id = lc.phase_id
WHERE rn.requirement_key IS NULL
  AND rn.memo IS NOT NULL
  AND btrim(rn.memo) <> ''
  AND NOT EXISTS (
    SELECT 1
    FROM public.learner_notes ln
    WHERE ln.user_id = rn.user_id
      AND ln.content_id = rn.content_id
      AND ln.title = '学習メモ'
      AND ln.body = rn.memo
  );
