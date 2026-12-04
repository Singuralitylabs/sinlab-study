-- 復習リストの分類をユーザーの操作だけで動かす（#623）。追加だけで、既存の行は書き換えない。

-- Set when the learner presses 「要復習に戻す」 and cleared by 「理解した」. Without it, an
-- understood_at of NULL could not tell "never touched" from "moved back on purpose", and an item
-- the learner moved back would be counted as reviewed again by the release-time rule below.
ALTER TABLE public.review_notes ADD COLUMN IF NOT EXISTS reopened_at TIMESTAMPTZ NULL;

COMMENT ON COLUMN public.review_notes.reopened_at IS
  '「要復習に戻す」を押した時刻（「理解した」で NULL に戻す）。まだ操作していない項目と見分けるため';
COMMENT ON COLUMN public.review_notes.understood_at IS
  '「理解した」を押した時刻。分類（要復習 / 復習済み）はこれと reopened_at だけで決まる（#623）';

-- The moment this migration was applied in this environment. Items already achieved by a later
-- submission before it were 「克服済み」 under the old rule; they count as 復習済み unless the
-- learner moves them back, so the 要復習 count does not jump on release day. The value is fixed
-- in the function body here, so it is the same on every call and needs no table.
DO $$
BEGIN
  EXECUTE format(
    'CREATE OR REPLACE FUNCTION public.review_list_manual_status_since() '
    'RETURNS timestamptz LANGUAGE sql IMMUTABLE SET search_path = '''' AS %L',
    format('SELECT %L::timestamptz', now())
  );
END
$$;

COMMENT ON FUNCTION public.review_list_manual_status_since() IS
  '復習リストの分類をユーザー操作だけにした時刻（#623 のマイグレーションの適用時刻）。これより前に再提出で達成した項目は、操作が無ければ復習済みとみなす';

REVOKE ALL ON FUNCTION public.review_list_manual_status_since() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.review_list_manual_status_since() TO authenticated, service_role;
