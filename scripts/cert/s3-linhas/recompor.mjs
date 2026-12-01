// S3-linhas v2.3: recompõe a coleta entregue em partes (S3-linhas-v23-partes.sql) no bruto v2.2, SEM alterar o cálculo.
// Entrada: linhas "G<TAB>LIMITES_OK<TAB>TX_OK" e "rec<TAB>nome<TAB>parte<TAB>doc" (rec H|T|P), na ordem do cursor.
// Saída: bruto v2.2 ("H|T<TAB>nome<TAB>json"), que o transformar.mjs (inalterado) valida e converte em HMAC.
// Falha fechada em: guarda ausente, cabeçalho ausente/duplicado/versão errada, ordem não estritamente crescente
// (duplicata ou reordenação), total de linhas diferente do declarado (parte ou tabela ausente/sobrando), parte fora
// de sequência, pedaço acima do limite, pedaço intermediário curto (truncamento), comprimento, bytes ou SHA-256 do
// texto recomposto diferente do declarado pelo banco (adulteração), inventário de tabelas divergente.
const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const sha = async (s) => hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));
const cmpC = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const cmpLinha = (a, b) => cmpC(a[0], b[0]) || cmpC(a[1], b[1]) || a[2] - b[2];
export const VERSAO_PARTES = "S3-linhas-v2.3-partes", VERSAO_BRUTA = "S3-linhas-v2.2-bruto", CAPACIDADE = 800;
const erro = (c) => { throw new Error(c); };

export async function recompor(texto) {
  let guarda = 0; const ls = [];
  for (const l of texto.split("\n")) {
    if (!l.trim()) continue;
    if (l.startsWith("G\t")) { if (l !== "G\tLIMITES_OK\tTX_OK" || guarda++) erro("PARTES_GUARDA"); continue; }
    const i1 = l.indexOf("\t"), i2 = l.indexOf("\t", i1 + 1), i3 = l.indexOf("\t", i2 + 1);
    if (i1 < 0 || i2 < 0 || i3 < 0) erro("PARTES_LINHA_INVALIDA");
    const rec = l.slice(0, i1), nome = l.slice(i1 + 1, i2), ps = l.slice(i2 + 1, i3), doc = l.slice(i3 + 1);
    if (!["H", "T", "P"].includes(rec) || !/^(0|[1-9][0-9]*)$/.test(ps)) erro("PARTES_LINHA_INVALIDA");
    ls.push([rec, nome, Number(ps), doc]);
  }
  if (guarda !== 1) erro("PARTES_GUARDA");
  for (let i = 1; i < ls.length; i++) if (cmpLinha(ls[i - 1], ls[i]) >= 0) erro("PARTES_ORDEM_OU_DUPLICATA:" + ls[i][1] + "#" + ls[i][2]);
  const hs = ls.filter((x) => x[0] === "H");
  if (hs.length !== 1 || hs[0][1] !== "" || hs[0][2] !== 0) erro("PARTES_CABECALHO");
  const cab = JSON.parse(hs[0][3]);
  if (cab.versao !== VERSAO_PARTES) erro("PARTES_VERSAO");
  if (!(cab.linhas_cursor <= CAPACIDADE)) erro("PARTES_CAPACIDADE_DO_ROTEIRO_EXCEDIDA");
  if (ls.length !== cab.linhas_cursor) erro(`PARTES_TOTAL recebido=${ls.length} declarado=${cab.linhas_cursor}`);
  const maxC = cab.parte_max_chars, maxB = cab.parte_max_bytes;
  if (!(maxC > 0 && maxB > 0)) erro("PARTES_LIMITES");
  const partes = new Map();
  for (const [rec, nome, p, doc] of ls) if (rec === "P") {
    if (doc.length > maxC || enc.encode(doc).length > maxB) erro("PARTES_PEDACO_ACIMA_DO_LIMITE:" + nome);
    if (!partes.has(nome)) partes.set(nome, []);
    partes.get(nome).push([p, doc]);
  }
  const ts = ls.filter((x) => x[0] === "T");
  if (ts.length !== cab.n_tabelas) erro("PARTES_INVENTARIO");
  if (await sha(ts.map((x) => x[1]).join("\n")) !== cab.tabelas_sha) erro("PARTES_INVENTARIO_SHA");
  let nPartes = 0; const out = [];
  for (const [, nome, , doc] of ts) {
    const m = JSON.parse(doc), ps = partes.get(nome) || [];
    partes.delete(nome);
    if (ps.length !== m.r_partes || ps.some(([p], i) => p !== i)) erro("PARTES_SEQUENCIA:" + nome);
    if (ps.some(([, d], i) => i < ps.length - 1 && d.length !== maxC)) erro("PARTES_TRUNCADA:" + nome);
    const rt = ps.map(([, d]) => d).join("");
    if (rt.length !== m.r_chars || enc.encode(rt).length !== m.r_bytes || await sha(rt) !== m.r_sha) erro("PARTES_ADULTERADA:" + nome);
    nPartes += ps.length;
    out.push("T\t" + nome + "\t" + JSON.stringify({ pk: m.pk, cols: m.cols, excl: m.excl, ts: m.ts, n: m.n, sig: m.sig, r: JSON.parse(rt) }));
  }
  if (partes.size) erro("PARTES_SEM_TABELA:" + [...partes.keys()][0]);
  if (nPartes !== cab.n_partes) erro("PARTES_CONTAGEM_GERAL");
  const H = { ...cab, versao: VERSAO_BRUTA, transporte: VERSAO_PARTES };
  return ["H\t\t" + JSON.stringify(H), ...out].join("\n") + "\n";
}
// CLI (CI): node recompor.mjs partes.tsv > bruto.tsv
if (import.meta.url === `file://${process.argv[1]}`) {
  const fs = await import("node:fs");
  try { process.stdout.write(await recompor(fs.readFileSync(process.argv[2], "utf8"))); }
  catch (e) { console.error(String(e?.message || e)); process.exit(1); }
}
