import test from "node:test";
import assert from "node:assert/strict";
import { readTextNormalized } from "./helpers/text.mjs";
import { coalescedDbHealth, DB_HEALTH_CACHE_KEY, DB_HEALTH_TTL_ECONOMY_MS } from "../worker/db-health-coalesce.mjs";
import { closedProven } from "../worker/db-economy.mjs";

function memCache() {
  const m = new Map(); let puts = 0;
  return { m, get puts() { return puts; },
    match: async (req) => { const v = m.get(req.url); return v ? new Response(v) : undefined; },
    put: async (req, res) => { puts++; m.set(req.url, await res.text()); } };
}
const ok = { databaseReachable: true, schema: { ready: true, required_tables: 3 }, schemaCheckError: false };
const T0 = Date.parse("2026-12-01T12:00:00Z");

test("economia: resultado saudável é reaproveitado dentro de 50 min, com idade declarada", async () => {
  const cache = memCache(); let calls = 0; const run = async () => { calls++; return ok; };
  const a = await coalescedDbHealth({ run, economy: true, cache, now: T0 });
  assert.equal(a.cached, false); assert.equal(calls, 1); assert.equal(cache.puts, 1);
  const b = await coalescedDbHealth({ run, economy: true, cache, now: T0 + 49 * 60000 });
  assert.equal(b.cached, true); assert.equal(calls, 1); assert.equal(b.checkedAt, new Date(T0).toISOString());
  assert.equal(b.databaseReachable, true); assert.equal(b.schema.ready, true);
});

test("economia: depois de 50 min consulta de novo; cache do futuro ou ilegível é ignorado", async () => {
  const cache = memCache(); let calls = 0; const run = async () => { calls++; return ok; };
  await coalescedDbHealth({ run, economy: true, cache, now: T0 });
  await coalescedDbHealth({ run, economy: true, cache, now: T0 + DB_HEALTH_TTL_ECONOMY_MS });
  assert.equal(calls, 2);
  cache.m.set(DB_HEALTH_CACHE_KEY, JSON.stringify({ v: 1, at: T0 + 3600000, databaseReachable: true, schema: { ready: true } }));
  await coalescedDbHealth({ run, economy: true, cache, now: T0 }); assert.equal(calls, 3, "do futuro");
  cache.m.set(DB_HEALTH_CACHE_KEY, "{lixo"); await coalescedDbHealth({ run, economy: true, cache, now: T0 }); assert.equal(calls, 4, "ilegível");
  cache.m.set(DB_HEALTH_CACHE_KEY, JSON.stringify({ v: 2, at: T0, databaseReachable: true, schema: { ready: true } }));
  await coalescedDbHealth({ run, economy: true, cache, now: T0 + 1000 }); assert.equal(calls, 5, "outra versão");
});

test("falha nunca é reaproveitada: banco fora, esquema incompleto ou erro de catálogo", async () => {
  for (const bad of [{ databaseReachable: false, schema: { ready: false }, schemaCheckError: false }, { databaseReachable: true, schema: { ready: false }, schemaCheckError: false }, { databaseReachable: true, schema: { ready: true }, schemaCheckError: true }]) {
    const cache = memCache(); let calls = 0; const run = async () => { calls++; return bad; };
    await coalescedDbHealth({ run, economy: true, cache, now: T0 });
    const r = await coalescedDbHealth({ run, economy: true, cache, now: T0 + 60000 });
    assert.equal(cache.puts, 0); assert.equal(calls, 2); assert.equal(r.cached, false);
  }
});

test("sem economia (vendas abertas ou prova ausente): sempre ao vivo, nada gravado no cache", async () => {
  for (const economy of [false, undefined, "true", 1]) {
    const cache = memCache(); let calls = 0; const run = async () => { calls++; return ok; };
    await coalescedDbHealth({ run, economy, cache, now: T0 });
    await coalescedDbHealth({ run, economy, cache, now: T0 + 1000 });
    assert.equal(calls, 2); assert.equal(cache.puts, 0);
  }
});

test("cache indisponível ou com erro: consulta ao vivo sem quebrar a sondagem", async () => {
  let calls = 0; const run = async () => { calls++; return ok; };
  const broken = { match: async () => { throw new Error("x"); }, put: async () => { throw new Error("y"); } };
  assert.equal((await coalescedDbHealth({ run, economy: true, cache: broken, now: T0 })).databaseReachable, true);
  assert.equal((await coalescedDbHealth({ run, economy: true, cache: undefined, now: T0 })).cached, false);
  assert.equal(calls, 2);
});

test("prova de vendas fechadas é a mesma do #949 (closedProven)", () => {
  assert.equal(closedProven(JSON.stringify({ enabled: false })), true);
  for (const raw of [null, "{", "[]", JSON.stringify({ enabled: true }), JSON.stringify({ enabled: false, requested: true }), JSON.stringify({ enabled: false, authorized: true })]) assert.equal(closedProven(raw), false, String(raw));
});

test("integração: padrão ao vivo; economia só com ?economia=1 em /api/health; guardado nunca vale como prova atual", () => {
  const rec = readTextNormalized(new URL("../worker/cloudflare-worker.recovered.mjs", import.meta.url));
  assert.match(rec, /coalescedDbHealth\(\{ run: liveCheck, economy: globalThis\.__ZEVANORY_DB_ECONOMY__ === true/);
  assert.equal((rec.match(/database_reachable_now: databaseCheckCached \? null : databaseReachable/g) || []).length, 2, "resposta completa e pública");
  assert.equal((rec.match(/resultado_guardado_nao_prova_disponibilidade_atual/g) || []).length, 2);
  assert.match(rec, /x-zevanory-database-check", "guardado; verificado_em="/);
  const compat = readTextNormalized(new URL("../worker/cloudflare-worker.compat.mjs", import.meta.url));
  assert.match(compat, /if \(url\.pathname === "\/api\/health" && url\.searchParams\.get\("economia"\) === "1"\) \{/);
  assert.match(compat, /globalThis\.__ZEVANORY_DB_ECONOMY__ = closedProven\(rawSwitch\);\s*\} else globalThis\.__ZEVANORY_DB_ECONOMY__ = false;/);
  assert.doesNotMatch(compat, /DB_HEALTH_PATHS/, "status, continuidade e control-plane continuam ao vivo");
});

test("só o snapshot da central (monitor) pede economia; gates de deploy, rotação, vendas e ZEES-16 continuam ao vivo", () => {
  const snap = readTextNormalized(new URL("../scripts/audit/command-center-snapshot.mjs", import.meta.url));
  assert.match(snap, /api\/health\?economia=1/);
  for (const f of ["../scripts/reconcile_zees16_control.mjs", "../scripts/live_sales_green_gate.py", "../scripts/deploy/worker_secret_rotate.py", "../.github/workflows/central-production-deploy.yml", "../scripts/release/post_publication_readback.py"]) {
    assert.doesNotMatch(readTextNormalized(new URL(f, import.meta.url)), /economia=1/, f);
  }
});
