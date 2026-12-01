-- S4 CI: db-2 sintético = comum + escrita da janela (24/11 05:53Z até o corte, 25/11 22:22Z) + zpc_records.
SET TimeZone = 'UTC';
INSERT INTO agent_runs (run_id, job_id, provider, model, mode, outcome, input_hash, tool_calls, latency_ms, decision, created_at, estimated_cost_usd, input_tokens, output_tokens, span_id, trace_id) VALUES
 ('bbbbbbbb-0000-4000-8000-000000000001', '11111111-0000-4000-8000-000000000001', 'local', 'det', 'deterministic', 'completed', 'j1', 2, 40, '{"janela":1,"txt":"ação ✓"}', '2026-11-24T06:00:00Z', 0.5, 1, 2, 's9', 't9'),
 ('bbbbbbbb-0000-4000-8000-000000000002', NULL, 'ia', 'm', 'ai_assisted', 'failed', 'j2', 0, 50, '{"janela":2}', '2026-11-24T21:00:00Z', NULL, NULL, NULL, NULL, NULL);
INSERT INTO zevanory_owner_chat_messages (id, seq, created_at, sender, kind, body, action_type, action_expires_at, action_state, dedupe_key) VALUES
 (6, 6, '2026-11-24T07:36:00Z', 'sistema', 'relatorio', 'janela 1 🚀 emoji fora do BMP 𝄞', NULL, NULL, NULL, 'rel:2026-11-24'),
 (7, 7, '2026-11-24T20:35:00Z', 'owner', 'texto', 'janela 2', NULL, NULL, NULL, NULL);
UPDATE zevanory_owner_chat_seq SET n = 7;
UPDATE zevanory_vigia_state SET v = '{"em":"2026-11-24T21:00:00Z"}' WHERE k = 'ultimo';
UPDATE zevanory_funnel_daily SET n = 6 WHERE day = '2026-11-24' AND page = '/' AND metric IN ('views', 'src:direto');
UPDATE zevanory_funnel_daily SET n = 4 WHERE day = '2026-11-24' AND page = '/' AND metric = 'visitors';
INSERT INTO zevanory_funnel_daily VALUES ('2026-11-24', '/kit', 'views', 2), ('2026-11-24', '/kit', 'visitors', 1),
 ('2026-11-25', '/', 'views', 5), ('2026-11-25', '/', 'visitors', 3), ('2026-11-25', '/', 'cta', 1);
INSERT INTO zevanory_funnel_visitors VALUES ('2026-11-24', '/', 'v24c'), ('2026-11-24', '/', 'v24d'), ('2026-11-24', '/kit', 'k24a'),
 ('2026-11-25', '/', 'v25a'), ('2026-11-25', '/', 'v25b'), ('2026-11-25', '/', 'v25c');
CREATE SCHEMA zevanory_restore_preservado;
CREATE TABLE zevanory_restore_preservado.zpc_records (doc jsonb);
INSERT INTO zevanory_restore_preservado.zpc_records
  SELECT jsonb_build_object('id', g, 'texto', 'registro ' || g || ' çãé 🙂', 'grande', CASE WHEN g % 250 = 0 THEN repeat('x𝄞ç', 40000) ELSE '' END)
  FROM generate_series(1, 2517) g;
