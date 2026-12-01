-- S4 CI: prod-02 sintético = comum + evolução E4-B (action_session) + produção depois do corte. O contador do chat
-- continuou do backup, então seq 6 e 7 COLIDEM com as linhas da janela do db-2 (como no real).
SET TimeZone = 'UTC';
ALTER TABLE zevanory_owner_chat_messages ADD COLUMN action_session text;
SELECT setval('zevanory_owner_chat_messages_id_seq', 1000000);
INSERT INTO zevanory_owner_chat_messages (seq, created_at, sender, kind, body, dedupe_key, action_session) VALUES
 (6, '2026-11-25T22:35:00Z', 'sistema', 'texto', 'pós-corte 1', 'rel:2026-11-25', 'sess1'), (7, '2026-11-26T10:00:00Z', 'owner', 'texto', 'pós-corte 2', NULL, NULL);
UPDATE zevanory_owner_chat_messages SET action_state = 'expirada' WHERE id = 3;
UPDATE zevanory_owner_chat_seq SET n = 7;
UPDATE zevanory_vigia_state SET v = '{"em":"2026-12-01T22:00:00Z"}' WHERE k = 'ultimo';
INSERT INTO agent_runs (run_id, provider, model, mode, outcome, input_hash, created_at) VALUES
 ('cccccccc-0000-4000-8000-000000000001', 'local', 'det', 'deterministic', 'completed', 'p1', '2026-11-26T10:00:00Z');
INSERT INTO zevanory_funnel_daily VALUES ('2026-11-25', '/', 'views', 4), ('2026-11-25', '/', 'visitors', 2), ('2026-11-26', '/', 'views', 9), ('2026-11-26', '/', 'visitors', 1);
INSERT INTO zevanory_funnel_visitors VALUES ('2026-11-25', '/', 'v25a'), ('2026-11-25', '/', 'v25x'), ('2026-11-26', '/', 'v26a');
