// ZEVANORY | P18 — certificação EXTERNA do código publicado da função "p18-leitura-br" (F08).
// A autodeclaração (bundle_sha256 na resposta) não basta. Este verificador compara, fora da função:
//   1) os metadados do Supabase (GET https://api.supabase.com/v1/projects/{ref}/functions/p18-leitura-br):
//      slug, status ACTIVE, verify_jwt=false, entrypoint index.ts, version e ezbr_sha256 registrados;
//   2) o código-fonte efetivamente publicado (supabase functions download p18-leitura-br --project-ref {ref}),
//      que precisa ser BYTE A BYTE (fim de linha normalizado) o arquivo que scripts/p18/edge/build.mjs gera;
//   3) o project_ref esperado (data/p18-leitura-br-endpoint.json).
// Só lê arquivos locais já baixados; não faz rede e não usa credencial. Saída: P18_FUNCAO_PUBLICADA PASS|FAIL; código 0/1.
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { build } from "./build.mjs";

const SLUG = "p18-leitura-br";
const sha = (s) => createHash("sha256").update(s).digest("hex");
export function verifyPublished({ meta, source, projectRef, expectedRef, root = "." }) {
  const fails = [];
  const { out, meta: bm } = build(root);
  if (!/^[a-z0-9]{20}$/.test(String(expectedRef))) fails.push("project_ref_esperado_invalido");
  if (projectRef !== expectedRef) fails.push("projeto_divergente:" + projectRef);
  if (!meta || typeof meta !== "object") fails.push("metadados_ausentes");
  else {
    if (meta.slug !== SLUG) fails.push("slug:" + meta.slug);
    if (meta.status !== "ACTIVE") fails.push("status:" + meta.status);
    if (meta.verify_jwt !== false) fails.push("verify_jwt:" + meta.verify_jwt);
    if (typeof meta.entrypoint_path === "string" && !/(^|\/)index\.ts$/.test(meta.entrypoint_path)) fails.push("entrypoint:" + meta.entrypoint_path);
    if (!Number.isInteger(meta.version) || meta.version < 1) fails.push("versao_invalida");
    if (typeof meta.ezbr_sha256 !== "string" || !/^[0-9a-f]{64}$/.test(meta.ezbr_sha256)) fails.push("ezbr_sha256_ausente");
  }
  const src = typeof source === "string" ? source.replace(/\r\n?/g, "\n") : null;
  if (src === null) fails.push("codigo_publicado_ausente");
  else if (src !== out) fails.push("codigo_publicado_diferente_do_repositorio");
  return { verdict: fails.length ? "FAIL" : "PASS", fails, expected_file_sha256: sha(out), published_file_sha256: src === null ? null : sha(src),
    bundle_sha256: bm.bundle_sha256, version: meta?.version ?? null, ezbr_sha256: meta?.ezbr_sha256 ?? null };
}
async function main(argv) {
  const arg = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null; };
  const rd = (f) => { try { return readFileSync(f, "utf8"); } catch { return null; } };
  let meta = null; try { meta = JSON.parse(rd(arg("--meta")) ?? "null"); } catch { meta = null; }
  let ep = null; try { ep = JSON.parse(rd(arg("--endpoint") ?? "data/p18-leitura-br-endpoint.json") ?? "null"); } catch { ep = null; }
  const r = verifyPublished({ meta, source: rd(arg("--source")), projectRef: arg("--project-ref"), expectedRef: ep?.project_ref ?? null });
  console.log(`P18_FUNCAO_PUBLICADA ${r.verdict} versao=${r.version} ezbr_sha256=${r.ezbr_sha256} arquivo_publicado=${r.published_file_sha256} arquivo_esperado=${r.expected_file_sha256} bundle_sha256=${r.bundle_sha256}${r.fails.length ? " falhas=" + r.fails.join(",") : ""}`);
  return r.verdict === "PASS" ? 0 : 1;
}
if (import.meta.url === pathToFileURL(process.argv[1] || "").href) main(process.argv.slice(2)).then((c) => { process.exitCode = c; }, (e) => { console.error(String(e?.stack || e)); process.exitCode = 2; });
