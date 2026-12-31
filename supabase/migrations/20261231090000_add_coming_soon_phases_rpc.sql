-- =====================================================
-- 準備中テーマのフェーズ一覧 (#678)
--
-- 受講者が準備中テーマ（#593）を開いたときに見せるフェーズの見出しを返す。
-- learning_phases / learning_themes の RLS は広げない（理由は docs/database.md 3.1節）。
--
-- フェーズ自体の is_published は見ない。公開前のテーマではフェーズも非公開のまま
-- 登録されていることが多く、絞ると一覧が空になるため。コンテンツの情報は
-- タイトルや件数も含めて返さない。
-- =====================================================

CREATE OR REPLACE FUNCTION public.get_coming_soon_phases()
RETURNS TABLE (
  id INTEGER,
  theme_id INTEGER,
  name TEXT,
  description TEXT,
  is_appendix BOOLEAN
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  -- Theme conditions and status gate must stay the same as get_coming_soon_themes().
  SELECT p.id, p.theme_id, p.name::text, p.description, p.is_appendix
  FROM public.learning_phases p
  INNER JOIN public.learning_themes t ON t.id = p.theme_id
  WHERE t.is_coming_soon = true
    AND t.is_published IS NOT TRUE
    AND t.is_deleted = false
    AND p.is_deleted = false
    AND (SELECT public.get_user_status()) IN ('active', 'trial')
  -- Same order as comparePhaseLevel(): main course first, then appendices.
  ORDER BY p.theme_id, p.is_appendix, p.display_order, p.id;
$$;

-- Supabase's default privileges grant EXECUTE to anon and authenticated
-- explicitly, so revoking from PUBLIC alone is not enough.
REVOKE ALL ON FUNCTION public.get_coming_soon_phases() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_coming_soon_phases() TO authenticated, service_role;
