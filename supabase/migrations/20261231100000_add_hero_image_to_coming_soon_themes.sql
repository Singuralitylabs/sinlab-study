-- =====================================================
-- 準備中テーマの横長画像 (#680)
--
-- 準備中テーマのページを公開中のテーマと同じ見た目にするため、
-- get_coming_soon_themes() の返す列に hero_image_url を足す。
-- 対象の行・ステータス判定・権限は変えない（列は表示用の画像パスだけ）。
--
-- 返す列の変更は CREATE OR REPLACE ではできないため、DROP して作り直す。
-- DROP で権限も消えるので、REVOKE / GRANT をやり直す。
-- =====================================================

DROP FUNCTION IF EXISTS public.get_coming_soon_themes();

CREATE FUNCTION public.get_coming_soon_themes()
RETURNS TABLE (
  id INTEGER,
  name TEXT,
  description TEXT,
  image_url TEXT,
  hero_image_url TEXT,
  display_order INTEGER
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  -- Same status gate as the (authenticated) layout: rejected / unregistered callers see nothing.
  -- Theme conditions must stay the same as get_coming_soon_phases().
  SELECT t.id, t.name::text, t.description, t.image_url, t.hero_image_url, t.display_order
  FROM public.learning_themes t
  WHERE t.is_coming_soon = true
    AND t.is_published IS NOT TRUE
    AND t.is_deleted = false
    AND (SELECT public.get_user_status()) IN ('active', 'trial')
  ORDER BY t.display_order, t.id;
$$;

-- Supabase's default privileges grant EXECUTE to anon and authenticated
-- explicitly, so revoking from PUBLIC alone is not enough.
REVOKE ALL ON FUNCTION public.get_coming_soon_themes() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_coming_soon_themes() TO authenticated, service_role;
