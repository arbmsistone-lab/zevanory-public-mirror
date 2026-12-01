-- ZEVANORY S3 — assinatura determinística por tabela — v2 (25/11/2026)
-- SOMENTE LEITURA: só SET de sessão + transação READ ONLY + SELECT. Sem DDL, sem funções/views criadas, sem escrita.
-- Escopo: TODOS os schemas não-sistema (exclusões explícitas abaixo). Tabelas particionadas: assina-se a tabela-mãe
--   (relkind 'p', que lê todas as partições) e as partições (relispartition) NÃO são assinadas separadamente -> sem dupla contagem.
-- Falha fechada: se qualquer tabela ficar com rows/data_sig/schema_sig NULL ou inválido, a consulta ABORTA (erro), nunca devolve "ok".
-- XML: query_to_xml(sql, nulls=false, tableforest=TRUE, '') devolve um fragmento cuja raiz é <row> (sem <table>);
--   por isso os caminhos são '/row/c' e '/row/sig'. Com tableforest=false a raiz seria <table><row>.
SET TimeZone = 'UTC';
SET DateStyle = 'ISO, YMD';
SET IntervalStyle = 'postgres';
SET extra_float_digits = 1;
SET bytea_output = 'hex';
SET standard_conforming_strings = on;
SET default_transaction_read_only = on;
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
WITH excl_schema AS (            -- schemas fora do escopo (sistema/infra); listados no resultado
  SELECT unnest(ARRAY['information_schema','pg_catalog','pg_toast']) AS s
), alvo AS (
  SELECT c.oid, n.nspname s, c.relname t, c.relkind
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE c.relkind IN ('r','p') AND NOT c.relispartition
    AND n.nspname NOT IN (SELECT s FROM excl_schema) AND n.nspname !~ '^pg_(temp|toast_temp)_'
), cols AS (
  SELECT a0.oid, a.attnum,
         format($f$CASE WHEN %1$I IS NULL THEN 'N' ELSE 'V' || octet_length(%1$I::text) || ':' || %1$I::text END$f$, a.attname) enc,
         format('%I %s', a.attname, format_type(a.atttypid, a.atttypmod)) decl,
         format_type(a.atttypid, a.atttypmod) IN ('tsvector') AS excluida,
         a.attname
  FROM alvo a0 JOIN pg_attribute a ON a.attrelid = a0.oid AND a.attnum > 0 AND NOT a.attisdropped
), tbl AS (
  SELECT a0.oid, a0.s, a0.t, a0.relkind,
         count(c.*) FILTER (WHERE NOT c.excluida) AS ncol,
         string_agg(c.enc, ' || ' ORDER BY c.attnum) FILTER (WHERE NOT c.excluida) AS rowexpr,
         string_agg(c.decl, ', ' ORDER BY c.attnum) AS schema_decl,
         string_agg(quote_ident(c.attname), ',' ORDER BY c.attnum) FILTER (WHERE c.excluida) AS excluidas
  FROM alvo a0 LEFT JOIN cols c ON c.oid = a0.oid
  GROUP BY a0.oid, a0.s, a0.t, a0.relkind
), q AS (
  SELECT *, format($q$SELECT count(*) AS c,
                     encode(sha256(convert_to(coalesce(string_agg(h, '' ORDER BY h COLLATE "C"), ''), 'UTF8')), 'hex') AS sig
              FROM (SELECT encode(sha256(convert_to('C%s|' || %s, 'UTF8')), 'hex') AS h FROM %I.%I) z$q$,
              coalesce(ncol, 0), coalesce(rowexpr, quote_literal('')), s, t) AS sql
  FROM tbl
), res AS (
  SELECT q.s, q.t, q.relkind, coalesce(q.ncol, 0) AS ncol,
         encode(sha256(convert_to(coalesce(q.schema_decl, ''), 'UTF8')), 'hex') AS schema_sig,
         (xpath('/row/c/text()', x))[1]::text AS rows_txt,
         (xpath('/row/sig/text()', x))[1]::text AS sig_txt,
         q.excluidas
  FROM q CROSS JOIN LATERAL query_to_xml(q.sql, false, true, '') AS x
)
SELECT 'T' AS rec, s AS schema, t AS "table", relkind, ncol, schema_sig,
       -- FALHA FECHADA: extração ausente/inválida -> cast de texto não numérico para inteiro -> ERRO em tempo de execução (não é
       -- dobrado como constante pelo planejador, pois depende de s/t), abortando a consulta inteira.
       CASE WHEN rows_txt ~ '^[0-9]+$' THEN rows_txt::bigint ELSE ('ERRO_ASSINATURA_ROWS:' || s || '.' || t)::bigint END AS rows,
       CASE WHEN sig_txt ~ '^[0-9a-f]{64}$' THEN sig_txt ELSE ('ERRO_ASSINATURA_SIG:' || s || '.' || t)::int::text END AS data_sig,
       coalesce(excluidas, '') AS excluded_columns
FROM res
UNION ALL
SELECT 'X', s, '(schema excluído)', NULL, NULL, NULL, NULL, NULL, '' FROM (SELECT s FROM excl_schema) e
UNION ALL
SELECT 'P', n.nspname, c.relname, c.relkind, NULL, NULL, NULL, NULL, 'partição: assinada via ' || (SELECT pc.relname FROM pg_inherits i JOIN pg_class pc ON pc.oid = i.inhparent WHERE i.inhrelid = c.oid)
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relispartition AND c.relkind IN ('r','p')
UNION ALL
SELECT 'N', NULL, NULL, NULL, count(*)::int, NULL, sum(CASE WHEN rows_txt ~ '^[0-9]+$' THEN rows_txt::bigint END), NULL, 'tabelas assinadas / linhas totais'
FROM res
ORDER BY 1, 2, 3;
COMMIT;
