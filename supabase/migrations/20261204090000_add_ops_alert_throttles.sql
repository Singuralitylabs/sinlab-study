-- =====================================================
-- 運用アラートの重複抑止 ops_alert_throttles と claim_ops_alert() を追加 (#615)
--
-- AIレビュー・シンラビ相談が Gemini の設定・残高・上限の問題で失敗したとき、
-- Slack に通知する。障害中は毎リクエストが失敗するため、同じ alert_key は
-- 一定時間に1回だけ通知し、その間に抑えた件数を数えて次の通知に載せる。
-- サーバーレスではメモリで抑えられないので DB に置く。日次まとめの二重送信
-- 防止（固定の alert_key と12時間の間隔）にも使う。
--
-- RLS を有効化し、ポリシーは作成しない（service_role からのみ読み書きする）。
-- =====================================================

CREATE TABLE IF NOT EXISTS public.ops_alert_throttles (
  alert_key TEXT PRIMARY KEY,
  last_notified_at TIMESTAMPTZ NOT NULL,
  suppressed_count INTEGER NOT NULL DEFAULT 0
);

COMMENT ON TABLE public.ops_alert_throttles IS
  '運用アラート（Slack）の重複抑止。alert_key ごとに最後に通知した日時と、その後に抑えた件数を持つ。service_role専用';
COMMENT ON COLUMN public.ops_alert_throttles.suppressed_count IS
  '最後の通知の後に、間隔内のため送らなかった件数。次の通知に載せて 0 に戻す';

ALTER TABLE public.ops_alert_throttles ENABLE ROW LEVEL SECURITY;

-- Policy-less tables are service_role only; the default grants would otherwise leave authenticated
-- holding every privilege behind RLS alone (#520).
REVOKE ALL ON TABLE public.ops_alert_throttles FROM PUBLIC, anon, authenticated;

-- Returns notify = true when the key was never sent or its last notice is at least
-- p_interval_seconds old; suppressed is then the count held back since that notice. Otherwise it
-- counts this one and returns notify = false. The row lock serializes concurrent failures so only
-- one of them sends.
CREATE OR REPLACE FUNCTION public.claim_ops_alert(p_alert_key TEXT, p_interval_seconds INTEGER)
RETURNS TABLE (notify BOOLEAN, suppressed INTEGER)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_last TIMESTAMPTZ;
  v_suppressed INTEGER;
BEGIN
  INSERT INTO public.ops_alert_throttles (alert_key, last_notified_at, suppressed_count)
  VALUES (p_alert_key, now(), 0)
  ON CONFLICT (alert_key) DO NOTHING;
  IF FOUND THEN
    RETURN QUERY SELECT true, 0;
    RETURN;
  END IF;

  SELECT t.last_notified_at, t.suppressed_count
    INTO v_last, v_suppressed
    FROM public.ops_alert_throttles t
   WHERE t.alert_key = p_alert_key
   FOR UPDATE;

  IF v_last <= now() - make_interval(secs => p_interval_seconds) THEN
    UPDATE public.ops_alert_throttles
       SET last_notified_at = now(), suppressed_count = 0
     WHERE alert_key = p_alert_key;
    RETURN QUERY SELECT true, v_suppressed;
  ELSE
    UPDATE public.ops_alert_throttles
       SET suppressed_count = suppressed_count + 1
     WHERE alert_key = p_alert_key;
    RETURN QUERY SELECT false, v_suppressed + 1;
  END IF;
END;
$$;

-- Supabase's default privileges grant EXECUTE to anon and authenticated explicitly, so revoking
-- from PUBLIC alone is not enough.
REVOKE ALL ON FUNCTION public.claim_ops_alert(TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_ops_alert(TEXT, INTEGER) TO service_role;
