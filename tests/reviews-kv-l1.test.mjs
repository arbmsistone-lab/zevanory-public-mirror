// L1 Neon (OSFI-005): resumo público de avaliações com cópia GLOBAL no KV. Conta CONSULTAS ao banco (não clientes).
import { test } from "node:test";
import assert from "node:assert/strict";
import { handleReviews, reviewLinks, kvReviewSummary, storeKvReviewSummary, REVIEW_SUMMARY_KV_KEY, REVIEW_SUMMARY_KV_MAX_AGE_S, REVIEW_SUMMARY_CACHE_KEY, REVIEW_SUMMARY_TTL_S } from "../worker/reviews.mjs";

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
// Valor FALSO só para o HMAC dos links de avaliação (secretFor usa RESEND_API_KEY); montado em tempo de execução.
const CHAVE_FALSA = ["teste", "nao", "secreto"].join("-");
const env = (kv) => ({ DATABASE_URL: "x", RESEND_API_KEY: CHAVE_FALSA, ZEVANORY_PRIVATE_ARTIFACTS: kv });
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

function memCache() { const m = new Map(); return { m, match: async (r) => (m.has(r.url) ? new Response(m.get(r.url)) : undefined), put: async (r, res) => { m.set(r.url, await res.text()); }, delete: async (r) => m.delete(r.url) }; }
async function avaliar(e, db, oid, n, cache = noCache) {
  const link = new URL((await reviewLinks(e, oid))[4]); const fd = new FormData(); fd.set("n", String(n));
  return handleReviews(new Request(link.toString(), { method: "POST", body: fd }), e, { sqlFactory: db.factory, cache });
}
test("F01 propagação entre regiões: colo com cópia antiga segue até 1 h (idade real declarada); colo sem cópia vê o KV; KV atrasado declara a idade dele", async () => {
  globalThis.fetch = async () => new Response("{}", { status: 200 });
  const db = fakeDb(), kv = kvMem(), e = env(kv), coloA = memCache(), coloB = memCache();
  for (const oid of OIDS) await avaliar(e, db, oid, 5, coloA);
  await getSummary(e, db, coloB);                          // colo B guarda a cópia com 3 avaliações (média 5)
  await avaliar(e, db, OIDS[0], 2, coloA);                 // atualização de avaliação existente entra pelo colo A
  const novo = { "ZEV-CMB-011": { count: 3, average: 4 } };
  assert.deepEqual((await getSummary(e, db, coloA)).products, novo, "colo da avaliação: na hora");
  const b = await getSummary(e, db, coloB);
  assert.deepEqual(b.products, { "ZEV-CMB-011": { count: 3, average: 5 } }, "colo com cópia anterior: resumo antigo (contrato: até 1 h)");
  assert.ok(b.summary_age_s >= 0 && b.summary_note === "copia_ate_1h_por_regiao");
  assert.deepEqual((await getSummary(e, db, memCache())).products, novo, "colo sem cópia: lê o KV regravado");
  // expiração do colo B: depois de 1 h a cópia local não vale e o KV atual aparece
  const v = JSON.parse(coloB.m.get(REVIEW_SUMMARY_CACHE_KEY)); v.at = new Date(Date.now() - REVIEW_SUMMARY_TTL_S * 1000 - 1).toISOString(); coloB.m.set(REVIEW_SUMMARY_CACHE_KEY, JSON.stringify(v));
  assert.deepEqual((await getSummary(e, db, coloB)).products, novo);
  // KV atrasado (réplica ainda com o valor antigo): devolve o antigo com a idade REAL dele, nunca renovada
  const at = new Date(Date.now() - 30 * 60000).toISOString(); const atrasado = kvMem(); atrasado.m.set(REVIEW_SUMMARY_KV_KEY, JSON.stringify({ v: 1, at, products: { "ZEV-CMB-011": { count: 3, average: 5 } } }));
  const c = memCache(); const r = await getSummary(env(atrasado), fakeDb(), c);
  assert.equal(r.summary_checked_at, at); assert.ok(r.summary_age_s >= 1799);
  assert.equal(JSON.parse(c.m.get(REVIEW_SUMMARY_CACHE_KEY)).at, at, "a cópia local herda o instante real, não o renova");
});
test("F02 falhas na atualização: avaliação gravada e resposta 200 sempre; falha registrada sem dados pessoais; recuperação na leitura seguinte", async () => {
  globalThis.fetch = async () => new Response("{}", { status: 200 });
  const logs = []; const orig = console.error; console.error = (...a) => logs.push(a.join(" "));
  try {
    const cenarios = {
      write: (kv) => { kv.put = async () => { throw new Error("w"); }; },
      write_e_delete: (kv) => { kv.put = async () => { throw new Error("w"); }; kv.delete = async () => { throw new Error("d"); }; },
      kv_fora: (kv) => { kv.get = async () => { throw new Error("g"); }; kv.put = async () => { throw new Error("w"); }; kv.delete = async () => { throw new Error("d"); }; },
    };
    for (const [nome, quebra] of Object.entries(cenarios)) {
      logs.length = 0;
      const db = fakeDb(), kv = kvMem(), e = env(kv);
      for (const oid of OIDS.slice(0, 2)) await avaliar(e, db, oid, 5);
      kv.m.set(REVIEW_SUMMARY_KV_KEY, JSON.stringify({ v: 1, at: new Date(Date.now() - 1000).toISOString(), products: {} }));
      quebra(kv);
      const r = await avaliar(e, db, OIDS[2], 4);
      assert.equal(r.status, 200, nome + ": resposta do cliente inalterada"); assert.equal(db.reviews.get(OIDS[2]).rating, 4, nome + ": avaliação gravada");
      const kvLogs = logs.filter((l) => l.startsWith("reviews_summary_kv_update_failed"));
      assert.ok(kvLogs.length >= 1, nome + ": falha registrada");
      assert.ok(kvLogs.every((l) => !/@|[0-9a-f]{8}-[0-9a-f]{4}/i.test(l)), nome + ": log sem e-mail nem id de pedido");
      if (nome === "write") assert.equal(kv.m.has(REVIEW_SUMMARY_KV_KEY), false, "write falhou, delete funcionou: cópia removida");
      if (nome === "write_e_delete") { assert.ok(kvLogs.some((l) => /"delete"/.test(l))); assert.equal(kv.m.has(REVIEW_SUMMARY_KV_KEY), true, "cópia anterior permanece (declarado: até a validade dela)"); }
    }
    // falha da consulta do resumo: registrada; tenta apagar; cliente recebe 200
    logs.length = 0;
    const db = fakeDb(), kv = kvMem(), e = env(kv); await getSummary(e, db);
    const q = db.factory().query; let quebrar = false;
    const dbq = { ...db, factory: () => ({ query: async (t, p) => { if (quebrar && /group by/.test(t)) throw new Error("x"); return q(t, p); } }) };
    quebrar = true; const r = await avaliar(e, dbq, OIDS[0], 5);
    assert.equal(r.status, 200); assert.ok(logs.some((l) => /summary_query/.test(l))); assert.equal(kv.m.has(REVIEW_SUMMARY_KV_KEY), false);
    // recuperação: KV volta, próxima leitura vai ao banco e regrava
    quebrar = false; await getSummary(e, dbq); assert.ok(kv.m.has(REVIEW_SUMMARY_KV_KEY));
  } finally { console.error = orig; }
});
test("F03 concorrência e ordem: consulta antiga que termina depois NÃO sobrescreve a nova; duas avaliações simultâneas terminam no resumo correto", async () => {
  const kv = kvMem();
  const t1 = Date.now() - 5000, t2 = Date.now() - 1000;
  assert.equal(await storeKvReviewSummary(kv, { "ZEV-CMB-011": { count: 3, average: 4 } }, t2, { onlyIfNewer: true }), true);
  assert.equal(await storeKvReviewSummary(kv, { "ZEV-CMB-011": { count: 3, average: 5 } }, t1, { onlyIfNewer: true }), true);
  const v = JSON.parse(kv.m.get(REVIEW_SUMMARY_KV_KEY)); assert.equal(v.products["ZEV-CMB-011"].average, 4); assert.equal(v.at, new Date(t2).toISOString(), "instante real da consulta mais nova preservado");
  // duas avaliações simultâneas (todas no mesmo pedido-produto): o resumo final contém as 3
  globalThis.fetch = async () => new Response("{}", { status: 200 });
  const db = fakeDb(), kv2 = kvMem(), e = env(kv2);
  await avaliar(e, db, OIDS[0], 5);
  await Promise.all([avaliar(e, db, OIDS[1], 3), avaliar(e, db, OIDS[2], 4)]);
  assert.deepEqual((await getSummary(e, db)).products, { "ZEV-CMB-011": { count: 3, average: 4 } });
  // limite de gravação por chave (KV: ~1 gravação/s por chave): gravação recusada = falha tratada (false), sem exceção
  const lim = kvMem(); let ultima = 0; lim.put = async (k, val) => { const t = Date.now(); if (t - ultima < 1000) throw new Error("429"); ultima = t; lim.m.set(k, val); };
  const r = await Promise.all([1, 2, 3].map((i) => storeKvReviewSummary(lim, {}, Date.now() + i)));
  assert.equal(r.filter(Boolean).length, 1); assert.ok(lim.m.has(REVIEW_SUMMARY_KV_KEY));
});
test("conteúdo da chave: só ids públicos de produto, contagem, média e metadados; abaixo de 3 avaliações, vazio", async () => {
  globalThis.fetch = async () => new Response("{}", { status: 200 });
  const db = fakeDb(), kv = kvMem(), e = env(kv);
  await avaliar(e, db, OIDS[0], 5); await avaliar(e, db, OIDS[1], 5);
  assert.deepEqual(JSON.parse(kv.m.get(REVIEW_SUMMARY_KV_KEY)).products, {}, "2 avaliações: nada publicado");
  await avaliar(e, db, OIDS[2], 4);
  const raw = kv.m.get(REVIEW_SUMMARY_KV_KEY), v = JSON.parse(raw);
  assert.deepEqual(Object.keys(v).sort(), ["at", "products", "v"]);
  for (const [k, r] of Object.entries(v.products)) { assert.match(k, /^ZEV-[A-Z]{2,4}-\d{3}$/); assert.deepEqual(Object.keys(r).sort(), ["average", "count"]); }
  assert.doesNotMatch(raw, /[0-9a-f]{8}-[0-9a-f]{4}-|@|coment/i, "sem pedido, e-mail ou comentário");
});

test("F02 (GET): falha de gravação do KV depois de leitura normal do banco é registrada, sem afetar a resposta", async () => {
  const logs = []; const orig = console.error; console.error = (...a) => logs.push(a.join(" "));
  try {
    const db = fakeDb(), kv = kvMem({ putFails: true });
    const r = await getSummary(env(kv), db);
    assert.equal(r.ok, true); assert.ok(logs.some((l) => /reviews_summary_kv_update_failed/.test(l) && /read_write/.test(l)));
    logs.length = 0; await getSummary({ DATABASE_URL: "x" }, fakeDb()); assert.equal(logs.length, 0, "sem binding: nada a registrar");
  } finally { console.error = orig; }
});
