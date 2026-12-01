// S4 v1: gera o SQL de ESTÁGIO no prod-02 a partir das linhas H/T/P recebidas do db-2 (já conferidas pelo s4-recompor).
// O estágio só copia as linhas, sem interpretar, para zevanory_restore_preservado.s4_estagio (schema isolado), em uma
// ou mais execuções (cada uma uma transação, até 1 MB, para o editor do console); a última confere no banco a contagem e o SHA-256 do lote e aborta se não baterem. Reexecutar o mesmo
// estágio é no-op (ON CONFLICT DO NOTHING na chave (lote, ordem); o lote é o SHA-256 do conteúdo inteiro).
// Literais em dollar-quoting com marcador aleatório, conferido ausente do conteúdo; nenhuma string de escape.
const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const sha = async (s) => hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));
export const ESTAGIO_MAX_BYTES_INSTRUCAO = 220000, ESTAGIO_MAX_BYTES_EXECUCAO = 1000000;

export async function gerarEstagio(linhas, { marcador } = {}) {
  if (!Array.isArray(linhas) || !linhas.length) throw new Error("ESTAGIO_SEM_LINHAS");
  const lote = await sha(linhas.join("\n"));
  const tag = "$" + (marcador || "s4e" + hex(crypto.getRandomValues(new Uint8Array(8)))) + "$";
  if (!/^\$[a-z][a-z0-9_]*\$$/.test(tag)) throw new Error("ESTAGIO_MARCADOR_INVALIDO");
  if (linhas.some((l) => l.includes(tag) || l.includes("\r"))) throw new Error("ESTAGIO_MARCADOR_NO_CONTEUDO");
  // INSERTs de até ESTAGIO_MAX_BYTES_INSTRUCAO, agrupados em execuções de até ESTAGIO_MAX_BYTES_EXECUCAO (o editor do
  // console recebe uma execução por vez). Cada execução é uma transação própria e idempotente; só a última confere o lote.
  const inserts = [];
  let vals = [], bytes = 0;
  const fecha = () => { if (vals.length) inserts.push("INSERT INTO zevanory_restore_preservado.s4_estagio (lote, ordem, linha) VALUES\n" + vals.join(",\n") + "\nON CONFLICT (lote, ordem) DO NOTHING;"); vals = []; bytes = 0; };
  linhas.forEach((l, i) => {
    const v = `('${lote}', ${i}, ${tag}${l}${tag})`, b = enc.encode(v).length;
    if (bytes + b > ESTAGIO_MAX_BYTES_INSTRUCAO) fecha();
    vals.push(v); bytes += b;
  });
  fecha();
  const grupos = [[]]; let gb = 0;
  for (const ins of inserts) { const b = enc.encode(ins).length; if (gb + b > ESTAGIO_MAX_BYTES_EXECUCAO && grupos.at(-1).length) { grupos.push([]); gb = 0; } grupos.at(-1).push(ins); gb += b; }
  const execucoes = grupos.map((g, k) => [
    `-- S4 v1 ESTÁGIO no prod-02, execução ${k + 1}/${grupos.length}: copia linhas recebidas do db-2 para o schema isolado. Lote ${lote}.`,
    "SET statement_timeout = '60s'; SET lock_timeout = '2s'; SET idle_in_transaction_session_timeout = '60s'; SET standard_conforming_strings = on;",
    "BEGIN;",
    "CREATE SCHEMA IF NOT EXISTS zevanory_restore_preservado;",
    "CREATE TABLE IF NOT EXISTS zevanory_restore_preservado.s4_estagio (lote text NOT NULL, ordem int NOT NULL, linha text NOT NULL, PRIMARY KEY (lote, ordem));",
    ...g,
    ...(k === grupos.length - 1 ? [`SELECT 'E' AS rec, CASE WHEN count(*) = ${linhas.length} AND encode(sha256(convert_to(string_agg(linha, chr(10) ORDER BY ordem), 'UTF8')), 'hex') = '${lote}' THEN 'ESTAGIO_OK' ELSE ('ERRO_ESTAGIO:' || clock_timestamp())::int::text END AS estagio FROM zevanory_restore_preservado.s4_estagio WHERE lote = '${lote}';`] : []),
    "COMMIT;",
  ].join("\n") + "\n");
  return { lote, linhas: linhas.length, execucoes, sql: execucoes.join("") };
}
// CLI (CI): node s4-estagio.mjs partes.tsv > estagio.sql   (partes.tsv = saída do S4-leitura-db2.sql; a linha G é descartada)
if (import.meta.url === `file://${process.argv[1]}`) {
  const fs = await import("node:fs");
  const { recomporS4 } = await import("./s4-recompor.mjs");
  try {
    const b = await recomporS4(fs.readFileSync(process.argv[2], "utf8"));
    const e = await gerarEstagio(b.linhas_partes);
    process.stdout.write(e.sql); console.error(JSON.stringify({ lote: e.lote, linhas: e.linhas, execucoes: e.execucoes.length }));
  } catch (e) { console.error(String(e?.message || e)); process.exit(1); }
}
