#!/usr/bin/env bash
# Monta os roteiros do console a partir das funções (o CI confere que os arquivos versionados são exatamente estes).
set -euo pipefail; cd "$(dirname "$0")"
# v1.1: as tabelas de controle existem antes da escolha do lote; o lote é o ÚNICO estagiado ainda não registrado em
# s4_lote (mais de um = erro). Sem lote novo, repete o último APLICADO (resultado: JA_APLICADO_NOOP, sem escrita).
pre() { printf '%s\n' "-- $1" "SET statement_timeout = '60s'; SET lock_timeout = '2s'; SET idle_in_transaction_session_timeout = '60s';" \
  "SET TimeZone = 'UTC'; SET DateStyle = 'ISO, YMD'; SET extra_float_digits = 1; SET standard_conforming_strings = on;" "BEGIN;" \
  "CREATE TABLE IF NOT EXISTS zevanory_restore_preservado.s4_lote (lote text PRIMARY KEY, estado text NOT NULL, aplicado_em timestamptz NOT NULL, revertido_em timestamptz, relatorio jsonb NOT NULL);" \
  "CREATE TABLE IF NOT EXISTS zevanory_restore_preservado.s4_razao (lote text NOT NULL, tabela text NOT NULL, chave text NOT NULL, acao text NOT NULL, antes jsonb, depois jsonb, delta bigint, PRIMARY KEY (lote, tabela, chave));"; }
lote="coalesce((SELECT e.lote FROM zevanory_restore_preservado.s4_estagio e WHERE NOT EXISTS (SELECT 1 FROM zevanory_restore_preservado.s4_lote l WHERE l.lote = e.lote) GROUP BY e.lote), (SELECT l.lote FROM zevanory_restore_preservado.s4_lote l WHERE l.estado = 'APLICADO' ORDER BY l.aplicado_em DESC LIMIT 1))"
{ pre "S4 v1.1 ENSAIO no prod-02: executa a aplicação inteira e DESFAZ (ROLLBACK). Nada fica gravado."; cat S4-aplicar-funcao.sql
  echo "SELECT 'R' AS rec, pg_temp.s4_aplicar($lote)::text AS relatorio;"; echo "ROLLBACK;"; } > S4-aplicar-ensaio.sql
{ pre "S4 v1.1 EFETIVAR no prod-02 (só com autorização específica): aplicação inteira e COMMIT."; cat S4-aplicar-funcao.sql
  echo "SELECT 'R' AS rec, pg_temp.s4_aplicar($lote)::text AS relatorio;"; echo "COMMIT;"; } > S4-aplicar-efetivar.sql
{ pre "S4 v1.1 REVERTER no prod-02 (só com autorização específica): desfaz o ÚLTIMO lote aplicado e COMMIT."; cat S4-reverter-funcao.sql
  echo "SELECT 'R' AS rec, pg_temp.s4_reverter((SELECT lote FROM zevanory_restore_preservado.s4_lote WHERE estado = 'APLICADO' ORDER BY aplicado_em DESC LIMIT 1))::text AS relatorio;"; echo "COMMIT;"; } > S4-reverter-efetivar.sql
