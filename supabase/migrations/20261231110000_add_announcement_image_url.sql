-- =====================================================
-- announcements.image_url（#682）
--
-- お知らせの見出し画像（任意・1枚）。ホームの未読のお知らせ・一覧・詳細に出す。
-- 値は learning_themes.image_url と同じ相対パス
-- （/storage/v1/object/public/content-images/announcements/<UUID>.<ext>）で、
-- 表示時に resolveStorageUrl() で URL にする。
-- 既存の RLS は行単位のため変更しない。バケット content-images（公開）も既存のものを使う。
-- =====================================================

ALTER TABLE public.announcements
  ADD COLUMN IF NOT EXISTS image_url TEXT;

COMMENT ON COLUMN public.announcements.image_url IS
  '見出し画像の相対パス（/storage/v1/object/public/content-images/announcements/...）。NULL は画像なし。公開バケットのため URL を知っていれば誰でも見られる';
