// S3-linhas v2.2: aplica o HMAC-SHA256 FORA do banco (navegador ou CI), com a mesma função nos dois.
// Entrada: saída "bruta" do S3-linhas-por-nome.sql v2.2 (linhas "H|T<TAB>nome<TAB>json"; hashes SHA-256 sem chave).
// Saída: evidência v2.2 (mesmo formato validado por compare.py), só com HMAC. A chave (32 bytes) vive só em memória.
// Antes de transformar, confere a coerência da coleta bruta (contagem, formato, assinatura recalculada), para que
// um defeito do banco não seja "lavado" pelo HMAC.
const HEX64 = /^[0-9a-f]{64}$/;
const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const sha = async (s) => hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));
const cmpC = (a, b) => (a < b ? -1 : a > b ? 1 : 0); // hex minúsculo/ASCII: ordem de código = COLLATE "C"
export const VERSAO_BRUTA = "S3-linhas-v2.2-bruto", VERSAO = "S3-linhas-v2.2";
export async function transformar(texto, chave) {
  if (!(chave instanceof Uint8Array) || chave.length !== 32) throw new Error("CHAVE_INVALIDA");
  const k = await crypto.subtle.importKey("raw", chave, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = async (s) => hex(await crypto.subtle.sign("HMAC", k, enc.encode(s)));
  const linhas = texto.split("\n").filter((l) => l.trim());
  let cab = null; const tabs = [];
  for (const l of linhas) {
    const p = l.split("\t"); if (p.length !== 3) throw new Error("BRUTO_LINHA_INVALIDA");
    const d = JSON.parse(p[2]);
    if (p[0] === "H") { if (cab) throw new Error("BRUTO_CABECALHO_DUPLICADO"); cab = d; }
    else if (p[0] === "T") tabs.push([p[1], d]); else throw new Error("BRUTO_REGISTRO_DESCONHECIDO");
  }
  if (!cab || cab.versao !== VERSAO_BRUTA) throw new Error("BRUTO_VERSAO");
  if (cab.n_tabelas !== tabs.length) throw new Error("BRUTO_INVENTARIO");
  const out = [];
  for (const [nome, t] of tabs) {
    if (!Array.isArray(t.r) || t.r.length !== t.n) throw new Error("BRUTO_CONTAGEM:" + nome);
    for (const e of t.r) if (!HEX64.test(e[1]) || (t.pk === null ? e[0] !== null : !HEX64.test(e[0]))) throw new Error("BRUTO_HASH:" + nome);
    if (await sha(t.r.map((e) => e[1]).sort(cmpC).join("")) !== t.sig) throw new Error("BRUTO_ASSINATURA:" + nome);
    const r = [];
    for (const e of t.r) r.push([e[0] === null ? null : await mac("k:" + e[0]), await mac("h:" + e[1]), e[2]]);
    r.sort((a, b) => cmpC(a[0] ?? "", b[0] ?? "") || cmpC(a[1], b[1]));
    const sig = await sha(r.map((e) => e[1]).sort(cmpC).join(""));
    out.push([nome, JSON.stringify({ ...t, sig, r })]);
  }
  const H = { ...cab, versao: VERSAO, chave_fp: await mac("fp:zevanory-s3-linhas-v2.2"), hmac: "fora_do_banco" };
  return ["H\t\t" + JSON.stringify(H), ...out.map(([n, j]) => "T\t" + n + "\t" + j)].join("\n") + "\n";
}
// CLI (CI): node transformar.mjs bruto.tsv CHAVE_HEX > evidencia.tsv
if (import.meta.url === `file://${process.argv[1]}`) {
  const fs = await import("node:fs");
  const kh = process.argv[3] || "";
  if (!/^[0-9a-f]{64}$/.test(kh)) { console.error("CHAVE_INVALIDA"); process.exit(2); }
  process.stdout.write(await transformar(fs.readFileSync(process.argv[2], "utf8"), Uint8Array.from(kh.match(/../g).map((x) => parseInt(x, 16)))));
}
