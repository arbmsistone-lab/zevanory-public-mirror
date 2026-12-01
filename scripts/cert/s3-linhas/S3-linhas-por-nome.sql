-- S3-linhas-por-nome v2 (contra-auditoria NC-01..NC-06). SOMENTE LEITURA.
-- Modelo: antes de executar, os dois marcadores de chave (IPAD e OPAD, entre sublinhados duplos) são trocados (preparar.py ou o mesmo procedimento no navegador)
-- por (K ⊕ 0x36…) e (K ⊕ 0x5c…), K = chave HMAC aleatória de 256 bits, a mesma nas duas coletas e descartada ao fim.
-- Nada de chave primária nem conteúdo de linha sai do banco: só HMAC-SHA256 (64 hex), contagens, nomes de colunas
-- e os carimbos de tempo (timestamp/timestamptz) de cada linha, para a análise do ciclo de vida (NC-06).
SET statement_timeout = '120s';
SET lock_timeout = '2s';
SET idle_in_transaction_session_timeout = '60s';
SET work_mem = '16MB';
SET TimeZone = 'UTC'; SET DateStyle = 'ISO, YMD'; SET IntervalStyle = 'postgres'; SET extra_float_digits = 1; SET bytea_output = 'hex'; SET standard_conforming_strings = on;
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
-- Guarda (NC-05 e chave): falha ANTES da coleta se os limites não estiverem efetivos, se a transação não for
-- READ ONLY/REPEATABLE READ ou se a chave não tiver sido preparada; o erro aborta a transação (nada mais roda).
SELECT 'G' AS rec,
  CASE WHEN (SELECT count(*) FROM pg_settings WHERE (name, setting) IN (('statement_timeout','120000'),('lock_timeout','2000'),('idle_in_transaction_session_timeout','60000'),('work_mem','16384'))) = 4
       THEN 'LIMITES_OK' ELSE ('ERRO_LIMITES_NAO_EFETIVOS:' || clock_timestamp())::int::text END AS limites,
  CASE WHEN current_setting('transaction_read_only') = 'on' AND current_setting('transaction_isolation') = 'repeatable read'
       THEN 'TX_OK' ELSE ('ERRO_TRANSACAO:' || clock_timestamp())::int::text END AS tx,
  CASE WHEN length(ki) = 64 AND length(ko) = 64
        AND (('x' || encode(ki,'hex'))::bit(512) # ('x' || encode(ko,'hex'))::bit(512)) = ('x' || repeat('6a',64))::bit(512)
       THEN 'CHAVE_OK' ELSE ('ERRO_CHAVE:' || clock_timestamp())::int::text END AS chave
FROM (SELECT decode('__K_IPAD__','hex') AS ki, decode('__K_OPAD__','hex') AS ko) c;
WITH
chave AS (SELECT '__K_IPAD__'::text AS ki, '__K_OPAD__'::text AS ko),
alvo AS (SELECT c.oid, n.nspname s, c.relname t FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE c.relkind IN ('r','p') AND NOT c.relispartition AND n.nspname NOT IN ('information_schema','pg_catalog','pg_toast') AND n.nspname !~ '^pg_(temp|toast_temp)_'),
cols AS (SELECT a0.oid,
    coalesce(array_agg(a.attname::text ORDER BY a.attname::text COLLATE "C") FILTER (WHERE a.atttypid = 'tsvector'::regtype), '{}') AS excl,
    coalesce(array_agg(a.attname::text ORDER BY a.attname::text COLLATE "C") FILTER (WHERE a.atttypid <> 'tsvector'::regtype), '{}') AS comp,
    coalesce(array_agg(a.attname::text ORDER BY a.attname::text COLLATE "C") FILTER (WHERE a.atttypid IN ('timestamptz'::regtype,'timestamp'::regtype)), '{}') AS tsc
  FROM alvo a0 LEFT JOIN pg_attribute a ON a.attrelid=a0.oid AND a.attnum>0 AND NOT a.attisdropped GROUP BY a0.oid),
pk AS (SELECT a0.oid, array_agg(a.attname::text ORDER BY k.ord) AS nomes, string_agg(format('%I',a.attname), ', ' ORDER BY k.ord) AS lista
  FROM alvo a0 JOIN pg_index i ON i.indrelid=a0.oid AND i.indisprimary CROSS JOIN LATERAL unnest(i.indkey) WITH ORDINALITY AS k(attnum,ord)
  JOIN pg_attribute a ON a.attrelid=a0.oid AND a.attnum=k.attnum GROUP BY a0.oid),
q AS (SELECT a0.s, a0.t, pk.nomes AS pk_nomes, cl.comp, cl.excl, cl.tsc,
  format($q$SELECT count(*) AS c, count(DISTINCT k) AS ck,
      encode(sha256(convert_to(coalesce(string_agg(h,'' ORDER BY h COLLATE "C"),''),'UTF8')),'hex') AS sig,
      encode(convert_to(coalesce(json_agg(json_build_array(k,h,ts) ORDER BY k COLLATE "C", h COLLATE "C"),'[]'::json)::text,'UTF8'),'base64') AS r
    FROM (SELECT %s AS k,
      encode(sha256(decode(%L,'hex') || sha256(decode(%L,'hex') || convert_to('h:' || (to_jsonb(z) - %L::text[])::text,'UTF8'))),'hex') AS h,
      %s AS ts FROM %I.%I z) w$q$,
    CASE WHEN pk.lista IS NULL THEN 'NULL::text'
      ELSE format($k$encode(sha256(decode(%L,'hex') || sha256(decode(%L,'hex') || convert_to('k:' || jsonb_build_array(%s)::text,'UTF8'))),'hex')$k$, ch.ko, ch.ki, pk.lista) END,
    ch.ko, ch.ki, cl.excl,
    CASE WHEN cardinality(cl.tsc) = 0 THEN $j$'{}'::jsonb$j$
      ELSE 'jsonb_build_object(' || (SELECT string_agg(format('%L, z.%I', x, x), ', ' ORDER BY x COLLATE "C") FROM unnest(cl.tsc) x) || ')' END,
    a0.s, a0.t) AS sql
  FROM alvo a0 CROSS JOIN chave ch JOIN cols cl ON cl.oid=a0.oid LEFT JOIN pk ON pk.oid=a0.oid),
res AS (SELECT q.s, q.t, q.pk_nomes, q.comp, q.excl, q.tsc,
    (xpath('/row/c/text()',x))[1]::text n_txt, (xpath('/row/ck/text()',x))[1]::text ck_txt,
    (xpath('/row/sig/text()',x))[1]::text sig_txt, (xpath('/row/r/text()',x))[1]::text r_txt
  FROM q CROSS JOIN LATERAL query_to_xml(q.sql,false,true,'') AS x),
chk AS (SELECT s, t, pk_nomes, comp, excl, tsc,
    CASE WHEN n_txt ~ '^[0-9]+$' THEN n_txt::bigint ELSE ('ERRO_N:'||s||'.'||t)::bigint END AS n,
    CASE WHEN sig_txt ~ '^[0-9a-f]{64}$' THEN sig_txt ELSE ('ERRO_SIG:'||s||'.'||t)::int::text END AS sig,
    CASE WHEN pk_nomes IS NULL OR ck_txt = n_txt THEN true ELSE ('ERRO_CHAVE_DUPLICADA:'||s||'.'||t)::int::boolean END AS ok_pk,
    CASE WHEN r_txt ~ '^[A-Za-z0-9+/=\s]+$' THEN convert_from(decode(r_txt,'base64'),'UTF8')::json ELSE ('ERRO_R:'||s||'.'||t)::int::text::json END AS rj
  FROM res),
fim AS (SELECT s, t, json_build_object('pk', to_json(pk_nomes), 'cols', to_json(comp), 'excl', to_json(excl), 'ts', to_json(tsc), 'n', n, 'sig', sig,
    'r', CASE WHEN ok_pk AND json_array_length(rj) = n THEN rj ELSE ('ERRO_CONTAGEM:'||s||'.'||t)::int::text::json END) AS doc FROM chk),
cab AS (SELECT json_build_object(
    'versao', 'S3-linhas-v2',
    'server_version_num', current_setting('server_version_num')::int,
    'banco', current_database(),
    'pid', pg_backend_pid(),
    'snapshot', pg_current_snapshot()::text,
    'tx_inicio', now(),
    'coleta_fim', clock_timestamp(),
    'limites', (SELECT json_object_agg(name, setting ORDER BY name) FROM pg_settings WHERE name IN ('statement_timeout','lock_timeout','idle_in_transaction_session_timeout','work_mem')),
    'tx', json_build_object('read_only', current_setting('transaction_read_only'), 'isolamento', current_setting('transaction_isolation')),
    'chave_fp', (SELECT encode(sha256(decode(ko,'hex') || sha256(decode(ki,'hex') || convert_to('fp:zevanory-s3-linhas-v2','UTF8'))),'hex') FROM chave),
    'n_tabelas', (SELECT count(*) FROM fim),
    'tabelas_sha', (SELECT encode(sha256(convert_to(coalesce(string_agg(s||'.'||t, E'\n' ORDER BY s||'.'||t COLLATE "C"),''),'UTF8')),'hex') FROM fim)
  ) AS doc)
SELECT rec, nome, doc FROM (
  SELECT 'H' AS rec, '' AS nome, doc::text AS doc FROM cab
  UNION ALL
  SELECT 'T', s||'.'||t, doc::text FROM fim) u
ORDER BY rec, nome COLLATE "C";
COMMIT;
