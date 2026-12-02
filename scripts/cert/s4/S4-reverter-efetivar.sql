-- S4 v1.1 REVERTER no prod-02 (só com autorização específica): desfaz o ÚLTIMO lote aplicado e COMMIT.
SET statement_timeout = '60s'; SET lock_timeout = '2s'; SET idle_in_transaction_session_timeout = '60s';
SET TimeZone = 'UTC'; SET DateStyle = 'ISO, YMD'; SET extra_float_digits = 1; SET standard_conforming_strings = on;
BEGIN;
CREATE TABLE IF NOT EXISTS zevanory_restore_preservado.s4_lote (lote text PRIMARY KEY, estado text NOT NULL, aplicado_em timestamptz NOT NULL, revertido_em timestamptz, relatorio jsonb NOT NULL);
CREATE TABLE IF NOT EXISTS zevanory_restore_preservado.s4_razao (lote text NOT NULL, tabela text NOT NULL, chave text NOT NULL, acao text NOT NULL, antes jsonb, depois jsonb, delta bigint, PRIMARY KEY (lote, tabela, chave));
-- S4 v1: reversão do lote aplicado (pg_temp). Só roda com autorização própria. Usa a razão (s4_razao) gravada pela
-- aplicação e desfaz SOMENTE o que o lote fez nas tabelas vivas, conferindo que nada mudou depois:
--   agent_runs e funnel_visitors: apaga as linhas que o lote inseriu (cada uma precisa estar igual ao que foi inserido);
--   funnel_daily: subtrai o delta de cada chave (o valor atual precisa ser o 'depois' da razão); chave criada pelo lote
--   e que volta a zero é removida.
-- As cópias isoladas (zevanory_restore_preservado.zpc_records e owner_chat_messages_db2) e a própria razão NÃO são
-- apagadas (sem exclusão de registro preservado). O lote fica 'REVERTIDO' e não pode ser reaplicado.
CREATE FUNCTION pg_temp.s4_reverter(p_lote text) RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE v_r record; v_e jsonb; v_n bigint; v_ar int := 0; v_fv int := 0; v_fd int := 0; v_fd_rm int := 0;
BEGIN
  IF current_setting('TimeZone') <> 'UTC' THEN RAISE EXCEPTION 'ERRO_TIMEZONE'; END IF;
  IF (SELECT estado FROM zevanory_restore_preservado.s4_lote WHERE lote = p_lote FOR UPDATE) IS DISTINCT FROM 'APLICADO'
    THEN RAISE EXCEPTION 'ERRO_LOTE_NAO_APLICADO'; END IF;
  LOCK TABLE public.agent_runs, public.zevanory_funnel_daily, public.zevanory_funnel_visitors IN SHARE ROW EXCLUSIVE MODE;
  FOR v_r IN SELECT * FROM zevanory_restore_preservado.s4_razao WHERE lote = p_lote AND tabela = 'public.agent_runs' LOOP
    SELECT (SELECT jsonb_object_agg(k, v) FROM jsonb_each(to_jsonb(a)) e(k, v) WHERE v_r.depois ? k) INTO v_e
      FROM public.agent_runs a WHERE a.run_id = v_r.chave::uuid;
    IF v_e IS DISTINCT FROM v_r.depois THEN RAISE EXCEPTION 'ERRO_ALTERADA_DEPOIS:agent_runs:%', v_r.chave; END IF;
    DELETE FROM public.agent_runs WHERE run_id = v_r.chave::uuid; v_ar := v_ar + 1;
  END LOOP;
  FOR v_r IN SELECT * FROM zevanory_restore_preservado.s4_razao WHERE lote = p_lote AND tabela = 'public.zevanory_funnel_visitors' LOOP
    DELETE FROM public.zevanory_funnel_visitors WHERE day = split_part(v_r.chave, '|', 1)::date
      AND page = split_part(v_r.chave, '|', 2) AND vhash = split_part(v_r.chave, '|', 3);
    IF NOT FOUND THEN RAISE EXCEPTION 'ERRO_AUSENTE:funnel_visitors:%', v_r.chave; END IF;
    v_fv := v_fv + 1;
  END LOOP;
  FOR v_r IN SELECT * FROM zevanory_restore_preservado.s4_razao WHERE lote = p_lote AND tabela = 'public.zevanory_funnel_daily' LOOP
    SELECT n INTO v_n FROM public.zevanory_funnel_daily WHERE day = split_part(v_r.chave, '|', 1)::date
      AND page = split_part(v_r.chave, '|', 2) AND metric = split_part(v_r.chave, '|', 3) FOR UPDATE;
    IF v_n IS DISTINCT FROM (v_r.depois)::text::bigint THEN RAISE EXCEPTION 'ERRO_ALTERADA_DEPOIS:funnel_daily:%', v_r.chave; END IF;
    IF v_r.acao = 'CRIADO' THEN
      DELETE FROM public.zevanory_funnel_daily WHERE day = split_part(v_r.chave, '|', 1)::date
        AND page = split_part(v_r.chave, '|', 2) AND metric = split_part(v_r.chave, '|', 3); v_fd_rm := v_fd_rm + 1;
    ELSE
      UPDATE public.zevanory_funnel_daily SET n = n - v_r.delta WHERE day = split_part(v_r.chave, '|', 1)::date
        AND page = split_part(v_r.chave, '|', 2) AND metric = split_part(v_r.chave, '|', 3); v_fd := v_fd + 1;
    END IF;
  END LOOP;
  UPDATE zevanory_restore_preservado.s4_lote SET estado = 'REVERTIDO', revertido_em = clock_timestamp() WHERE lote = p_lote;
  RETURN jsonb_build_object('resultado', 'REVERTIDO', 'lote', p_lote, 'agent_runs_removidas', v_ar, 'funnel_visitors_removidos', v_fv,
    'funnel_daily_subtraidos', v_fd, 'funnel_daily_criados_removidos', v_fd_rm, 'preservados', 'mantidos');
END
$fn$;
SELECT 'R' AS rec, pg_temp.s4_reverter((SELECT lote FROM zevanory_restore_preservado.s4_lote WHERE estado = 'APLICADO' ORDER BY aplicado_em DESC LIMIT 1))::text AS relatorio;
COMMIT;
