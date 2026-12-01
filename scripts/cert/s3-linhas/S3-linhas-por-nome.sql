-- ZEVANORY S3 — comparação de LINHAS por NOME de coluna (independe da ordem física e da versão maior) — v1 (01/12/2026)
-- SOMENTE LEITURA: só SET de sessão + transação READ ONLY + SELECT. Sem DDL, sem funções/views criadas, sem escrita.
-- Por tabela (todos os schemas não-sistema; tabela-mãe de partição uma vez): n linhas, assinatura do conjunto e a lista
-- [chave, h12] de cada linha. A linha é serializada por to_jsonb(linha) (chaves ordenadas pelo próprio jsonb, logo a ordem
-- física das colunas não importa), sem colunas tsvector (derivadas, como na assinatura homologada).
-- Chave = valores da PRIMARY KEY em ordem da constraint (jsonb array); sem PK, a chave é NULL e compara-se o multiconjunto.
-- Saída: UMA linha 'L' com um JSON {schema.tabela: {"pk": bool, "n": int, "sig": hex64, "r": [[chave|null, h12], ...]}}.
-- Falha fechada: cada tabela precisa devolver n numérico, sig de 64 hex e a lista em base64 válida, senão a consulta ABORTA.
-- A lista sai do query_to_xml em base64 (só A-Z a-z 0-9 + / =), para não depender do escape de XML.
SET TimeZone = 'UTC';
SET DateStyle = 'ISO, YMD';
SET IntervalStyle = 'postgres';
SET extra_float_digits = 1;
SET bytea_output = 'hex';
SET standard_conforming_strings = on;
SET default_transaction_read_only = on;
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
WITH alvo AS (
  SELECT c.oid, n.nspname s, c.relname t
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE c.relkind IN ('r','p') AND NOT c.relispartition
    AND n.nspname NOT IN ('information_schema','pg_catalog','pg_toast') AND n.nspname !~ '^pg_(temp|toast_temp)_'
), excl AS (
  SELECT a0.oid, coalesce(array_agg(a.attname::text ORDER BY a.attname) FILTER (WHERE format_type(a.atttypid, a.atttypmod) = 'tsvector'), '{}') AS cols
  FROM alvo a0 LEFT JOIN pg_attribute a ON a.attrelid = a0.oid AND a.attnum > 0 AND NOT a.attisdropped
  GROUP BY a0.oid
), pk AS (
  SELECT a0.oid,
         string_agg(format('%I', a.attname), ', ' ORDER BY k.ord) AS cols
  FROM alvo a0
  JOIN pg_index i ON i.indrelid = a0.oid AND i.indisprimary
  CROSS JOIN LATERAL unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord)
  JOIN pg_attribute a ON a.attrelid = a0.oid AND a.attnum = k.attnum
  GROUP BY a0.oid
), q AS (
  SELECT a0.s, a0.t, (pk.cols IS NOT NULL) AS has_pk,
         format($q$SELECT count(*) AS c,
                    encode(sha256(convert_to(coalesce(string_agg(h, '' ORDER BY h COLLATE "C"), ''), 'UTF8')), 'hex') AS sig,
                    encode(convert_to(coalesce(json_agg(json_build_array(k, left(h, 12)) ORDER BY k COLLATE "C", h COLLATE "C"), '[]'::json)::text, 'UTF8'), 'base64') AS r
             FROM (SELECT %s AS k,
                          encode(sha256(convert_to((to_jsonb(z) - %L::text[])::text, 'UTF8')), 'hex') AS h
                   FROM %I.%I z) w$q$,
                CASE WHEN pk.cols IS NULL THEN 'NULL::text' ELSE format('jsonb_build_array(%s)::text', pk.cols) END,
                e.cols, a0.s, a0.t) AS sql
  FROM alvo a0 JOIN excl e ON e.oid = a0.oid LEFT JOIN pk ON pk.oid = a0.oid
), res AS (
  SELECT q.s, q.t, q.has_pk,
         (xpath('/row/c/text()', x))[1]::text AS n_txt,
         (xpath('/row/sig/text()', x))[1]::text AS sig_txt,
         (xpath('/row/r/text()', x))[1]::text AS r_txt
  FROM q CROSS JOIN LATERAL query_to_xml(q.sql, false, true, '') AS x
)
SELECT 'L' AS rec,
       json_object_agg(s || '.' || t, json_build_object(
         'pk', has_pk,
         'n', CASE WHEN n_txt ~ '^[0-9]+$' THEN n_txt::bigint ELSE ('ERRO_LINHAS_N:' || s || '.' || t)::bigint END,
         'sig', CASE WHEN sig_txt ~ '^[0-9a-f]{64}$' THEN sig_txt ELSE ('ERRO_LINHAS_SIG:' || s || '.' || t)::int::text END,
         'r', CASE WHEN r_txt ~ '^[A-Za-z0-9+/=\s]+$' THEN convert_from(decode(r_txt, 'base64'), 'UTF8')::json ELSE ('ERRO_LINHAS_R:' || s || '.' || t)::int::text::json END) ORDER BY s, t)::text AS linhas
FROM res;
COMMIT;
