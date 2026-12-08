// L1 Neon (OSFI-005): resumo público de avaliações com cópia GLOBAL no KV. Conta CONSULTAS ao banco (não clientes).
import { test } from "node:test";
import assert from "node:assert/strict";
import { handleReviews, reviewLinks, kvReviewSummary, REVIEW_SUMMARY_KV_KEY, REVIEW_SUMMARY_KV_MAX_AGE_S } from "../worker/reviews.mjs";

const OIDS = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333"];
function fakeDb() {
  const reviews = new Map(); const counter = { summary: 0 };
  const query = async (text, params = []) => {
    if (/create table/i.test(text)) return [];
    if (/from orders/.test(text)) return OIDS.includes(params[0]) ? [{ order_id: params[0], offer_id: "ZEV-CMB-011", status: "paid", certification_pilot: false }] : [];
    if (/insert into zevanory_reviews/.test(text)) { reviews.set(params[0], { offer_id: params[1], rating: params[2] }); return []; }
    if (/from zevanory_reviews group by/.test(text)) {
      counter.summary++; const by = {};
      for (const r of reviews.values()) (by[r.offer_id] ||= []).push(r.rating);
      return Object.entries(by).map(([offer_id, l]) => ({ offer_id, n: l.length, avg: Math.round(l.reduce((a, b) => a + b, 0) / l.length * 10) / 10 }));
    }
    throw new Error("sql " + text.slice(0, 40));
  };
  return { reviews, counter, factory: () => ({ query }) };
}
function kvMem({ getThrows = false, putFails = false } = {}) {
  const m = new Map();
  return { m, async get(k) { if (getThrows) throw new Error("kv_down"); return m.get(k) ?? null; }, async put(k, v) { if (putFails) throw new Error("kv_put"); m.set(k, v); }, async delete(k) { m.delete(k); } };
}
const noCache = { match: async () => undefined, put: async () => {}, delete: async () => {} };
const env = (kv) => ({ DATABASE_URL: "x", RESEND_API_KEY: "re_test_123456789", ZEVANORY_PRIVATE_ARTIFACTS: kv, ZEVANORY_REVIEW_SECRET: "s".repeat(40) });
const getSummary = (e, db, cache = noCache) => handleReviews(new Request("https://zevanory.api.br/api/reviews/summary"), e, { sqlFactory: db.factory, cache }).then((r) => r.json());

test("KV válido: nenhuma consulta ao banco, idade e origem declaradas, data original preservada", async () => {
  const db = fakeDb(), kv = kvMem(), e = env(kv);
  const a = await getSummary(e, db); assert.equal(db.counter.summary, 1); assert.ok(kv.m.has(REVIEW_SUMMARY_KV_KEY));
  for (let i = 0; i < 20; i++) { const b = await getSummary(e, db); assert.equal(b.summary_note, "copia_kv_ate_24h_regravada_a_cada_avaliacao"); assert.equal(b.summary_checked_at, JSON.parse(kv.m.get(REVIEW_SUMMARY_KV_KEY)).at); }
  assert.equal(db.counter.summary, 1, "20 leituras em outros colos sem cache local: 0 consultas novas");
  assert.deepEqual((await getSummary(e, db)).products, a.products);
});
test("KV vencido, ausente, malformado, inválido ou fora do ar: lê o banco (comportamento anterior)", async () => {
  const old = new Date(Date.now() - (REVIEW_SUMMARY_KV_MAX_AGE_S * 1000 + 1)).toISOString();
  const casos = [
    ["vencido", JSON.stringify({ v: 1, at: old, products: {} })],
    ["futuro", JSON.stringify({ v: 1, at: new Date(Date.now() + 60000).toISOString(), products: {} })],
    ["lixo", "{lixo"], ["versao", JSON.stringify({ v: 2, at: new Date().toISOString(), products: {} })],
    ["contagem<3", JSON.stringify({ v: 1, at: new Date().toISOString(), products: { "ZEV-CMB-011": { count: 2, average: 5 } } })],
    ["media fora", JSON.stringify({ v: 1, at: new Date().toISOString(), products: { "ZEV-CMB-011": { count: 3, average: 9 } } })],
  ];
  for (const [nome, raw] of casos) {
    const db = fakeDb(), kv = kvMem(); kv.m.set(REVIEW_SUMMARY_KV_KEY, raw);
    assert.equal(await kvReviewSummary(kv), null, nome);
    await getSummary(env(kv), db); assert.equal(db.counter.summary, 1, nome + " => banco");
  }
  const db = fakeDb(); const r = await getSummary(env(kvMem({ getThrows: true })), db); assert.equal(r.ok, true); assert.equal(db.counter.summary, 1, "KV fora => banco");
  const db2 = fakeDb(); const r2 = await getSummary(env(kvMem({ putFails: true })), db2); assert.equal(r2.ok, true, "falha ao gravar o KV não derruba a resposta");
  const db3 = fakeDb(); await getSummary({ DATABASE_URL: "x" }, db3); assert.equal(db3.counter.summary, 1, "sem binding => banco");
});
test("avaliação nova regrava o KV na hora; falha ao regravar apaga a cópia (nunca deixa a antiga como atual)", async () => {
  globalThis.fetch = async () => new Response("{}", { status: 200 });
  const db = fakeDb(), kv = kvMem(), e = env(kv);
  await getSummary(e, db); assert.deepEqual(JSON.parse(kv.m.get(REVIEW_SUMMARY_KV_KEY)).products, {});
  for (const oid of OIDS) {
    const link = new URL((await reviewLinks(e, oid))[4]); const fd = new FormData(); fd.set("n", "5");
    assert.equal((await handleReviews(new Request(link.toString(), { method: "POST", body: fd }), e, { sqlFactory: db.factory, cache: noCache })).status, 200);
  }
  const s = await getSummary(e, db); assert.deepEqual(s.products, { "ZEV-CMB-011": { count: 3, average: 5 } }, "3ª avaliação aparece em qualquer colo sem esperar 24 h");
  // regravação falha => cópia apagada
  const kv2 = kvMem(), e2 = env(kv2), db2 = fakeDb(); await getSummary(e2, db2); assert.ok(kv2.m.has(REVIEW_SUMMARY_KV_KEY));
  kv2.put = async () => { throw new Error("kv_put"); };
  const link = new URL((await reviewLinks(e2, OIDS[0]))[4]); const fd = new FormData(); fd.set("n", "4");
  await handleReviews(new Request(link.toString(), { method: "POST", body: fd }), e2, { sqlFactory: db2.factory, cache: noCache });
  assert.equal(kv2.m.has(REVIEW_SUMMARY_KV_KEY), false);
});
test("leituras concorrentes com KV vazio: todas respondem; o banco é consultado e a cópia fica gravada", async () => {
  const db = fakeDb(), kv = kvMem(), e = env(kv);
  const r = await Promise.all(Array.from({ length: 10 }, () => getSummary(e, db)));
  assert.ok(r.every((x) => x.ok === true)); assert.ok(db.counter.summary >= 1 && db.counter.summary <= 10); assert.ok(kv.m.has(REVIEW_SUMMARY_KV_KEY));
  const antes = db.counter.summary; await getSummary(e, db); assert.equal(db.counter.summary, antes, "depois da 1ª gravação, 0 consultas");
});
