// P18 — certificação externa do código publicado (scripts/p18/edge/verify-published.mjs). Sem rede.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readTextNormalized } from "./helpers/text.mjs";
import { verifyPublished } from "../scripts/p18/edge/verify-published.mjs";
import { build } from "../scripts/p18/edge/build.mjs";

const REF = "abcdefghijklmnopqrst";
const META = { slug: "p18-leitura-br", status: "ACTIVE", verify_jwt: false, entrypoint_path: "file:///tmp/p18-leitura-br/index.ts", version: 3, ezbr_sha256: "b".repeat(64) };
const SRC = build(".").out;

test("P18FP.1: código publicado idêntico ao gerado + metadados e projeto certos = PASS", () => {
  const r = verifyPublished({ meta: META, source: SRC, projectRef: REF, expectedRef: REF });
  assert.deepEqual([r.verdict, r.fails], ["PASS", []]);
  assert.equal(r.published_file_sha256, r.expected_file_sha256);
  assert.equal(verifyPublished({ meta: META, source: SRC.replace(/\n/g, "\r\n"), projectRef: REF, expectedRef: REF }).verdict, "PASS", "[P18FP.1] CRLF no download");
  assert.equal(readTextNormalized("supabase/functions/p18-leitura-br/index.ts"), SRC, "[P18FP.1] arquivo versionado = gerado");
});

test("P18FP.2: autodeclaração não basta — 1 byte diferente, outro projeto, JWT ligado, inativo, sem metadados ou sem código = FAIL", () => {
  const f = (o) => verifyPublished({ meta: META, source: SRC, projectRef: REF, expectedRef: REF, ...o }).fails;
  // Mesmo bundle_sha256 declarado, mas 1 caractere de regra alterado: tem de reprovar.
    assert.ok(SRC.includes('"only_get"'));
  assert.deepEqual(f({ source: SRC.replace('"only_get"', '"only_gEt"') }), ["codigo_publicado_diferente_do_repositorio"], "[P18FP.2] 1 byte diferente, mesmo bundle_sha256 declarado");
  assert.deepEqual(f({ projectRef: "zzzzzzzzzzzzzzzzzzzz" }), ["projeto_divergente:zzzzzzzzzzzzzzzzzzzz"]);
  assert.deepEqual(f({ meta: { ...META, verify_jwt: true } }), ["verify_jwt:true"]);
  assert.deepEqual(f({ meta: { ...META, status: "REMOVED" } }), ["status:REMOVED"]);
  assert.deepEqual(f({ meta: { ...META, slug: "outra" } }), ["slug:outra"]);
  assert.deepEqual(f({ meta: { ...META, entrypoint_path: "file:///x/main.ts" } }), ["entrypoint:file:///x/main.ts"]);
  assert.deepEqual(f({ meta: { ...META, ezbr_sha256: undefined } }), ["ezbr_sha256_ausente"]);
  assert.deepEqual(f({ meta: null }), ["metadados_ausentes"]);
  assert.deepEqual(f({ source: null }), ["codigo_publicado_ausente"]);
  assert.deepEqual(f({ expectedRef: null, projectRef: null }), ["project_ref_esperado_invalido"]);
});
