#!/usr/bin/env bash
# Monta os roteiros do console a partir das funções (o CI confere que os arquivos versionados são exatamente estes).
set -euo pipefail; cd "$(dirname "$0")"
pre() { printf '%s\n' "-- $1" "SET statement_timeout = '60s'; SET lock_timeout = '2s'; SET idle_in_transaction_session_timeout = '60s';" \
  "SET TimeZone = 'UTC'; SET DateStyle = 'ISO, YMD'; SET extra_float_digits = 1; SET standard_conforming_strings = on;" "BEGIN;"; }
lote="(SELECT lote FROM zevanory_restore_preservado.s4_estagio GROUP BY lote)"
{ pre "S4 v1 ENSAIO no prod-02: executa a aplicação inteira e DESFAZ (ROLLBACK). Nada fica gravado."; cat S4-aplicar-funcao.sql
  echo "SELECT 'R' AS rec, pg_temp.s4_aplicar($lote)::text AS relatorio;"; echo "ROLLBACK;"; } > S4-aplicar-ensaio.sql
{ pre "S4 v1 EFETIVAR no prod-02 (só com autorização específica): aplicação inteira e COMMIT."; cat S4-aplicar-funcao.sql
  echo "SELECT 'R' AS rec, pg_temp.s4_aplicar($lote)::text AS relatorio;"; echo "COMMIT;"; } > S4-aplicar-efetivar.sql
{ pre "S4 v1 REVERTER no prod-02 (só com autorização específica): desfaz o lote aplicado e COMMIT."; cat S4-reverter-funcao.sql
  echo "SELECT 'R' AS rec, pg_temp.s4_reverter((SELECT lote FROM zevanory_restore_preservado.s4_lote WHERE estado = 'APLICADO'))::text AS relatorio;"; echo "COMMIT;"; } > S4-reverter-efetivar.sql
