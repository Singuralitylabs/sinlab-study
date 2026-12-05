-- =====================================================
-- AIレビューの直し方のヒントでコード例を出すか (#610)
--
-- learning_themes.ai_review_code_examples: false のテーマでは、AIレビューの
-- 「直し方のヒント」と指摘箇所のコメントに書き直したコードを出さず、AI への頼み方と
-- 確かめ方を書かせる。受講生がコードを手で書かないテーマ（AI駆動開発）向け。
-- 秘匿ではないため、受講者も既存の RLS どおり公開テーマの値を読める。
-- =====================================================

ALTER TABLE public.learning_themes
  ADD COLUMN IF NOT EXISTS ai_review_code_examples BOOLEAN NOT NULL DEFAULT true;

COMMENT ON COLUMN public.learning_themes.ai_review_code_examples IS
  'AIレビューの直し方のヒントでコード例を示すか。受講生がコードを手で書かないテーマでは false';
