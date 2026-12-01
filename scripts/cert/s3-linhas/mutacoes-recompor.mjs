// Contraprovas do transporte v2.3: cada mutação da coleta em partes TEM de ser recusada pelo recompositor,
// com o motivo esperado. Uso (CI): node mutacoes-recompor.mjs partes.tsv  (a coleta precisa ter tabela com >= 3 partes)
import fs from "node:fs";
import { recompor } from "./recompor.mjs";
const base = fs.readFileSync(process.argv[2], "utf8").split("\n").filter((l) => l.trim());
const iP = base.findIndex((l, i) => l.startsWith("P\t") && base[i + 1]?.split("\t")[1] === l.split("\t")[1] && base[i + 2]?.startsWith("P\t") && base[i + 2].split("\t")[1] === l.split("\t")[1]);
if (iP < 0) { console.log("FAIL fixture sem tabela de 3+ partes"); process.exit(1); }
const nomeP = base[iP].split("\t")[1];
const iT = base.findIndex((l) => l.startsWith("T\t") && l.split("\t")[1] === nomeP);
const iH = base.findIndex((l) => l.startsWith("H\t"));
const troca = (l, f) => { const p = l.split("\t"); const doc = p.slice(3).join("\t"); return [p[0], p[1], p[2], f(doc)].join("\t"); };
const casos = [
  ["parte ausente", (L) => L.filter((_, i) => i !== iP + 1), /PARTES_TOTAL|PARTES_SEQUENCIA/],
  ["parte duplicada", (L) => [...L.slice(0, iP + 1), L[iP], ...L.slice(iP + 1)], /PARTES_ORDEM_OU_DUPLICATA/],
  ["parte trocada de posição", (L) => { const M = [...L]; [M[iP], M[iP + 1]] = [M[iP + 1], M[iP]]; return M; }, /PARTES_ORDEM_OU_DUPLICATA/],
  ["parte truncada (meio)", (L) => L.map((l, i) => (i === iP ? troca(l, (d) => d.slice(0, -7)) : l)), /PARTES_TRUNCADA/],
  ["última parte truncada", (L) => { const j = L.findIndex((l, i) => i > iP && l.startsWith("P\t") && l.split("\t")[1] === nomeP && !L[i + 1]?.startsWith("P\t" + nomeP + "\t")); return L.map((l, i) => (i === j ? troca(l, (d) => d.slice(0, -1)) : l)); }, /PARTES_ADULTERADA/],
  ["parte adulterada (1 caractere)", (L) => L.map((l, i) => (i === iP + 1 ? troca(l, (d) => d.slice(0, 100) + (d[100] === "a" ? "b" : "a") + d.slice(101)) : l)), /PARTES_ADULTERADA/],
  ["metadado T adulterado (r_sha)", (L) => L.map((l, i) => (i === iT ? troca(l, (d) => { const m = JSON.parse(d); m.r_sha = "0".repeat(64); return JSON.stringify(m); }) : l)), /PARTES_ADULTERADA/],
  ["tabela ausente (T e partes)", (L) => L.filter((l) => l.split("\t")[1] !== nomeP), /PARTES_TOTAL|PARTES_INVENTARIO/],
  ["cabeçalho ausente", (L) => L.filter((_, i) => i !== iH), /PARTES_CABECALHO/],
  ["cabeçalho duplicado", (L) => [...L.slice(0, iH + 1), L[iH], ...L.slice(iH + 1)], /PARTES_ORDEM_OU_DUPLICATA|PARTES_CABECALHO/],
  ["guarda ausente", (L) => L.filter((l) => !l.startsWith("G\t")), /PARTES_GUARDA/],
  ["versão errada", (L) => L.map((l, i) => (i === iH ? troca(l, (d) => d.replace("S3-linhas-v2.3-partes", "S3-linhas-v2.2-bruto")) : l)), /PARTES_VERSAO/],
  ["coleta cortada no fim (FETCH faltando)", (L) => L.slice(0, -3), /PARTES_TOTAL/],
  ["pedaço acima do limite", (L) => L.map((l, i) => (i === iH ? troca(l, (d) => { const c = JSON.parse(d); c.parte_max_bytes = 10; return JSON.stringify(c); }) : l)), /PARTES_PEDACO_ACIMA_DO_LIMITE/],
];
let ok = true;
try { await recompor(base.join("\n")); console.log("PASS coleta íntegra recomposta"); } catch (e) { ok = false; console.log("FAIL coleta íntegra recusada: " + e.message); }
for (const [nome, mut, esperado] of casos) {
  try { await recompor(mut(base).join("\n")); ok = false; console.log(`FAIL ${nome}: aceita`); }
  catch (e) { const m = String(e.message); const bate = esperado.test(m); ok = ok && bate; console.log(`${bate ? "PASS" : "FAIL"} ${nome}: recusada (${m.slice(0, 80)})`); }
}
console.log(ok ? "S3_V23_MUTACOES=PASS" : "S3_V23_MUTACOES=FAIL");
process.exit(ok ? 0 : 1);
