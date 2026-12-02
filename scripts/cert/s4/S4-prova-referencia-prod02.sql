-- S4 v1.1: prova, SOMENTE LEITURA no prod-02, dos valores de referência B do dia do backup (24/11) usados no delta do funil.
-- O prod-02 nasceu da restauração do backup de 24/11 05:53Z. Uma linha do dia 24 com o MESMO xmin (transação que a criou)
-- das linhas restauradas dos dias anteriores nunca foi alterada depois da restauração; então o valor dela é o do backup.
-- Saída: linhas 'B' (página, métrica, n = B, xmin_da_restauracao) e uma linha 'S' de resumo. Nenhuma escrita.
SET statement_timeout = '60s'; SET lock_timeout = '2s'; SET TimeZone = 'UTC';
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SELECT 'B' AS rec, d.page, d.metric, d.n AS b_backup,
       d.xmin::text IN (SELECT DISTINCT f.xmin::text FROM public.zevanory_funnel_daily f WHERE f.day < DATE '2026-11-24') AS xmin_da_restauracao
  FROM public.zevanory_funnel_daily d WHERE d.day = DATE '2026-11-24' ORDER BY d.page COLLATE "C", d.metric COLLATE "C";
SELECT 'S' AS rec,
  (SELECT count(DISTINCT f.xmin::text) FROM public.zevanory_funnel_daily f WHERE f.day < DATE '2026-11-24') AS xmins_restauracao,
  (SELECT count(*) FROM public.zevanory_funnel_daily d WHERE d.day = DATE '2026-11-24') AS chaves_dia_backup,
  (SELECT count(*) FROM public.zevanory_funnel_daily d WHERE d.day = DATE '2026-11-24'
     AND d.xmin::text NOT IN (SELECT DISTINCT f.xmin::text FROM public.zevanory_funnel_daily f WHERE f.day < DATE '2026-11-24')) AS alteradas_apos_restauracao,
  (SELECT count(*) FROM public.zevanory_funnel_visitors v WHERE v.day = DATE '2026-11-24') AS visitantes_dia_backup,
  (SELECT count(*) FROM public.zevanory_funnel_visitors v WHERE v.day = DATE '2026-11-24'
     AND v.xmin::text NOT IN (SELECT DISTINCT w.xmin::text FROM public.zevanory_funnel_visitors w WHERE w.day < DATE '2026-11-24')) AS visitantes_alterados_apos_restauracao,
  current_setting('transaction_read_only') AS read_only;
COMMIT;
