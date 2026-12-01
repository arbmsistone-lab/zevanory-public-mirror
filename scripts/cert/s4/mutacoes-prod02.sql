-- S4 CI: cada bloco é aplicado num prod-02 sintético NOVO (já com o estágio), e a aplicação precisa falhar com o código indicado,
-- sem deixar nada gravado. Formato: "-- @CODIGO" seguido das instruções até o próximo "-- @".
-- @ERRO_COLISAO_AGENT_RUNS
INSERT INTO agent_runs (run_id, provider, model, mode, outcome, input_hash, created_at) VALUES ('bbbbbbbb-0000-4000-8000-000000000001', 'x', 'x', 'deterministic', 'completed', 'outro', '2026-11-24T06:00:00Z');
-- @ERRO_REFERENCIA_AGENT_JOBS
UPDATE agent_runs SET job_id = NULL WHERE job_id = '11111111-0000-4000-8000-000000000001'; DELETE FROM agent_jobs;
-- @ERRO_LINHA_ANTERIOR_AO_BACKUP_AUSENTE:agent_runs
DELETE FROM agent_runs WHERE run_id = 'aaaaaaaa-0000-4000-8000-000000000003';
-- @ERRO_CAMPOS_COMUNS_DIVERGENTES:owner_chat_messages
UPDATE zevanory_owner_chat_messages SET body = 'adulterado' WHERE id = 2;
-- @ERRO_DELTA_NEGATIVO
UPDATE zevanory_funnel_daily SET n = 99 WHERE day = '2026-11-24' AND page = '/' AND metric = 'views';
-- @ERRO_VISITANTES_INCONSISTENTES
UPDATE zevanory_funnel_daily SET n = 3 WHERE day = '2026-11-24' AND page = '/' AND metric = 'visitors';
-- @ERRO_ESTAGIO_SHA
UPDATE zevanory_restore_preservado.s4_estagio SET linha = linha || ' ' WHERE ordem = 3;
-- @ERRO_ZPC_CONFERENCIA
CREATE TABLE zevanory_restore_preservado.zpc_records (doc jsonb); INSERT INTO zevanory_restore_preservado.zpc_records VALUES ('{"outro":1}');
