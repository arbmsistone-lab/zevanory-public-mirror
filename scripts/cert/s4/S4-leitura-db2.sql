-- S4 leitura db-2 v1: SOMENTE LEITURA, no db-2, dos registros necessários ao S4 (valores, não hashes).
-- Mesma guarda, mesma transação (REPEATABLE READ READ ONLY, um snapshot) e mesmo transporte em partes do S3 v2.3.1
-- (H cabeçalho, T metadados por tabela, P pedaços <= 50.000 caracteres e <= 200.000 bytes). Sem strings de escape.
-- Seleção fixa: agent_runs desde 24/11 00:00Z; owner_chat_messages inteira; funnel_daily e funnel_visitors desde o
-- dia 24/11; zevanory_restore_preservado.zpc_records inteira. linhas_sha = SHA-256 das linhas (to_jsonb::text em
-- COLLATE "C", separadas por chr(10)); o prod-02 recalcula o mesmo valor depois da cópia.
SET statement_timeout = '120s';
SET lock_timeout = '2s';
SET idle_in_transaction_session_timeout = '60s';
SET work_mem = '16MB';
SET TimeZone = 'UTC'; SET DateStyle = 'ISO, YMD'; SET IntervalStyle = 'postgres'; SET extra_float_digits = 1; SET bytea_output = 'hex'; SET standard_conforming_strings = on;
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
-- Guarda (NC-05): falha ANTES da coleta se os limites não estiverem efetivos ou se a transação não for
-- READ ONLY/REPEATABLE READ; o erro aborta a transação (nada mais roda).
SELECT 'G' AS rec,
  CASE WHEN (SELECT count(*) FROM pg_settings WHERE (name, setting) IN (('statement_timeout','120000'),('lock_timeout','2000'),('idle_in_transaction_session_timeout','60000'),('work_mem','16384'))) = 4
       THEN 'LIMITES_OK' ELSE ('ERRO_LIMITES_NAO_EFETIVOS:' || clock_timestamp())::int::text END AS limites,
  CASE WHEN current_setting('transaction_read_only') = 'on' AND current_setting('transaction_isolation') = 'repeatable read'
       THEN 'TX_OK' ELSE ('ERRO_TRANSACAO:' || clock_timestamp())::int::text END AS tx;
DECLARE s4_partes NO SCROLL CURSOR FOR
WITH
sel AS (
  SELECT 'public'::text AS s, 'agent_runs'::text AS t, 'created_at >= 2026-11-24T00:00:00Z (janela e sobreposição conferida)'::text AS filtro,
    (SELECT coalesce(json_agg(to_jsonb(z) ORDER BY z.run_id::text COLLATE "C"), '[]'::json) FROM public.agent_runs z WHERE z.created_at >= '2026-11-24T00:00:00Z'::timestamptz) AS rj,
    (SELECT count(*) FROM public.agent_runs) AS n_total,
    (SELECT encode(sha256(convert_to(coalesce(string_agg(to_jsonb(z)::text, chr(10) ORDER BY to_jsonb(z)::text COLLATE "C"), ''), 'UTF8')), 'hex') FROM public.agent_runs z WHERE z.created_at >= '2026-11-24T00:00:00Z'::timestamptz) AS linhas_sha
  UNION ALL
  SELECT 'public'::text AS s, 'zevanory_owner_chat_messages'::text AS t, 'todas (item 8: equivalência dos campos comuns)'::text AS filtro,
    (SELECT coalesce(json_agg(to_jsonb(z) ORDER BY z.id), '[]'::json) FROM public.zevanory_owner_chat_messages z ) AS rj,
    (SELECT count(*) FROM public.zevanory_owner_chat_messages) AS n_total,
    (SELECT encode(sha256(convert_to(coalesce(string_agg(to_jsonb(z)::text, chr(10) ORDER BY to_jsonb(z)::text COLLATE "C"), ''), 'UTF8')), 'hex') FROM public.zevanory_owner_chat_messages z ) AS linhas_sha
  UNION ALL
  SELECT 'public'::text AS s, 'zevanory_funnel_daily'::text AS t, 'day >= 2026-11-24'::text AS filtro,
    (SELECT coalesce(json_agg(to_jsonb(z) ORDER BY z.day, z.page COLLATE "C", z.metric COLLATE "C"), '[]'::json) FROM public.zevanory_funnel_daily z WHERE z.day >= DATE '2026-11-24') AS rj,
    (SELECT count(*) FROM public.zevanory_funnel_daily) AS n_total,
    (SELECT encode(sha256(convert_to(coalesce(string_agg(to_jsonb(z)::text, chr(10) ORDER BY to_jsonb(z)::text COLLATE "C"), ''), 'UTF8')), 'hex') FROM public.zevanory_funnel_daily z WHERE z.day >= DATE '2026-11-24') AS linhas_sha
  UNION ALL
  SELECT 'public'::text AS s, 'zevanory_funnel_visitors'::text AS t, 'day >= 2026-11-24'::text AS filtro,
    (SELECT coalesce(json_agg(to_jsonb(z) ORDER BY z.day, z.page COLLATE "C", z.vhash COLLATE "C"), '[]'::json) FROM public.zevanory_funnel_visitors z WHERE z.day >= DATE '2026-11-24') AS rj,
    (SELECT count(*) FROM public.zevanory_funnel_visitors) AS n_total,
    (SELECT encode(sha256(convert_to(coalesce(string_agg(to_jsonb(z)::text, chr(10) ORDER BY to_jsonb(z)::text COLLATE "C"), ''), 'UTF8')), 'hex') FROM public.zevanory_funnel_visitors z WHERE z.day >= DATE '2026-11-24') AS linhas_sha
  UNION ALL
  SELECT 'zevanory_restore_preservado'::text AS s, 'zpc_records'::text AS t, 'todas'::text AS filtro,
    (SELECT coalesce(json_agg(to_jsonb(z) ORDER BY z.doc::text COLLATE "C"), '[]'::json) FROM zevanory_restore_preservado.zpc_records z ) AS rj,
    (SELECT count(*) FROM zevanory_restore_preservado.zpc_records) AS n_total,
    (SELECT encode(sha256(convert_to(coalesce(string_agg(to_jsonb(z)::text, chr(10) ORDER BY to_jsonb(z)::text COLLATE "C"), ''), 'UTF8')), 'hex') FROM zevanory_restore_preservado.zpc_records z ) AS linhas_sha),
cols AS (SELECT sl.s, sl.t, json_agg(json_build_array(a.attname::text, format_type(a.atttypid, a.atttypmod), a.attnotnull) ORDER BY a.attnum) AS cols
  FROM sel sl JOIN pg_namespace n ON n.nspname = sl.s JOIN pg_class c ON c.relnamespace = n.oid AND c.relname = sl.t
  JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped GROUP BY sl.s, sl.t),
fim AS (SELECT sl.s, sl.t,
    json_build_object('filtro', sl.filtro, 'n', json_array_length(sl.rj), 'n_total', sl.n_total, 'linhas_sha', sl.linhas_sha, 'cols', cl.cols) AS meta,
    sl.rj::text AS rt
  FROM sel sl JOIN cols cl ON cl.s = sl.s AND cl.t = sl.t),
partes AS (SELECT f.s, f.t, g.i AS parte, substr(f.rt, g.i*50000 + 1, 50000) AS pedaco
  FROM fim f CROSS JOIN LATERAL generate_series(0, greatest(ceil(length(f.rt) / 50000.0)::int, 1) - 1) AS g(i)),
pchk AS (SELECT s, t, parte, CASE WHEN octet_length(pedaco) <= 200000 THEN pedaco ELSE ('ERRO_PARTE_GRANDE:'||s||'.'||t)::int::text END AS pedaco FROM partes),
tmeta AS (SELECT f.s, f.t, (f.meta::jsonb || jsonb_build_object('r_partes', (SELECT count(*) FROM pchk p WHERE p.s=f.s AND p.t=f.t),
    'r_chars', length(f.rt), 'r_bytes', octet_length(f.rt), 'r_sha', encode(sha256(convert_to(f.rt,'UTF8')),'hex')))::text AS doc FROM fim f),
cab AS (SELECT json_build_object(
    'versao', 'S4-leitura-db2-v1',
    'server_version_num', current_setting('server_version_num')::int,
    'banco', current_database(),
    'pid', pg_backend_pid(),
    'snapshot', pg_current_snapshot()::text,
    'tx_inicio', now(),
    'coleta_fim', clock_timestamp(),
    'limites', (SELECT json_object_agg(name, setting ORDER BY name) FROM pg_settings WHERE name IN ('statement_timeout','lock_timeout','idle_in_transaction_session_timeout','work_mem')),
    'tx', json_build_object('read_only', current_setting('transaction_read_only'), 'isolamento', current_setting('transaction_isolation')),
    'n_tabelas', (SELECT count(*) FROM fim),
    'tabelas_sha', (SELECT encode(sha256(convert_to(coalesce(string_agg(s||'.'||t, chr(10) ORDER BY s||'.'||t COLLATE "C"),''),'UTF8')),'hex') FROM fim),
    'n_partes', (SELECT count(*) FROM pchk),
    'linhas_cursor', 1 + (SELECT count(*) FROM fim) + (SELECT count(*) FROM pchk),
    'parte_max_chars', 50000, 'parte_max_bytes', 200000, 'fetch', 10
  ) AS doc)
SELECT rec, nome, parte, doc FROM (
  SELECT 'H' AS rec, '' AS nome, 0 AS parte, doc::text AS doc FROM cab
  UNION ALL
  SELECT 'P', s||'.'||t, parte, pedaco FROM pchk
  UNION ALL
  SELECT 'T', s||'.'||t, 0, doc FROM tmeta) u
ORDER BY rec COLLATE "C", nome COLLATE "C", parte;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
FETCH FORWARD 10 FROM s4_partes;
CLOSE s4_partes;
COMMIT;
