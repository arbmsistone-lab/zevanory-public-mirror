#!/usr/bin/env bash
# S4 v1: dry-run integral em ambiente isolado (bancos sintéticos descartáveis). Uso: ci-s4.sh <porta_db2> <porta_prod02> [host]
# O db-2 sintético roda na 1ª porta (PG18 no CI, como o db-2 real) e o prod-02 na 2ª (PG17 no CI, como o prod-02 real).
# Imprime S4_DRYRUN=PASS só se TODAS as provas passarem; qualquer falha encerra com código != 0.
set -euo pipefail
cd "$(dirname "$0")"
PB=$1; PP=$2; H=${3:-127.0.0.1}; O=${S4_OUT:-out}; rm -rf "$O"; mkdir -p "$O"
q() { psql -v ON_ERROR_STOP=1 -h "$H" -p "$1" -U postgres -d "$2" -qAt -F $'\t' "${@:3}"; }
ok() { echo "PASS $*"; }
falha() { echo "FAIL $*"; exit 1; }
vivo() { q "$PP" "$1" -f vivo-sha.sql | grep '^V' | cut -f2; }
rel() { grep -E '^R'$'\t' | cut -f2-; }
campo() { python3 -c 'import json,sys;d=json.loads(sys.stdin.read());
for k in sys.argv[1].split("."): d=d[k]
print(json.dumps(d) if not isinstance(d,str) else d)' "$1"; }

echo "VERSOES db2=$(q "$PB" postgres -c 'show server_version_num') prod02=$(q "$PP" postgres -c 'show server_version_num')"
for f in S4-leitura-db2.sql S4-prova-referencia-prod02.sql S4-aplicar-funcao.sql S4-reverter-funcao.sql S4-aplicar-ensaio.sql S4-aplicar-efetivar.sql S4-reverter-efetivar.sql s4-recompor.mjs s4-estagio.mjs coletor-s4.js; do
  echo "SHA256 $f $(sha256sum "$f" | cut -c1-64)"; done
# 0) roteiros montados = versionados; nenhum roteiro do console tem string de escape (o editor do Neon trava).
cp S4-aplicar-ensaio.sql "$O/e0"; cp S4-aplicar-efetivar.sql "$O/e1"; cp S4-reverter-efetivar.sql "$O/e2"; ./montar.sh
cmp -s S4-aplicar-ensaio.sql "$O/e0" && cmp -s S4-aplicar-efetivar.sql "$O/e1" && cmp -s S4-reverter-efetivar.sql "$O/e2" || falha "roteiros desatualizados (rodar montar.sh)"
if grep -nE "(^|[^A-Za-z0-9_])[Ee]'" S4-leitura-db2.sql S4-aplicar-ensaio.sql S4-aplicar-efetivar.sql S4-reverter-efetivar.sql; then falha "string de escape"; fi
ok "roteiros montados e sem strings de escape"

# 1) bancos sintéticos
for db in b; do q "$PB" postgres -c "drop database if exists $db" -c "create database $db"; done
q "$PB" b -f fixture-comum.sql; q "$PB" b -f fixture-db2.sql
q "$PP" postgres -c "drop database if exists pbase" -c "create database pbase"
q "$PP" pbase -f fixture-comum.sql; q "$PP" pbase -f fixture-prod02.sql
novo() { q "$PP" postgres -c "drop database if exists $1" -c "create database $1 template pbase"; }

# 2) leitura no db-2 (somente leitura) + guarda
q "$PB" b -f S4-leitura-db2.sql > "$O/leitura.raw"
grep -E $'^(G|H|T|P)\t' "$O/leitura.raw" > "$O/partes.tsv"
grep -q $'^G\tLIMITES_OK\tTX_OK$' "$O/partes.tsv" || falha "guarda"
grep -v -E "^SET (statement_timeout|lock_timeout) " S4-leitura-db2.sql > "$O/sem-limites.sql"
if q "$PB" b -f "$O/sem-limites.sql" > "$O/sl.raw" 2>&1; then falha "guarda sem limites não falhou"; fi
grep -qE $'^(H|T|P)\t' "$O/sl.raw" && falha "guarda sem limites entregou dados"
ok "leitura: guarda efetiva (sem limites falha antes de entregar dados)"
node s4-recompor.mjs "$O/partes.tsv" > "$O/resumo.json"
python3 - "$O/resumo.json" <<'PY'
import json,sys; r=json.load(open(sys.argv[1]))["tabelas"]
esp={"public.agent_runs":3,"public.zevanory_owner_chat_messages":7,"public.zevanory_funnel_daily":8,"public.zevanory_funnel_visitors":8,"zevanory_restore_preservado.zpc_records":2517}
got={k:v["n"] for k,v in r.items()}
assert got==esp, got
assert r["zevanory_restore_preservado.zpc_records"]["r_partes"]>=3, "zpc precisa de várias partes"
print("PASS recomposição: contagens", got, "partes zpc", r["zevanory_restore_preservado.zpc_records"]["r_partes"])
PY
grep -q 'janela 1\|v24c\|registro 1 ' "$O/resumo.json" && falha "resumo contém dados (deve ter só metadados)"
ok "resumo sem dados (só metadados e hashes)"

# 3) mutações do recompositor (falha fechada antes de qualquer estágio)
node mutacoes-s4-recompor.mjs "$O/partes.tsv"

# 4) estágio no prod-02 (idempotente)
node s4-estagio.mjs "$O/partes.tsv" > "$O/estagio.sql" 2> "$O/estagio.json"
LOTE=$(campo lote < "$O/estagio.json")
novo p; PRE=$(vivo p)
q "$PP" p -f "$O/estagio.sql" | grep -q $'^E\tESTAGIO_OK$' || falha "estágio"
q "$PP" p -f "$O/estagio.sql" | grep -q $'^E\tESTAGIO_OK$' || falha "estágio repetido"
[ "$(q "$PP" p -c "select count(*) from zevanory_restore_preservado.s4_estagio")" = "$(wc -l < "$O/partes.tsv" | awk '{print $1-1}')" ] || falha "estágio duplicou linhas"
[ "$(vivo p)" = "$PRE" ] || falha "estágio mexeu em tabela viva"
ok "estágio: lote $LOTE, reexecução sem duplicar, tabelas vivas intactas"
# 4b) coletor do navegador: hashes fixados = arquivos; mesmo lote do CLI; guarda de rede; limpeza
for k in leitura:S4-leitura-db2.sql recompor:s4-recompor.mjs estagio:s4-estagio.mjs ensaio:S4-aplicar-ensaio.sql efetivar:S4-aplicar-efetivar.sql; do
  grep -q "${k%%:*}: \"$(sha256sum "${k#*:}" | cut -c1-64)\"" coletor-s4.js || falha "coletor-s4.js com hash desatualizado de ${k#*:}"; done
node teste-coletor-s4.mjs "$O/partes.tsv" "$LOTE"

# 4c) prova da referência B do dia do backup (somente leitura): antes de aplicar, 0 chaves do dia 24 alteradas depois
# da restauração; contraprova: depois de aplicar, as chaves somadas aparecem como alteradas.
q "$PP" p -f S4-prova-referencia-prod02.sql > "$O/prova-ref.out"
grep -q $'^S\t1\t3\t0\t2\t0\ton$' "$O/prova-ref.out" || { cat "$O/prova-ref.out"; falha "prova da referência B"; }
grep -c $'^B\t.*\tt$' "$O/prova-ref.out" | grep -qx 3 || falha "prova da referência B (linhas)"
ok "referência B: as 3 chaves do dia 24 têm o xmin da restauração (nunca alteradas); 2 visitantes idem"
# 5) ENSAIO: aplica tudo e desfaz
q "$PP" p -f S4-aplicar-ensaio.sql | rel > "$O/r-ensaio.json"
[ "$(campo resultado < "$O/r-ensaio.json")" = APLICADO ] || falha "ensaio"
[ "$(vivo p)" = "$PRE" ] || falha "ensaio deixou efeito"
[ "$(q "$PP" p -c "select count(*) from pg_tables where schemaname='zevanory_restore_preservado' and tablename in ('s4_lote','zpc_records')")" = 0 ] || falha "ensaio deixou tabela"
ok "ensaio: relatório APLICADO e nenhum efeito (ROLLBACK)"

# 6) EFETIVAR: valores esperados (regra de delta, deduplicação, preservação, equivalência dos campos comuns)
q "$PP" p -f S4-aplicar-efetivar.sql | rel > "$O/r-aplicar.json"
python3 - "$O/r-aplicar.json" "$O/r-ensaio.json" <<'PY'
import json,sys; r=json.load(open(sys.argv[1])); e=json.load(open(sys.argv[2]))
assert r==e, "ensaio e efetivação divergem"
assert r["agent_runs"]=={"inseridas":2,"ja_identicas":1}, r["agent_runs"]
oc=r["owner_chat_messages"]
assert (oc["campos_comuns_identicos"],oc["so_action_state_diverge_prod02_prevalece"],oc["preservadas_isoladas"],oc["seq_que_colidiria_no_vivo"],oc["dedupe_key_que_colidiria_no_vivo"])==(4,1,2,2,0), oc
assert r["zpc_records"]=={"acao":"COPIADO","n":2517,"linhas_sha_confere":True}, r["zpc_records"]
assert r["funnel_visitors"]=={"inseridos":5,"ja_presentes":3}, r["funnel_visitors"]
fd=r["funnel_daily"]; assert (fd["somados"],fd["criados"],fd["soma_deltas"],fd["visitantes_deduplicados"])==(5,3,19,1), fd
assert r["estados_contadores"]["intactos"] and r["estados_contadores"]["sha_antes"]==r["estados_contadores"]["sha_depois"]
print("PASS efetivação: relatório idêntico ao ensaio e valores esperados")
PY
exp=$'2026-11-23\t/\tviews\t10\n2026-11-23\t/\tvisitors\t2\n2026-11-24\t/\tsrc:direto\t6\n2026-11-24\t/\tviews\t6\n2026-11-24\t/\tvisitors\t4\n2026-11-24\t/kit\tviews\t2\n2026-11-24\t/kit\tvisitors\t1\n2026-11-25\t/\tcta\t1\n2026-11-25\t/\tviews\t9\n2026-11-25\t/\tvisitors\t4\n2026-11-26\t/\tviews\t9\n2026-11-26\t/\tvisitors\t1'
[ "$(q "$PP" p -c "select day, page, metric, n from zevanory_funnel_daily order by day, page collate \"C\", metric collate \"C\"")" = "$exp" ] || falha "funil final"
[ "$(q "$PP" p -c "select string_agg(day||'/'||page||'='||c, ' ' order by day, page) from (select day, page, count(*) c from zevanory_funnel_visitors group by 1,2) x")" = "2026-11-23//=2 2026-11-24//=4 2026-11-24//kit=1 2026-11-25//=4 2026-11-26//=1" ] || falha "visitantes finais"
ok "funil: dia 24 = db-2; dia 25 = prod-02 + db-2 (views 4+5=9); visitors 25 = 2+2 (v25a contado uma vez); dia 26 intacto"
[ "$(q "$PP" p -c "select n from zevanory_owner_chat_seq")" = 7 ] && [ "$(q "$PP" p -c "select count(*) from zevanory_owner_chat_messages")" = 7 ] || falha "chat vivo alterado"
[ "$(q "$PP" p -c "select string_agg(id::text, ',' order by id) from zevanory_restore_preservado.owner_chat_messages_db2")" = "6,7" ] || falha "preservados"
[ "$(q "$PP" p -c "select body from zevanory_restore_preservado.owner_chat_messages_db2 where id=6")" = "janela 1 🚀 emoji fora do BMP 𝄞" ] || falha "texto preservado"
ok "chat: contador e vivo intactos; ids 6 e 7 preservados isolados, texto íntegro (emoji fora do BMP)"
POS=$(vivo p)

# 7) idempotência: mesmo lote = no-op provado
q "$PP" p -f S4-aplicar-efetivar.sql | rel > "$O/r-repetir.json"
[ "$(campo resultado < "$O/r-repetir.json")" = JA_APLICADO_NOOP ] && [ "$(vivo p)" = "$POS" ] || falha "reexecução"
ok "reexecução: JA_APLICADO_NOOP e estado idêntico"

# 7b) lotes DIFERENTES com registros já reconciliados (nova leitura do db-2 = novo snapshot = novo lote)
nova_leitura() { q "$PB" b -c "select txid_current()" > /dev/null; q "$PB" b -f S4-leitura-db2.sql | grep -E $'^(G|H|T|P)\t' > "$O/$1.tsv"
  node s4-estagio.mjs "$O/$1.tsv" > "$O/$1.sql" 2> "$O/$1.json"; q "$PP" p -f "$O/$1.sql" | grep -q $'^E\tESTAGIO_OK$' || falha "estágio $1"; }
nova_leitura lote2
[ "$(campo lote < "$O/lote2.json")" != "$LOTE" ] || falha "lote 2 deveria ser diferente"
q "$PP" p -f S4-aplicar-efetivar.sql | rel > "$O/r-lote2.json"
python3 - "$O/r-lote2.json" <<'PY'
import json,sys; r=json.load(open(sys.argv[1]))
assert r["resultado"]=="APLICADO", r
assert r["agent_runs"]=={"inseridas":0,"ja_identicas":3}, r["agent_runs"]
assert r["owner_chat_messages"]["preservadas_isoladas"]==0 and r["owner_chat_messages"]["preservadas_ja_presentes"]==2, r["owner_chat_messages"]
assert r["zpc_records"]["acao"]=="JA_PRESENTE_CONFERIDO", r["zpc_records"]
assert r["funnel_visitors"]=={"inseridos":0,"ja_presentes":8}, r["funnel_visitors"]
fd=r["funnel_daily"]; assert (fd["somados"],fd["criados"],fd["soma_deltas"],fd["lotes_aplicados_antes"])==(0,0,0,1), fd
print("PASS lote diferente com tudo já reconciliado: nenhuma inserção, nenhum delta (0 somados, 0 criados)")
PY
[ "$(vivo p)" = "$POS" ] || falha "lote 2 alterou tabela viva"
q "$PP" p -f S4-prova-referencia-prod02.sql | grep -q $'^S\t1\t5\t5\t' || falha "contraprova da referência B"
ok "contraprova: depois de aplicar, as 5 chaves do dia 24 (3 somadas e 2 criadas) aparecem como alteradas após a restauração"
q "$PB" b -c "update zevanory_funnel_daily set n = n + 1 where day = '2026-11-25' and page = '/' and metric = 'views'" > /dev/null
nova_leitura lote3
q "$PP" p -f S4-aplicar-efetivar.sql | rel > "$O/r-lote3.json"
python3 - "$O/r-lote3.json" <<'PY'
import json,sys; r=json.load(open(sys.argv[1])); fd=r["funnel_daily"]
assert (fd["somados"],fd["criados"],fd["soma_deltas"],fd["lotes_aplicados_antes"])==(1,0,1,2), fd
print("PASS lote diferente com 1 evento novo no db-2: só +1 (o já somado pelos lotes anteriores é descontado)")
PY
[ "$(q "$PP" p -c "select n from zevanory_funnel_daily where day='2026-11-25' and page='/' and metric='views'")" = 10 ] || falha "views 25 deveria ser 10"
ref=$(python3 -c 'import json,sys;r=json.load(open(sys.argv[1]));print(json.dumps(r["funnel_daily"]["referencia_dia_backup"]["linhas"],sort_keys=True))' "$O/r-aplicar.json")
[ "$ref" = '[["/", "src:direto", 3, 6, 3], ["/", "views", 3, 6, 3], ["/", "visitors", 2, 4, 2], ["/kit", "views", 0, 2, 2], ["/kit", "visitors", 0, 1, 1]]' ] || falha "referência do dia do backup: $ref"
ok "referência do dia do backup publicada no relatório (B do prod-02, n do db-2, delta por chave)"
q "$PB" b -c "update zevanory_funnel_daily set n = n - 1 where day = '2026-11-25' and page = '/' and metric = 'views'" > /dev/null

# 8) reversão exata, do último lote para o primeiro; preservados mantidos; reaplicação do lote revertido recusada
for k in 3 2 1; do q "$PP" p -f S4-reverter-efetivar.sql | rel > "$O/r-rev$k.json"
  [ "$(campo resultado < "$O/r-rev$k.json")" = REVERTIDO ] || falha "reversão $k"; [ "$k" = 3 ] && { [ "$(vivo p)" = "$POS" ] || falha "reversão do lote 3"; }; done
[ "$(vivo p)" = "$PRE" ] || falha "reversão total"
[ "$(q "$PP" p -c "select count(*) from zevanory_restore_preservado.zpc_records")" = 2517 ] || falha "reversão apagou preservado"
{ sed -n '/^CREATE FUNCTION/,/^\$fn\$;/p' S4-aplicar-funcao.sql; echo "SET TimeZone = 'UTC'; SELECT pg_temp.s4_aplicar('$LOTE');"; } > "$O/reaplicar.sql"
if q "$PP" p -f "$O/reaplicar.sql" > "$O/x" 2> "$O/x.err"; then falha "reaplicação após reversão"; fi
grep -q ERRO_LOTE_REVERTIDO "$O/x.err" || falha "motivo da recusa"
ok "reversão: lote 3, 2 e 1 desfeitos em ordem; tabelas vivas voltam ao SHA de antes; preservados mantidos; lote revertido não reaplica"

# 9) mutações no prod-02: cada uma falha com o código certo e não deixa nada gravado
python3 - <<'PY' > "$O/mut.list"
import re
s=open("mutacoes-prod02.sql").read()
for m in re.finditer(r"^-- @(\S+)\n(.*?)(?=^-- @|\Z)", s, re.S|re.M): print(m.group(1)+"\t"+m.group(2).strip().replace("\n"," "))
PY
i=0
while IFS=$'\t' read -r cod sql; do i=$((i+1)); novo "m$i"
  q "$PP" "m$i" -f "$O/estagio.sql" > /dev/null; q "$PP" "m$i" -c "$sql" > /dev/null; A=$(vivo "m$i")
  if q "$PP" "m$i" -f S4-aplicar-efetivar.sql > "$O/m$i.out" 2> "$O/m$i.err"; then falha "mutação $cod não falhou"; fi
  grep -q "$cod" "$O/m$i.err" || { cat "$O/m$i.err"; falha "mutação $cod: motivo errado"; }
  [ "$(vivo "m$i")" = "$A" ] || falha "mutação $cod deixou efeito"
  [ "$(q "$PP" "m$i" -c "select count(*) from pg_tables where schemaname='zevanory_restore_preservado' and tablename='s4_lote'")" = 0 ] || falha "mutação $cod gravou lote"
  ok "mutação $cod: recusada sem efeito"
done < "$O/mut.list"
# estágio forjado (lote coerente, conteúdo de tabela adulterado) -> o banco recusa pela conferência por tabela
python3 - "$O/partes.tsv" "$O/forjado.tsv" <<'PY'
import sys; ls=open(sys.argv[1]).read().split("\n"); out=[]
for l in ls:
    if l.startswith("P\tpublic.agent_runs\t0\t"): l=l.replace("janela", "JANELA", 1)
    out.append(l)
open(sys.argv[2],"w").write("\n".join(out))
PY
node -e 'import("./s4-estagio.mjs").then(async m=>{const fs=await import("node:fs");const ls=fs.readFileSync(process.argv[1],"utf8").split("\n").filter(l=>l&&!l.startsWith("G\t"));process.stdout.write((await m.gerarEstagio(ls)).sql)})' "$O/forjado.tsv" > "$O/forjado.sql"
novo mf; q "$PP" mf -f "$O/forjado.sql" > /dev/null; A=$(vivo mf)
if q "$PP" mf -f S4-aplicar-efetivar.sql > /dev/null 2> "$O/mf.err"; then falha "estágio forjado aceito"; fi
grep -q ERRO_TABELA_ADULTERADA "$O/mf.err" && [ "$(vivo mf)" = "$A" ] || falha "estágio forjado: motivo/efeito"
ok "mutação estágio forjado: ERRO_TABELA_ADULTERADA, sem efeito"
# estágio parcial (só a 1ª execução colada): a aplicação recusa pelo SHA do lote, sem efeito
[ "$(campo execucoes < "$O/estagio.json")" -ge 2 ] || falha "fixture deveria exigir várias execuções de estágio"
node -e 'import("./s4-recompor.mjs").then(async r=>{const m=await import("./s4-estagio.mjs");const fs=await import("node:fs");
const b=await r.recomporS4(fs.readFileSync(process.argv[1],"utf8"));process.stdout.write((await m.gerarEstagio(b.linhas_partes)).execucoes[0])})' "$O/partes.tsv" > "$O/parcial.sql"
novo mp; q "$PP" mp -f "$O/parcial.sql" > /dev/null; A=$(vivo mp)
if q "$PP" mp -f S4-aplicar-efetivar.sql > /dev/null 2> "$O/mp.err"; then falha "estágio parcial aceito"; fi
grep -q ERRO_ESTAGIO_SHA "$O/mp.err" && [ "$(vivo mp)" = "$A" ] || falha "estágio parcial: motivo/efeito"
ok "mutação estágio parcial (1 de $(campo execucoes < "$O/estagio.json") execuções): ERRO_ESTAGIO_SHA, sem efeito"
# trava concorrente: lock_timeout curto = NO-GO sem efeito
novo ml; q "$PP" ml -f "$O/estagio.sql" > /dev/null; A=$(vivo ml)
( q "$PP" ml -c "begin; lock table zevanory_funnel_daily in access exclusive mode; select pg_sleep(6); commit;" > /dev/null ) &
sleep 1
if q "$PP" ml -f S4-aplicar-efetivar.sql > /dev/null 2> "$O/ml.err"; then falha "trava concorrente ignorada"; fi
wait
grep -qi "lock timeout" "$O/ml.err" && [ "$(vivo ml)" = "$A" ] || falha "trava concorrente: motivo/efeito"
ok "trava concorrente: lock_timeout aborta sem efeito"
# 10) backup cifrado P20 (chave sintética), no prod-02 depois de aplicar: abre, confere e não vaza texto claro
novo pb; q "$PP" pb -f "$O/estagio.sql" > /dev/null; q "$PP" pb -f S4-aplicar-efetivar.sql > /dev/null
KP=$(python3 -c 'import os,base64;print(base64.b64encode(os.urandom(32)).decode())')
( cd "$O" && DATABASE_URL="postgresql://postgres@/pb?host=$H&port=$PP" S4_BACKUP_LOCAL=1 S4_ETAPA=depois P20_BACKUP_KEYS="$KP" node "$OLDPWD/s4-backup-p20.mjs" > backup.log )
P20_BACKUP_KEYS="$KP" node -e '
const fs=require("fs");import("../../p20/backup-envelope.mjs").then(m=>{const man=JSON.parse(fs.readFileSync(process.argv[1]+"/s4-backup-out/manifest.json"));
const env=fs.readFileSync(process.argv[1]+"/s4-backup-out/archive.enc","utf8");const o=m.openBundleText(env,man.aad,m.parseKeyring(process.env.P20_BACKUP_KEYS));
const b=JSON.parse(o.text);if(!o.encrypted||b.tabelas["zevanory_restore_preservado.zpc_records"].length!==2517||man.tabelas["zevanory_restore_preservado.zpc_records"].n!==2517)process.exit(1);
try{m.openBundleText(env,man.aad,m.parseKeyring(Buffer.alloc(32,7).toString("base64")));process.exit(2)}catch(e){if(e.code!=="kid_unknown")process.exit(3)}})' "$O" || falha "backup P20"
grep -q "janela" "$O/s4-backup-out/archive.enc" "$O/backup.log" && falha "backup expôs texto claro"
ok "backup P20: envelope abre só com a chave certa, 2.517 zpc_records, sem texto claro no arquivo nem no log"
echo "S4_DRYRUN=PASS"
