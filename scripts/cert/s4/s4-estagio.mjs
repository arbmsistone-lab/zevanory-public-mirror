// S4 v1: gera o SQL de ESTÁGIO no prod-02 a partir das linhas H/T/P recebidas do db-2 (já conferidas pelo s4-recompor).
// O estágio só copia as linhas, sem interpretar, para zevanory_restore_preservado.s4_estagio (schema isolado), em uma
// transação; no fim confere no banco a contagem e o SHA-256 do lote e aborta se não baterem. Reexecutar o mesmo
// estágio é no-op (ON CONFLICT DO NOTHING na chave (lote, ordem); o lote é o SHA-256 do conteúdo inteiro).
// Literais em dollar-quoting com marcador aleatório, conferido ausente do conteúdo; nenhuma string de escape.
const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const sha = async (s) => hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));
export const ESTAGIO_MAX_BYTES_INSTRUCAO = 220000;

export async function gerarEstagio(linhas, { marcador } = {}) {
  if (!Array.isArray(linhas) || !linhas.length) throw new Error("ESTAGIO_SEM_LINHAS");
  const lote = await sha(linhas.join("\n"));
  const tag = "$" + (marcador || "s4e" + hex(crypto.getRandomValues(new Uint8Array(8)))) + "$";
  if (!/^\$[a-z][a-z0-9_]*\$$/.test(tag)) throw new Error("ESTAGIO_MARCADOR_INVALIDO");
  if (linhas.some((l) => l.includes(tag) || l.includes("\r"))) throw new Error("ESTAGIO_MARCADOR_NO_CONTEUDO");
  const out = [
    "-- S4 v1 ESTÁGIO no prod-02: copia as linhas recebidas do db-2 para o schema isolado. Lote " + lote + ".",
    "SET statement_timeout = '60s'; SET lock_timeout = '2s'; SET idle_in_transaction_session_timeout = '60s'; SET standard_conforming_strings = on;",
    "BEGIN;",
    "CREATE SCHEMA IF NOT EXISTS zevanory_restore_preservado;",
    "CREATE TABLE IF NOT EXISTS zevanory_restore_preservado.s4_estagio (lote text NOT NULL, ordem int NOT NULL, linha text NOT NULL, PRIMARY KEY (lote, ordem));",
  ];
  let lote_vals = [], bytes = 0;
  const fecha = () => { if (lote_vals.length) out.push("INSERT INTO zevanory_restore_preservado.s4_estagio (lote, ordem, linha) VALUES\n" + lote_vals.join(",\n") + "\nON CONFLICT (lote, ordem) DO NOTHING;"); lote_vals = []; bytes = 0; };
  linhas.forEach((l, i) => {
    const v = `('${lote}', ${i}, ${tag}${l}${tag})`, b = enc.encode(v).length;
    if (bytes + b > ESTAGIO_MAX_BYTES_INSTRUCAO) fecha();
    lote_vals.push(v); bytes += b;
  });
  fecha();
  out.push(`SELECT 'E' AS rec, CASE WHEN count(*) = ${linhas.length} AND encode(sha256(convert_to(string_agg(linha, chr(10) ORDER BY ordem), 'UTF8')), 'hex') = '${lote}' THEN 'ESTAGIO_OK' ELSE ('ERRO_ESTAGIO:' || clock_timestamp())::int::text END AS estagio FROM zevanory_restore_preservado.s4_estagio WHERE lote = '${lote}';`);
  out.push("COMMIT;");
  return { lote, linhas: linhas.length, instrucoes: out.length, sql: out.join("\n") + "\n" };
}
// CLI (CI): node s4-estagio.mjs partes.tsv > estagio.sql   (partes.tsv = saída do S4-leitura-db2.sql; a linha G é descartada)
if (import.meta.url === `file://${process.argv[1]}`) {
  const fs = await import("node:fs");
  const { recomporS4 } = await import("./s4-recompor.mjs");
  try {
    const b = await recomporS4(fs.readFileSync(process.argv[2], "utf8"));
    const e = await gerarEstagio(b.linhas_partes);
    process.stdout.write(e.sql); console.error(JSON.stringify({ lote: e.lote, linhas: e.linhas, instrucoes: e.instrucoes }));
  } catch (e) { console.error(String(e?.message || e)); process.exit(1); }
}
