-- S4 CI: estado comum (o backup de 24/11 05:53Z), igual nos dois bancos sintéticos. Dados fictícios.
SET TimeZone = 'UTC';
CREATE TABLE agent_jobs (job_id uuid PRIMARY KEY, kind text NOT NULL);
CREATE TABLE agent_runs (run_id uuid PRIMARY KEY, job_id uuid REFERENCES agent_jobs(job_id) ON DELETE SET NULL, provider text NOT NULL,
  model text NOT NULL, mode text NOT NULL, outcome text NOT NULL, input_hash text NOT NULL, tool_calls integer NOT NULL DEFAULT 0,
  latency_ms integer NOT NULL DEFAULT 0, decision jsonb NOT NULL DEFAULT '{}'::jsonb, created_at timestamptz NOT NULL DEFAULT now(),
  estimated_cost_usd numeric(12,6), input_tokens integer, output_tokens integer, span_id text, trace_id text);
CREATE TABLE zevanory_owner_chat_messages (id bigserial PRIMARY KEY, seq bigint NOT NULL UNIQUE, created_at timestamptz NOT NULL DEFAULT now(),
  sender text NOT NULL, kind text NOT NULL, body text NOT NULL, action_type text, action_expires_at timestamptz, action_state text, dedupe_key text UNIQUE);
CREATE TABLE zevanory_owner_chat_seq (k smallint PRIMARY KEY, n bigint NOT NULL);
CREATE TABLE zevanory_vigia_state (k text PRIMARY KEY, v jsonb NOT NULL);
CREATE TABLE zevanory_funnel_daily (day date NOT NULL, page text NOT NULL, metric text NOT NULL, n integer NOT NULL DEFAULT 0, PRIMARY KEY (day, page, metric));
CREATE TABLE zevanory_funnel_visitors (day date NOT NULL, page text NOT NULL, vhash text NOT NULL, PRIMARY KEY (day, page, vhash));
INSERT INTO agent_jobs VALUES ('11111111-0000-4000-8000-000000000001', 'relatorio');
INSERT INTO agent_runs (run_id, job_id, provider, model, mode, outcome, input_hash, tool_calls, latency_ms, decision, created_at, estimated_cost_usd, input_tokens, output_tokens, span_id, trace_id) VALUES
 ('aaaaaaaa-0000-4000-8000-000000000001', NULL, 'local', 'det', 'deterministic', 'completed', 'h1', 0, 10, '{"ok":true}', '2026-11-22T10:00:00Z', 0, 0, 0, 's1', 't1'),
 ('aaaaaaaa-0000-4000-8000-000000000002', '11111111-0000-4000-8000-000000000001', 'local', 'det', 'deterministic', 'blocked', 'h2', 1, 20, '{"motivo":"ação"}', '2026-11-23T10:00:00Z', 0.000123, 5, 7, 's2', 't2'),
 ('aaaaaaaa-0000-4000-8000-000000000003', NULL, 'local', 'det', 'deterministic', 'completed', 'h3', 0, 30, '{}', '2026-11-24T03:00:00Z', NULL, NULL, NULL, NULL, NULL);
INSERT INTO zevanory_owner_chat_messages (id, seq, created_at, sender, kind, body, action_type, action_expires_at, action_state, dedupe_key) VALUES
 (1, 1, '2026-11-20T10:00:00Z', 'owner', 'texto', 'olá', NULL, NULL, NULL, NULL),
 (2, 2, '2026-11-20T10:00:05Z', 'sistema', 'texto', 'resposta com acentuação: ação, coração', NULL, NULL, NULL, NULL),
 (3, 3, '2026-11-21T10:00:00Z', 'sistema', 'acao', 'proposta X', 'pausar', '2026-11-21T10:15:00Z', 'proposta', 'acao:3'),
 (4, 4, '2026-11-23T22:00:00Z', 'sistema', 'relatorio', 'relatório diário 23/11 📊', NULL, NULL, NULL, 'rel:2026-11-23'),
 (5, 5, '2026-11-24T04:00:00Z', 'owner', 'texto', 'linha com	tab e "aspas" e \barra', NULL, NULL, NULL, NULL);
SELECT setval('zevanory_owner_chat_messages_id_seq', 5);
INSERT INTO zevanory_owner_chat_seq VALUES (1, 5);
INSERT INTO zevanory_vigia_state VALUES ('ultimo', '{"em":"2026-11-24T05:00:00Z"}'), ('falhas', '{"n":0}');
INSERT INTO zevanory_funnel_daily VALUES ('2026-11-23', '/', 'views', 10), ('2026-11-23', '/', 'visitors', 2),
 ('2026-11-24', '/', 'views', 3), ('2026-11-24', '/', 'visitors', 2), ('2026-11-24', '/', 'src:direto', 3);
INSERT INTO zevanory_funnel_visitors VALUES ('2026-11-23', '/', 'v23a'), ('2026-11-23', '/', 'v23b'), ('2026-11-24', '/', 'v24a'), ('2026-11-24', '/', 'v24b');
