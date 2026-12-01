// S4 CI: contraprovas do s4-recompor (cada adulteração precisa ser recusada com o motivo certo, antes de qualquer estágio).
import fs from "node:fs";
import { recomporS4 } from "./s4-recompor.mjs";
const base = fs.readFileSync(process.argv[2], "utf8").split("\n").filter(Boolean);
const iP = (nome, k = 0) => base.findIndex((l) => l.startsWith(`P\t${nome}\t${k}\t`));
const zpc = "zevanory_restore_preservado.zpc_records";
const casos = [
  ["parte ausente", (ls) => ls.filter((_, i) => i !== iP(zpc, 1)), /PARTES_TOTAL/],
  ["parte duplicada", (ls) => { const c = [...ls]; c.splice(iP(zpc, 1), 0, ls[iP(zpc, 1)]); return c; }, /PARTES_ORDEM_OU_DUPLICATA/],
  ["partes trocadas", (ls) => { const c = [...ls], a = iP(zpc, 0), b = iP(zpc, 1); [c[a], c[b]] = [c[b], c[a]]; return c; }, /PARTES_ORDEM_OU_DUPLICATA/],
  ["pedaço intermediário sem o 1º caractere (como o innerText)", (ls) => ls.map((l, i) => i === iP(zpc, 0) ? l.replace(/^(P\t[^\t]*\t0\t)./u, "$1") : l), /PARTES_TRUNCADA/],
  ["1 caractere adulterado", (ls) => ls.map((l, i) => i === iP("public.agent_runs") ? l.replace("janela", "JANELA") : l), /PARTES_ADULTERADA/],
  ["versão errada", (ls) => ls.map((l) => l.startsWith("H\t") ? l.replace("S4-leitura-db2-v1", "S4-leitura-db2-v0") : l), /PARTES_VERSAO/],
  ["cabeçalho ausente", (ls) => ls.filter((l) => !l.startsWith("H\t")), /PARTES_CABECALHO/],
  ["guarda ausente", (ls) => ls.filter((l) => !l.startsWith("G\t")), /PARTES_GUARDA/],
  ["tabela de metadados ausente", (ls) => ls.filter((l) => !l.startsWith("T\tpublic.agent_runs\t")), /PARTES_TOTAL/],
  ["FETCH faltando no fim", (ls) => ls.slice(0, -1), /PARTES_TOTAL/],
];
let ok = 0;
try { await recomporS4(base.join("\n")); } catch (e) { console.log("FAIL controle positivo recusado: " + e.message); process.exit(1); }
for (const [nome, mut, re] of casos) {
  try { await recomporS4(mut(base).join("\n")); console.log("FAIL aceitou: " + nome); process.exit(1); }
  catch (e) { if (!re.test(e.message)) { console.log(`FAIL ${nome}: motivo ${e.message}`); process.exit(1); } ok++; console.log(`PASS recompor recusa "${nome}": ${e.message.split(" ")[0]}`); }
}
console.log(`PASS mutações do recompositor: ${ok}/${casos.length}`);
