-- S4 v1.1 ENSAIO no prod-02: executa a aplicação inteira e DESFAZ (ROLLBACK). Nada fica gravado.
SET statement_timeout = '60s'; SET lock_timeout = '2s'; SET idle_in_transaction_session_timeout = '60s';
SET TimeZone = 'UTC'; SET DateStyle = 'ISO, YMD'; SET extra_float_digits = 1; SET standard_conforming_strings = on;
BEGIN;
CREATE TABLE IF NOT EXISTS zevanory_restore_preservado.s4_lote (lote text PRIMARY KEY, estado text NOT NULL, aplicado_em timestamptz NOT NULL, revertido_em timestamptz, relatorio jsonb NOT NULL);
CREATE TABLE IF NOT EXISTS zevanory_restore_preservado.s4_razao (lote text NOT NULL, tabela text NOT NULL, chave text NOT NULL, acao text NOT NULL, antes jsonb, depois jsonb, delta bigint, PRIMARY KEY (lote, tabela, chave));
-- S4 v1.1: função de aplicação no prod-02 (pg_temp: existe só nesta sessão e some no fim da transação de quem a cria).
-- Entrada: o lote do estágio zevanory_restore_preservado.s4_estagio (as linhas H/T/P recebidas do db-2, sem mudança).
-- Faz, numa única transação e com falha fechada (qualquer ERRO_ aborta TUDO, nada fica gravado):
--   1) refaz no banco a recomposição e confere SHA-256 do lote, de cada tabela (r_sha, r_chars, r_bytes) e contagens;
--   2) agent_runs: insere as linhas ausentes; linha já existente precisa ser idêntica (colisão = erro); job_id precisa
--      existir (integridade referencial); linha anterior ao backup ausente no prod-02 = erro (contradiz o S3);
--   3) owner_chat_messages: demonstra a equivalência dos campos comuns de TODAS as linhas presentes nos dois bancos
--      (só action_state pode diferir: estado corrente, o prod-02 prevalece); as linhas que só existem no db-2 vão para
--      zevanory_restore_preservado.owner_chat_messages_db2 (sem tocar seq, dedupe_key nem o contador do chat vivo);
--   4) zpc_records: cópia integral para zevanory_restore_preservado.zpc_records, conferida por contagem e linhas_sha;
--   5) funil: visitantes = inserção das chaves ausentes; contadores diários = soma de delta por chave, onde
--      delta = n(db-2) − B, B = valor do backup (dia do backup: B = n atual do prod-02, que não recebe mais escrita
--      nesse dia; dias seguintes até o corte: B = 0). A métrica 'visitors' soma só os visitantes de fato inseridos
--      (o mesmo visitante nos dois bancos conta uma vez). Prova pós-aplicação: dia do backup termina igual ao db-2;
--      a diferença 'visitors' − nº de visitantes por (dia, página) é a mesma antes e depois (nenhum indicador dobrado);
--   6) razão (s4_razao) com antes/depois/delta por chave e lote (s4_lote): reexecução do mesmo lote = no-op provado;
--      lote DIFERENTE (nova leitura) com registros já reconciliados: só entra o que ainda falta (v1.1, provado no CI);
--   7) estados e contadores do prod-02 (owner_chat_seq, vigia_state) conferidos intactos por SHA-256 antes e depois.
CREATE FUNCTION pg_temp.s4_aplicar(p_lote text) RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  c_dia_backup  constant date := DATE '2026-11-24';
  c_backup_ts   constant timestamptz := '2026-11-24T05:53:00Z';
  c_dia_corte   constant date := DATE '2026-11-25';
  c_versao      constant text := 'S4-leitura-db2-v1';
  c_tabelas     constant text[] := ARRAY['public.agent_runs','public.zevanory_funnel_daily','public.zevanory_funnel_visitors',
                                         'public.zevanory_owner_chat_messages','zevanory_restore_preservado.zpc_records'];
  v_n int; v_sha text; v_cab jsonb; v_t record; v_rt text; v_m jsonb; v_r jsonb; v_e jsonb; v_x jsonb;
  v_rel jsonb := '{}'::jsonb; v_cols text[]; v_keys text[]; v_ddl text; v_cnt bigint; v_cnt2 bigint;
  v_estado_antes text; v_estado_depois text; v_k text; v_p bigint; v_delta bigint; v_ins bigint;
  v_ar_ins int := 0; v_ar_ident int := 0; v_oc_eq int := 0; v_oc_estado int := 0; v_oc_pres int := 0; v_oc_pres_ja int := 0;
  v_oc_seq_col int := 0; v_oc_dk_col int := 0; v_fv_ins int := 0; v_fv_ja int := 0; v_fd_som int := 0; v_fd_cri int := 0; v_fd_zero int := 0;
  v_fd_soma bigint := 0; v_vis_dedup bigint := 0; v_zpc text; v_seq_ok boolean; v_prev bigint; v_ref jsonb := '[]'::jsonb; v_lotes_ant int;
BEGIN
  IF current_setting('TimeZone') <> 'UTC' THEN RAISE EXCEPTION 'ERRO_TIMEZONE'; END IF;
  -- 0) idempotência: lote já aplicado = no-op provado (nenhuma escrita); revertido = recusa.
  CREATE TABLE IF NOT EXISTS zevanory_restore_preservado.s4_lote (lote text PRIMARY KEY, estado text NOT NULL,
    aplicado_em timestamptz NOT NULL, revertido_em timestamptz, relatorio jsonb NOT NULL);
  CREATE TABLE IF NOT EXISTS zevanory_restore_preservado.s4_razao (lote text NOT NULL, tabela text NOT NULL, chave text NOT NULL,
    acao text NOT NULL, antes jsonb, depois jsonb, delta bigint, PRIMARY KEY (lote, tabela, chave));
  SELECT estado INTO v_k FROM zevanory_restore_preservado.s4_lote WHERE lote = p_lote;
  IF v_k = 'APLICADO' THEN
    RETURN jsonb_build_object('resultado', 'JA_APLICADO_NOOP', 'lote', p_lote,
      'razao_linhas', (SELECT count(*) FROM zevanory_restore_preservado.s4_razao WHERE lote = p_lote));
  ELSIF v_k IS NOT NULL THEN RAISE EXCEPTION 'ERRO_LOTE_%', v_k; END IF;

  -- 1) estágio: lote completo e íntegro.
  SELECT count(*), encode(sha256(convert_to(string_agg(linha, chr(10) ORDER BY ordem), 'UTF8')), 'hex')
    INTO v_n, v_sha FROM zevanory_restore_preservado.s4_estagio WHERE lote = p_lote;
  IF v_n = 0 OR v_sha IS DISTINCT FROM p_lote THEN RAISE EXCEPTION 'ERRO_ESTAGIO_SHA'; END IF;
  CREATE TEMP TABLE s4_l ON COMMIT DROP AS
    SELECT ordem, split_part(linha, chr(9), 1) AS rec, split_part(linha, chr(9), 2) AS nome,
           split_part(linha, chr(9), 3)::int AS parte, regexp_replace(linha, '^[^\t]*\t[^\t]*\t[^\t]*\t', '') AS doc
      FROM zevanory_restore_preservado.s4_estagio WHERE lote = p_lote;
  IF (SELECT count(*) FROM s4_l WHERE rec = 'H') <> 1 THEN RAISE EXCEPTION 'ERRO_CABECALHO'; END IF;
  SELECT doc::jsonb INTO v_cab FROM s4_l WHERE rec = 'H';
  IF v_cab->>'versao' <> c_versao OR (v_cab->>'linhas_cursor')::int <> v_n
     OR v_cab->'tx'->>'read_only' <> 'on' OR v_cab->'tx'->>'isolamento' <> 'repeatable read' THEN RAISE EXCEPTION 'ERRO_CABECALHO_CONTEUDO'; END IF;
  IF (SELECT array_agg(nome ORDER BY nome COLLATE "C") FROM s4_l WHERE rec = 'T') <> (SELECT array_agg(x ORDER BY x COLLATE "C") FROM unnest(c_tabelas) x)
    THEN RAISE EXCEPTION 'ERRO_INVENTARIO'; END IF;
  CREATE TEMP TABLE s4_dados (nome text PRIMARY KEY, meta jsonb, linhas jsonb) ON COMMIT DROP;
  FOR v_t IN SELECT nome, doc::jsonb AS m FROM s4_l WHERE rec = 'T' LOOP
    SELECT string_agg(doc, '' ORDER BY parte), count(*), bool_and(parte = rn - 1) INTO v_rt, v_cnt, v_seq_ok
      FROM (SELECT doc, parte, row_number() OVER (ORDER BY parte) rn FROM s4_l WHERE rec = 'P' AND nome = v_t.nome) p;
    IF v_cnt <> (v_t.m->>'r_partes')::int OR NOT v_seq_ok OR length(v_rt) <> (v_t.m->>'r_chars')::int
       OR octet_length(v_rt) <> (v_t.m->>'r_bytes')::int OR encode(sha256(convert_to(v_rt, 'UTF8')), 'hex') <> v_t.m->>'r_sha'
      THEN RAISE EXCEPTION 'ERRO_TABELA_ADULTERADA:%', v_t.nome; END IF;
    IF jsonb_array_length(v_rt::jsonb) <> (v_t.m->>'n')::int THEN RAISE EXCEPTION 'ERRO_CONTAGEM:%', v_t.nome; END IF;
    INSERT INTO s4_dados VALUES (v_t.nome, v_t.m, v_rt::jsonb);
  END LOOP;
  IF (SELECT count(*) FROM s4_l WHERE rec = 'P') <> (v_cab->>'n_partes')::int THEN RAISE EXCEPTION 'ERRO_PARTES_SOBRANDO'; END IF;

  -- Trava as tabelas vivas tocadas (escritas concorrentes do Worker esperam o fim; lock_timeout curto = NO-GO).
  LOCK TABLE public.agent_runs, public.zevanory_owner_chat_messages, public.zevanory_funnel_daily, public.zevanory_funnel_visitors
    IN SHARE ROW EXCLUSIVE MODE;
  SELECT encode(sha256(convert_to(coalesce((SELECT jsonb_agg(to_jsonb(s) ORDER BY s.k)::text FROM public.zevanory_owner_chat_seq s), '') || '|' ||
         coalesce((SELECT jsonb_agg(to_jsonb(v) ORDER BY to_jsonb(v)::text COLLATE "C")::text FROM public.zevanory_vigia_state v), ''), 'UTF8')), 'hex')
    INTO v_estado_antes;

  -- 2) agent_runs
  SELECT array_agg(column_name::text) INTO v_cols FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'agent_runs';
  FOR v_r IN SELECT jsonb_array_elements(linhas) FROM s4_dados WHERE nome = 'public.agent_runs' LOOP
    SELECT array_agg(k) INTO v_keys FROM jsonb_object_keys(v_r) k;
    IF NOT v_keys <@ v_cols THEN RAISE EXCEPTION 'ERRO_COLUNA_AUSENTE_NO_PROD02:agent_runs'; END IF;
    SELECT (SELECT jsonb_object_agg(k, v) FROM jsonb_each(to_jsonb(a)) e(k, v) WHERE v_r ? k) INTO v_e
      FROM public.agent_runs a WHERE a.run_id = (v_r->>'run_id')::uuid;
    IF v_e IS NOT NULL THEN
      IF v_e <> v_r THEN RAISE EXCEPTION 'ERRO_COLISAO_AGENT_RUNS:%', v_r->>'run_id'; END IF;
      v_ar_ident := v_ar_ident + 1;
    ELSE
      IF (v_r->>'created_at')::timestamptz < c_backup_ts THEN RAISE EXCEPTION 'ERRO_LINHA_ANTERIOR_AO_BACKUP_AUSENTE:agent_runs'; END IF;
      IF v_r->>'job_id' IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.agent_jobs j WHERE j.job_id = (v_r->>'job_id')::uuid)
        THEN RAISE EXCEPTION 'ERRO_REFERENCIA_AGENT_JOBS:%', v_r->>'run_id'; END IF;
      INSERT INTO public.agent_runs SELECT * FROM jsonb_populate_record(NULL::public.agent_runs, v_r);
      INSERT INTO zevanory_restore_preservado.s4_razao VALUES (p_lote, 'public.agent_runs', v_r->>'run_id', 'INSERIDO', NULL, v_r, NULL);
      v_ar_ins := v_ar_ins + 1;
    END IF;
  END LOOP;

  -- 3) owner_chat_messages: equivalência dos campos comuns + preservação isolada das linhas só do db-2.
  SELECT meta INTO v_m FROM s4_dados WHERE nome = 'public.zevanory_owner_chat_messages';
  SELECT 'CREATE TABLE IF NOT EXISTS zevanory_restore_preservado.owner_chat_messages_db2 (' ||
         string_agg(format('%I %s', c->>0, c->>1), ', ' ORDER BY o) || ', PRIMARY KEY (id))'
    INTO v_ddl FROM jsonb_array_elements(v_m->'cols') WITH ORDINALITY AS x(c, o);
  EXECUTE v_ddl;
  SELECT array_agg(column_name::text) INTO v_cols FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'zevanory_owner_chat_messages';
  FOR v_r IN SELECT jsonb_array_elements(linhas) FROM s4_dados WHERE nome = 'public.zevanory_owner_chat_messages' LOOP
    SELECT (SELECT jsonb_object_agg(k, v) FROM jsonb_each(to_jsonb(m)) e(k, v) WHERE v_r ? k) INTO v_e
      FROM public.zevanory_owner_chat_messages m WHERE m.id = (v_r->>'id')::bigint;
    IF v_e IS NOT NULL THEN
      v_x := (SELECT jsonb_object_agg(k, v) FROM jsonb_each(v_r) e(k, v) WHERE k = ANY (v_cols));
      IF v_e = v_x THEN v_oc_eq := v_oc_eq + 1;
      ELSIF (v_e - 'action_state') = (v_x - 'action_state') THEN v_oc_estado := v_oc_estado + 1;
      ELSE RAISE EXCEPTION 'ERRO_CAMPOS_COMUNS_DIVERGENTES:owner_chat_messages:%', v_r->>'id'; END IF;
    ELSE
      IF (v_r->>'created_at')::timestamptz < c_backup_ts THEN RAISE EXCEPTION 'ERRO_LINHA_ANTERIOR_AO_BACKUP_AUSENTE:owner_chat_messages'; END IF;
      IF EXISTS (SELECT 1 FROM public.zevanory_owner_chat_messages m WHERE m.seq = (v_r->>'seq')::bigint) THEN v_oc_seq_col := v_oc_seq_col + 1; END IF;
      IF v_r->>'dedupe_key' IS NOT NULL AND EXISTS (SELECT 1 FROM public.zevanory_owner_chat_messages m WHERE m.dedupe_key = v_r->>'dedupe_key')
        THEN v_oc_dk_col := v_oc_dk_col + 1; END IF;
      SELECT to_jsonb(p) INTO v_e FROM zevanory_restore_preservado.owner_chat_messages_db2 p WHERE p.id = (v_r->>'id')::bigint;
      IF v_e IS NOT NULL THEN
        IF v_e <> v_r THEN RAISE EXCEPTION 'ERRO_PRESERVADO_DIVERGENTE:owner_chat_messages_db2:%', v_r->>'id'; END IF;
        v_oc_pres_ja := v_oc_pres_ja + 1;
      ELSE
        INSERT INTO zevanory_restore_preservado.owner_chat_messages_db2 SELECT * FROM jsonb_populate_record(NULL::zevanory_restore_preservado.owner_chat_messages_db2, v_r);
        INSERT INTO zevanory_restore_preservado.s4_razao VALUES (p_lote, 'zevanory_restore_preservado.owner_chat_messages_db2', v_r->>'id', 'PRESERVADO', NULL, v_r, NULL);
        v_oc_pres := v_oc_pres + 1;
      END IF;
    END IF;
  END LOOP;

  -- 4) zpc_records: cópia integral, conferida.
  SELECT meta INTO v_m FROM s4_dados WHERE nome = 'zevanory_restore_preservado.zpc_records';
  SELECT 'CREATE TABLE IF NOT EXISTS zevanory_restore_preservado.zpc_records (' ||
         string_agg(format('%I %s', c->>0, c->>1), ', ' ORDER BY o) || ')'
    INTO v_ddl FROM jsonb_array_elements(v_m->'cols') WITH ORDINALITY AS x(c, o);
  EXECUTE v_ddl;
  SELECT count(*) INTO v_cnt FROM zevanory_restore_preservado.zpc_records;
  IF v_cnt = 0 THEN
    INSERT INTO zevanory_restore_preservado.zpc_records
      SELECT (jsonb_populate_record(NULL::zevanory_restore_preservado.zpc_records, e)).* FROM s4_dados d, jsonb_array_elements(d.linhas) e
       WHERE d.nome = 'zevanory_restore_preservado.zpc_records';
    INSERT INTO zevanory_restore_preservado.s4_razao VALUES (p_lote, 'zevanory_restore_preservado.zpc_records', '*', 'COPIADO', NULL,
      jsonb_build_object('n', v_m->'n', 'linhas_sha', v_m->'linhas_sha'), (v_m->>'n')::bigint);
    v_zpc := 'COPIADO';
  ELSE v_zpc := 'JA_PRESENTE_CONFERIDO'; END IF;
  SELECT count(*), encode(sha256(convert_to(coalesce(string_agg(to_jsonb(z)::text, chr(10) ORDER BY to_jsonb(z)::text COLLATE "C"), ''), 'UTF8')), 'hex')
    INTO v_cnt, v_sha FROM zevanory_restore_preservado.zpc_records z;
  IF v_cnt <> (v_m->>'n')::bigint OR v_sha <> v_m->>'linhas_sha' THEN RAISE EXCEPTION 'ERRO_ZPC_CONFERENCIA'; END IF;

  -- 5) funil. Pré-estado das chaves (dia, página) tocadas: diferença 'visitors' − nº de visitantes.
  CREATE TEMP TABLE s4_fv ON COMMIT DROP AS SELECT (e->>'day')::date AS day, e->>'page' AS page, e->>'vhash' AS vhash
    FROM s4_dados d, jsonb_array_elements(d.linhas) e WHERE d.nome = 'public.zevanory_funnel_visitors';
  CREATE TEMP TABLE s4_fd ON COMMIT DROP AS SELECT (e->>'day')::date AS day, e->>'page' AS page, e->>'metric' AS metric, (e->>'n')::bigint AS n
    FROM s4_dados d, jsonb_array_elements(d.linhas) e WHERE d.nome = 'public.zevanory_funnel_daily';
  IF EXISTS (SELECT 1 FROM s4_fv WHERE day < c_dia_backup OR day > c_dia_corte) OR EXISTS (SELECT 1 FROM s4_fd WHERE day < c_dia_backup OR day > c_dia_corte)
    THEN RAISE EXCEPTION 'ERRO_DIA_FORA_DA_JANELA'; END IF;
  IF EXISTS (SELECT 1 FROM s4_fd WHERE n < 0) THEN RAISE EXCEPTION 'ERRO_CONTADOR_NEGATIVO'; END IF;
  CREATE TEMP TABLE s4_pre ON COMMIT DROP AS
    SELECT k.day, k.page,
      coalesce((SELECT f.n FROM public.zevanory_funnel_daily f WHERE f.day = k.day AND f.page = k.page AND f.metric = 'visitors'), 0)
        - (SELECT count(*) FROM public.zevanory_funnel_visitors v WHERE v.day = k.day AND v.page = k.page) AS dif
    FROM (SELECT day, page FROM s4_fd UNION SELECT day, page FROM s4_fv) k;
  -- 5a) visitantes: inserção das chaves ausentes.
  CREATE TEMP TABLE s4_ins (day date, page text, vhash text) ON COMMIT DROP;
  WITH i AS (INSERT INTO public.zevanory_funnel_visitors (day, page, vhash) SELECT day, page, vhash FROM s4_fv
             ON CONFLICT DO NOTHING RETURNING day, page, vhash)
  INSERT INTO s4_ins SELECT * FROM i;
  GET DIAGNOSTICS v_fv_ins = ROW_COUNT;
  v_fv_ja := (SELECT count(*) FROM s4_fv) - v_fv_ins;
  INSERT INTO zevanory_restore_preservado.s4_razao SELECT p_lote, 'public.zevanory_funnel_visitors', day || '|' || page || '|' || vhash, 'INSERIDO', NULL, NULL, 1 FROM s4_ins;
  IF EXISTS (SELECT 1 FROM (SELECT day, page FROM s4_ins GROUP BY 1, 2) i WHERE NOT EXISTS
      (SELECT 1 FROM s4_fd f WHERE f.day = i.day AND f.page = i.page AND f.metric = 'visitors')) THEN RAISE EXCEPTION 'ERRO_VISITANTE_SEM_METRICA'; END IF;
  -- 5b) contadores diários: soma de delta por chave, uma única vez (razão).
  FOR v_t IN SELECT * FROM s4_fd ORDER BY day, page COLLATE "C", metric COLLATE "C" LOOP
    v_k := v_t.day || '|' || v_t.page || '|' || v_t.metric;
    SELECT f.n INTO v_p FROM public.zevanory_funnel_daily f WHERE f.day = v_t.day AND f.page = v_t.page AND f.metric = v_t.metric FOR UPDATE;
    IF v_t.metric = 'visitors' THEN
      SELECT count(*) INTO v_ins FROM s4_ins i WHERE i.day = v_t.day AND i.page = v_t.page;
      IF v_t.day = c_dia_backup AND v_ins <> v_t.n - coalesce(v_p, 0) THEN RAISE EXCEPTION 'ERRO_VISITANTES_INCONSISTENTES:%', v_k; END IF;
      IF v_ins > v_t.n THEN RAISE EXCEPTION 'ERRO_VISITANTES_ACIMA_DO_DB2:%', v_k; END IF;
      v_delta := v_ins;
      v_vis_dedup := v_vis_dedup + CASE WHEN v_t.day = c_dia_backup THEN 0 ELSE v_t.n - v_ins END;
    ELSIF v_t.day = c_dia_backup THEN v_delta := v_t.n - coalesce(v_p, 0);
    ELSE
      -- Lotes diferentes (nova leitura do db-2) com registros já reconciliados: o que lotes anteriores APLICADOS já
      -- somaram nesta chave é descontado (B = 0 no backup; delta = n(db-2) − já somado). Lote revertido não conta.
      SELECT coalesce(sum(r.delta), 0) INTO v_prev FROM zevanory_restore_preservado.s4_razao r
        JOIN zevanory_restore_preservado.s4_lote l ON l.lote = r.lote AND l.estado = 'APLICADO'
       WHERE r.tabela = 'public.zevanory_funnel_daily' AND r.chave = v_k AND r.lote <> p_lote;
      IF v_t.day < c_dia_corte AND coalesce(v_p, 0) <> v_prev THEN RAISE EXCEPTION 'ERRO_PROD02_COM_DIA_INTERMEDIARIO:%', v_k; END IF;
      v_delta := v_t.n - v_prev;
    END IF;
    IF v_t.day = c_dia_backup THEN
      v_ref := v_ref || jsonb_build_array(jsonb_build_array(v_t.page, v_t.metric, coalesce(v_p, 0), v_t.n, v_delta));
    END IF;
    IF v_delta < 0 THEN RAISE EXCEPTION 'ERRO_DELTA_NEGATIVO:%', v_k; END IF;
    IF v_delta = 0 THEN v_fd_zero := v_fd_zero + 1; CONTINUE; END IF;
    INSERT INTO public.zevanory_funnel_daily (day, page, metric, n) VALUES (v_t.day, v_t.page, v_t.metric, v_delta)
      ON CONFLICT (day, page, metric) DO UPDATE SET n = public.zevanory_funnel_daily.n + EXCLUDED.n;
    INSERT INTO zevanory_restore_preservado.s4_razao VALUES (p_lote, 'public.zevanory_funnel_daily', v_k,
      CASE WHEN v_p IS NULL THEN 'CRIADO' ELSE 'SOMADO' END, to_jsonb(v_p), to_jsonb(coalesce(v_p, 0) + v_delta), v_delta);
    IF v_p IS NULL THEN v_fd_cri := v_fd_cri + 1; ELSE v_fd_som := v_fd_som + 1; END IF;
    v_fd_soma := v_fd_soma + v_delta;
  END LOOP;
  -- 5c) provas: dia do backup igual ao db-2; nenhum indicador de visitantes dobrado.
  IF EXISTS (SELECT 1 FROM s4_fd d JOIN public.zevanory_funnel_daily f USING (day, page, metric) WHERE d.day = c_dia_backup AND f.n <> d.n)
    THEN RAISE EXCEPTION 'ERRO_PROVA_DIA_BACKUP'; END IF;
  IF EXISTS (SELECT 1 FROM s4_pre p WHERE p.dif <>
       coalesce((SELECT f.n FROM public.zevanory_funnel_daily f WHERE f.day = p.day AND f.page = p.page AND f.metric = 'visitors'), 0)
       - (SELECT count(*) FROM public.zevanory_funnel_visitors v WHERE v.day = p.day AND v.page = p.page))
    THEN RAISE EXCEPTION 'ERRO_PROVA_VISITANTES_DOBRADOS'; END IF;

  -- 7) estados e contadores intactos.
  SELECT encode(sha256(convert_to(coalesce((SELECT jsonb_agg(to_jsonb(s) ORDER BY s.k)::text FROM public.zevanory_owner_chat_seq s), '') || '|' ||
         coalesce((SELECT jsonb_agg(to_jsonb(v) ORDER BY to_jsonb(v)::text COLLATE "C")::text FROM public.zevanory_vigia_state v), ''), 'UTF8')), 'hex')
    INTO v_estado_depois;
  IF v_estado_depois <> v_estado_antes THEN RAISE EXCEPTION 'ERRO_ESTADO_ALTERADO'; END IF;

  v_rel := jsonb_build_object('resultado', 'APLICADO', 'lote', p_lote, 'origem', jsonb_build_object('versao', v_cab->'versao',
      'server_version_num', v_cab->'server_version_num', 'snapshot', v_cab->'snapshot', 'tx_inicio', v_cab->'tx_inicio'),
    'agent_runs', jsonb_build_object('inseridas', v_ar_ins, 'ja_identicas', v_ar_ident),
    'owner_chat_messages', jsonb_build_object('campos_comuns_identicos', v_oc_eq, 'so_action_state_diverge_prod02_prevalece', v_oc_estado,
      'preservadas_isoladas', v_oc_pres, 'preservadas_ja_presentes', v_oc_pres_ja, 'seq_que_colidiria_no_vivo', v_oc_seq_col,
      'dedupe_key_que_colidiria_no_vivo', v_oc_dk_col),
    'zpc_records', jsonb_build_object('acao', v_zpc, 'n', v_cnt, 'linhas_sha_confere', true),
    'funnel_visitors', jsonb_build_object('inseridos', v_fv_ins, 'ja_presentes', v_fv_ja),
    'funnel_daily', jsonb_build_object('somados', v_fd_som, 'criados', v_fd_cri, 'delta_zero', v_fd_zero, 'soma_deltas', v_fd_soma,
      'visitantes_deduplicados', v_vis_dedup, 'prova_dia_backup', 'OK', 'prova_visitantes_sem_duplicacao', 'OK',
      'lotes_aplicados_antes', (SELECT count(*) FROM zevanory_restore_preservado.s4_lote WHERE estado = 'APLICADO'),
      'referencia_dia_backup', jsonb_build_object('colunas', jsonb_build_array('page', 'metric', 'B_prod02', 'n_db2', 'delta'), 'linhas', v_ref)),
    'estados_contadores', jsonb_build_object('sha_antes', v_estado_antes, 'sha_depois', v_estado_depois, 'intactos', true));
  INSERT INTO zevanory_restore_preservado.s4_lote VALUES (p_lote, 'APLICADO', clock_timestamp(), NULL, v_rel);
  RETURN v_rel;
END
$fn$;
SELECT 'R' AS rec, pg_temp.s4_aplicar(coalesce((SELECT e.lote FROM zevanory_restore_preservado.s4_estagio e WHERE NOT EXISTS (SELECT 1 FROM zevanory_restore_preservado.s4_lote l WHERE l.lote = e.lote) GROUP BY e.lote), (SELECT l.lote FROM zevanory_restore_preservado.s4_lote l WHERE l.estado = 'APLICADO' ORDER BY l.aplicado_em DESC LIMIT 1)))::text AS relatorio;
ROLLBACK;
