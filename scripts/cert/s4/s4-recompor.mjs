// S4 v1: recompõe a leitura do db-2 (S4-leitura-db2.sql), entregue em partes, e confere TUDO antes de qualquer uso.
// Mesmo transporte e mesmas conferências do recompor.mjs do S3 v2.3 (certificado), com duas diferenças:
//   1) a versão esperada é "S4-leitura-db2-v1";
//   2) os comprimentos são contados em PONTOS DE CÓDIGO (como o length/substr do PostgreSQL), não em unidades
//      UTF-16 do JavaScript: textos do chat podem ter emoji, e um emoji vale 1 no banco e 2 em String.length.
// Entrada: linhas "G<TAB>LIMITES_OK<TAB>TX_OK" e "rec<TAB>nome<TAB>parte<TAB>doc" (rec H|T|P), na ordem do cursor.
// Saída: { cab, tabelas: { "schema.tabela": { meta, linhas } }, linhas_partes } — as linhas_partes são exatamente as
// linhas H/T/P recebidas (o prod-02 recebe ESSAS linhas no estágio e refaz a recomposição e o SHA-256 no banco).
// Falha fechada em: guarda ausente, cabeçalho ausente/duplicado/versão errada, ordem não estritamente crescente,
// total de linhas diferente do declarado, parte fora de sequência, pedaço acima do limite, pedaço intermediário curto
// (truncamento), comprimento/bytes/SHA-256 diferentes do declarado, inventário divergente, contagem de linhas
// diferente de meta.n, tabela esperada ausente ou tabela a mais.
const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const sha = async (s) => hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));
const pontos = (s) => { let n = 0; for (const _ of s) n++; return n; };
const cmpC = (a, b) => { const x = enc.encode(a), y = enc.encode(b); for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i] - y[i]; return x.length - y.length; };
const cmpLinha = (a, b) => cmpC(a[0], b[0]) || cmpC(a[1], b[1]) || a[2] - b[2];
export const VERSAO_S4 = "S4-leitura-db2-v1", CAPACIDADE = 800;
export const TABELAS_S4 = Object.freeze([
  "public.agent_runs", "public.zevanory_funnel_daily", "public.zevanory_funnel_visitors",
  "public.zevanory_owner_chat_messages", "zevanory_restore_preservado.zpc_records",
]);
const erro = (c) => { throw new Error(c); };

export async function recomporS4(texto) {
  let guarda = 0; const ls = [], brutas = [];
  for (const l of texto.split("\n")) {
    if (!l.trim()) continue;
    if (l.startsWith("G\t")) { if (l !== "G\tLIMITES_OK\tTX_OK" || guarda++) erro("PARTES_GUARDA"); continue; }
    const i1 = l.indexOf("\t"), i2 = l.indexOf("\t", i1 + 1), i3 = l.indexOf("\t", i2 + 1);
    if (i1 < 0 || i2 < 0 || i3 < 0) erro("PARTES_LINHA_INVALIDA");
    const rec = l.slice(0, i1), nome = l.slice(i1 + 1, i2), ps = l.slice(i2 + 1, i3), doc = l.slice(i3 + 1);
    if (!["H", "T", "P"].includes(rec) || !/^(0|[1-9][0-9]*)$/.test(ps)) erro("PARTES_LINHA_INVALIDA");
    ls.push([rec, nome, Number(ps), doc]); brutas.push(l);
  }
  if (guarda !== 1) erro("PARTES_GUARDA");
  for (let i = 1; i < ls.length; i++) if (cmpLinha(ls[i - 1], ls[i]) >= 0) erro("PARTES_ORDEM_OU_DUPLICATA:" + ls[i][1] + "#" + ls[i][2]);
  const hs = ls.filter((x) => x[0] === "H");
  if (hs.length !== 1 || hs[0][1] !== "" || hs[0][2] !== 0) erro("PARTES_CABECALHO");
  const cab = JSON.parse(hs[0][3]);
  if (cab.versao !== VERSAO_S4) erro("PARTES_VERSAO");
  if (cab.tx?.read_only !== "on" || cab.tx?.isolamento !== "repeatable read") erro("PARTES_TRANSACAO");
  if (!(cab.linhas_cursor <= CAPACIDADE)) erro("PARTES_CAPACIDADE_DO_ROTEIRO_EXCEDIDA");
  if (ls.length !== cab.linhas_cursor) erro(`PARTES_TOTAL recebido=${ls.length} declarado=${cab.linhas_cursor}`);
  const maxC = cab.parte_max_chars, maxB = cab.parte_max_bytes;
  if (!(maxC > 0 && maxB > 0)) erro("PARTES_LIMITES");
  const partes = new Map();
  for (const [rec, nome, p, doc] of ls) if (rec === "P") {
    if (pontos(doc) > maxC || enc.encode(doc).length > maxB) erro("PARTES_PEDACO_ACIMA_DO_LIMITE:" + nome);
    if (!partes.has(nome)) partes.set(nome, []);
    partes.get(nome).push([p, doc]);
  }
  const ts = ls.filter((x) => x[0] === "T");
  if (ts.length !== cab.n_tabelas) erro("PARTES_INVENTARIO");
  if (await sha(ts.map((x) => x[1]).join("\n")) !== cab.tabelas_sha) erro("PARTES_INVENTARIO_SHA");
  if (ts.map((x) => x[1]).join("\n") !== [...TABELAS_S4].sort(cmpC).join("\n")) erro("PARTES_TABELAS_INESPERADAS");
  let nPartes = 0; const tabelas = {};
  for (const [, nome, , doc] of ts) {
    const m = JSON.parse(doc), ps = partes.get(nome) || [];
    partes.delete(nome);
    if (ps.length !== m.r_partes || ps.some(([p], i) => p !== i)) erro("PARTES_SEQUENCIA:" + nome);
    if (ps.some(([, d], i) => i < ps.length - 1 && pontos(d) !== maxC)) erro("PARTES_TRUNCADA:" + nome);
    const rt = ps.map(([, d]) => d).join("");
    if (pontos(rt) !== m.r_chars || enc.encode(rt).length !== m.r_bytes || await sha(rt) !== m.r_sha) erro("PARTES_ADULTERADA:" + nome);
    const linhas = JSON.parse(rt);
    if (!Array.isArray(linhas) || linhas.length !== m.n) erro("PARTES_CONTAGEM:" + nome);
    nPartes += ps.length;
    tabelas[nome] = { meta: m, linhas };
  }
  if (partes.size) erro("PARTES_SEM_TABELA:" + [...partes.keys()][0]);
  if (nPartes !== cab.n_partes) erro("PARTES_CONTAGEM_GERAL");
  return { cab, tabelas, linhas_partes: brutas };
}

// Resumo sem dados (só metadados e hashes), para o laudo.
export function resumoS4(b) {
  return { versao: b.cab.versao, banco: b.cab.banco, server_version_num: b.cab.server_version_num, snapshot: b.cab.snapshot,
    tx_inicio: b.cab.tx_inicio, n_partes: b.cab.n_partes, linhas_cursor: b.cab.linhas_cursor,
    tabelas: Object.fromEntries(Object.entries(b.tabelas).map(([k, v]) => [k, { n: v.meta.n, n_total: v.meta.n_total, filtro: v.meta.filtro,
      linhas_sha: v.meta.linhas_sha, r_sha: v.meta.r_sha, r_partes: v.meta.r_partes }])) };
}
// CLI (CI): node s4-recompor.mjs partes.tsv  -> resumo JSON (sem dados) no stdout; código 1 e motivo no stderr se recusar.
if (import.meta.url === `file://${process.argv[1]}`) {
  const fs = await import("node:fs");
  try { process.stdout.write(JSON.stringify(resumoS4(await recomporS4(fs.readFileSync(process.argv[2], "utf8"))), null, 1) + "\n"); }
  catch (e) { console.error(String(e?.message || e)); process.exit(1); }
}
