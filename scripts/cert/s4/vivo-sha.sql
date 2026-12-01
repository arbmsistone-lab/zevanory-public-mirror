-- SHA-256 do estado das tabelas vivas tocadas pelo S4 (para provar ensaio sem efeito, no-op e reversão exata).
SET TimeZone = 'UTC';
SELECT 'V', encode(sha256(convert_to(coalesce(string_agg(x, chr(10) ORDER BY x COLLATE "C"), ''), 'UTF8')), 'hex') FROM (
  SELECT 'ar|' || to_jsonb(a)::text x FROM public.agent_runs a UNION ALL
  SELECT 'oc|' || to_jsonb(m)::text FROM public.zevanory_owner_chat_messages m UNION ALL
  SELECT 'fd|' || to_jsonb(f)::text FROM public.zevanory_funnel_daily f UNION ALL
  SELECT 'fv|' || to_jsonb(v)::text FROM public.zevanory_funnel_visitors v UNION ALL
  SELECT 'sq|' || to_jsonb(s)::text FROM public.zevanory_owner_chat_seq s UNION ALL
  SELECT 'vg|' || to_jsonb(g)::text FROM public.zevanory_vigia_state g) u;
