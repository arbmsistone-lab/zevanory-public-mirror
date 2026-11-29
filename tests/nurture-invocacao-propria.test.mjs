// Nutrição em invocação própria (/api/internal/nurture/run): prova de orçamento do Workers Free (50 subrequisições
// externas por invocação), idempotência, concorrência e ausência de mensagens duplicadas.
// Banco falso em memória que reproduz as consultas de runLeadNurture; a reserva (update ... where nurture_step=$3
// returning) é atômica como a linha do PostgreSQL. Nenhuma rede real: fetch global substituído e contado.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { readTextNormalized } from "./helpers/text.mjs";
import { runLeadNurture, NURTURE_BATCH, NURTURE_SUBREQUEST_BUDGET, CONSENT_FOLLOWUPS } from "../worker/lead-magnet.mjs";
const CONSENT_VERSION = Object.keys(CONSENT_FOLLOWUPS)[0];

const DAY = 86400000;
function fakeDb(n, { step = 0, ageDays = 10 } = {}) {
  const rows = new Map();
  for (let i = 0; i < n; i++) rows.set(`p${i}@example.com`, { email: `p${i}@example.com`, name: "P" + i, status: "confirmed", consent_version: CONSENT_VERSION, subject_ref: "ref" + i, nurture_step: step, nurture_at: new Date(Date.now() - ageDays * DAY) });
  const calls = { n: 0 };
  const query = async (q, p = []) => {
    calls.n++;
    await new Promise((r) => setImmediate(r)); // intercala execuções concorrentes entre consultas
    if (/^select email, name, nurture_step/.test(q.trim())) {
      const [done, open, limit] = p;
      return [...rows.values()].filter((r) => r.status === "confirmed" && r.nurture_step < done && (r.nurture_step < 2 || open) && r.nurture_at.getTime() < Date.now() - 2 * DAY)
        .sort((a, b) => a.nurture_at - b.nurture_at).slice(0, limit).map((r) => ({ ...r }));
    }
    if (/set nurture_step=\$2, nurture_at=now\(\) where email=\$1 and status='confirmed' and nurture_step=\$3 returning email/.test(q)) {
      const r = rows.get(p[0]);
      if (!r || r.status !== "confirmed" || r.nurture_step !== p[2]) return [];
      r.nurture_step = p[1]; r.nurture_at = new Date(); return [{ email: r.email }];
    }
    if (/set nurture_step=\$2 where email=\$1 and nurture_step=\$3$/.test(q.trim())) { const r = rows.get(p[0]); if (r && r.nurture_step === p[2]) { r.nurture_step = p[1]; r.nurture_at = new Date(Date.now() - 10 * DAY); } return []; }
    if (/with expired as/.test(q)) return [{ expired: 0, held: 0 }];
    return [];
  };
  return { rows, calls, sqlFactory: () => ({ query }) };
}
function fakeNet({ fail = () => false } = {}) {
  const sent = [];
  const kv = new Map();
  const fetchImpl = async (u, init = {}) => {
    sent.push({ url: String(u), key: init.headers?.["Idempotency-Key"] || null, to: init.body ? JSON.parse(init.body).to?.[0] : null });
    if (String(u) === "https://api.resend.com/emails") return fail(sent.length) ? new Response("err", { status: 500 }) : new Response("{}", { status: 200 });
    return new Response("{}", { status: 200 });
  };
  const env = { DATABASE_URL: "postgres://fake", RESEND_API_KEY: "re_test", ZEVANORY_PRIVATE_ARTIFACTS: { get: async (k) => kv.get(k) ?? null, put: async (k, v) => { kv.set(k, String(v)); }, delete: async (k) => { kv.delete(k); } } };
  return { sent, env, fetchImpl, mails: () => sent.filter((x) => x.url === "https://api.resend.com/emails") };
}
async function withFetch(fetchImpl, fn) {
  const orig = globalThis.fetch; globalThis.fetch = fetchImpl;
  try { return await fn(); } finally { globalThis.fetch = orig; }
}

test("N1 orçamento: com 200 leads em dia, cada execução fica no teto medido (45 de 50) e o lote drena sem perder ninguém", async () => {
  const db = fakeDb(200); const net = fakeNet();
  let runs = 0;
  while ([...db.rows.values()].some((r) => r.nurture_step === 0) && runs < 40) {
    const before = db.calls.n, fetchBefore = net.sent.length;
    const out = await withFetch(net.fetchImpl, () => runLeadNurture(net.env, { sqlFactory: db.sqlFactory }));
    const external = (db.calls.n - before) + (net.sent.length - fetchBefore);
    assert.ok(external <= NURTURE_SUBREQUEST_BUDGET, `[N1.1] execução ${runs + 1}: ${external} subrequisições externas (teto ${NURTURE_SUBREQUEST_BUDGET} de 50)`);
    assert.equal(out.subrequests, external, "[N1.1b] o consumo medido pela própria execução bate com o contado");
    assert.ok(out.sent <= NURTURE_BATCH, "[N1.2] lote limitado");
    runs++;
  }
  assert.equal(runs, Math.ceil(200 / NURTURE_BATCH), "[N1.3] 200 leads drenados em ceil(200/lote) execuções");
  assert.equal(net.mails().length, 200, "[N1.4] cada lead recebeu exatamente 1 e-mail do passo 0");
  assert.equal(new Set(net.mails().map((m) => m.to)).size, 200, "[N1.5] sem duplicata por destinatário");
});

test("N2 concorrência: duas invocações simultâneas nunca enviam o mesmo passo ao mesmo lead", async () => {
  const db = fakeDb(30); const net = fakeNet();
  await withFetch(net.fetchImpl, () => Promise.all([runLeadNurture(net.env, { sqlFactory: db.sqlFactory }), runLeadNurture(net.env, { sqlFactory: db.sqlFactory }), runLeadNurture(net.env, { sqlFactory: db.sqlFactory })]));
  const m = net.mails();
  assert.ok(m.length > 0, "[N2.1] houve envio");
  assert.equal(new Set(m.map((x) => x.to)).size, m.length, "[N2.2] nenhum destinatário em dobro");
  assert.equal(new Set(m.map((x) => x.key)).size, m.length, "[N2.3] chaves de idempotência distintas por lead e passo");
  assert.ok(m.every((x) => /^zevanory-lead-ref\d+-s0$/.test(x.key)), "[N2.4] chave = lead + passo (o provedor descarta reenvio com a mesma chave)");
});

test("N3 idempotência: envio que falha libera a reserva e o reenvio usa a MESMA chave; reexecução sem pendência não envia", async () => {
  const db = fakeDb(3); const net = fakeNet({ fail: (i) => i === 1 });
  await withFetch(net.fetchImpl, () => runLeadNurture(net.env, { sqlFactory: db.sqlFactory }));
  const first = net.mails();
  assert.equal(first.length, 3, "[N3.1] 3 tentativas");
  const failedKey = first[0].key;
  assert.equal([...db.rows.values()].filter((r) => r.nurture_step === 0).length, 1, "[N3.2] só o que falhou voltou ao passo 0");
  await withFetch(net.fetchImpl, () => runLeadNurture(net.env, { sqlFactory: db.sqlFactory }));
  const all = net.mails();
  assert.equal(all.length, 4, "[N3.3] só o que falhou é reenviado");
  assert.equal(all[3].key, failedKey, "[N3.4] mesma chave de idempotência no reenvio");
  await withFetch(net.fetchImpl, () => runLeadNurture(net.env, { sqlFactory: db.sqlFactory }));
  assert.equal(net.mails().length, 4, "[N3.5] reexecução imediata não envia nada");
});

test("N4 invocação própria (SELF): só o próprio Worker dispara; token do minuto; fora do ciclo horário; nada externo chama", async () => {
  const { dispatchNurture, handleNurtureSelfRequest, nurtureMinuteToken, NURTURE_SELF_PATH, NURTURE_BEAT_KEY } = await import("../worker/nurture-dispatch.mjs");
  const secret = "s".repeat(40), now = Date.parse("2026-11-29T18:00:30Z"), minute = Math.floor(now / 60000);
  const beats = [];
  const putBeat = async (_kv, k, b) => beats.push([k, b]);
  let runs = 0;
  const run = async () => { runs++; return { ok: true, checked: 2, sent: 1, held: 0 }; };
  const env = { LEAD_PRIVACY_SECRET: secret };
  const req = (headers, method = "POST") => new Request("https://zevanory.api.br" + NURTURE_SELF_PATH, { method, headers });
  const good = { "x-nurture-token": await nurtureMinuteToken(secret, minute), "x-nurture-minute": String(minute) };
  assert.equal((await handleNurtureSelfRequest(req(good, "GET"), env, { run, putBeat, nowMs: now })).status, 405, "[N4.1] só POST");
  assert.equal((await handleNurtureSelfRequest(req({}), env, { run, putBeat, nowMs: now })).status, 401, "[N4.2] sem token");
  assert.equal((await handleNurtureSelfRequest(req({ ...good, "x-nurture-token": "0".repeat(64) }), env, { run, putBeat, nowMs: now })).status, 401, "[N4.3] token errado");
  const old = { "x-nurture-token": await nurtureMinuteToken(secret, minute - 2), "x-nurture-minute": String(minute - 2) };
  assert.equal((await handleNurtureSelfRequest(req(old), env, { run, putBeat, nowMs: now })).status, 401, "[N4.4] token vencido (> 1 minuto)");
  assert.equal((await handleNurtureSelfRequest(req(good), { LEAD_PRIVACY_SECRET: "curto" }, { run, putBeat, nowMs: now })).status, 401, "[N4.5] segredo ausente = recusa");
  assert.equal(runs, 0, "[N4.6] nada rodou sem autenticação");
  const ok = await handleNurtureSelfRequest(req(good), env, { run, putBeat, nowMs: now });
  assert.equal(ok.status, 200, "[N4.7]"); assert.equal(runs, 1);
  assert.deepEqual(beats.map(([k, b]) => [k, b.tasks.nurture, b.source]), [[NURTURE_BEAT_KEY, "ok", "self"]], "[N4.8] batimento próprio");
  // Despacho: usa SELF com o token do minuto; sem SELF ou sem segredo falha registrada, sem rodar inline.
  let seen = null;
  const SELF = { fetch: async (r) => { seen = r; return handleNurtureSelfRequest(r, env, { run, putBeat, nowMs: now }); } };
  const d = await dispatchNurture({ ...env, SELF }, { nowMs: now });
  assert.equal(d.ok, true, "[N4.9]"); assert.equal(d.via, "self"); assert.equal(new URL(seen.url).pathname, NURTURE_SELF_PATH);
  assert.deepEqual(await dispatchNurture(env, { nowMs: now }), { via: "none", ok: false, reason: "self_indisponivel" }, "[N4.10]");
  assert.deepEqual(await dispatchNurture({ SELF }, { nowMs: now }), { via: "none", ok: false, reason: "lead_privacy_secret_ausente" }, "[N4.11]");
  // Fonte: uma única chamada a runLeadNurture (na rota SELF); fora do ciclo horário; nenhum workflow chama a rota.
  const w = readTextNormalized(new URL("../worker/cloudflare-worker.compat.mjs", import.meta.url));
  const hourly = w.slice(w.indexOf("let supportOverdue = false;"), w.indexOf("wrapped.email ="));
  assert.equal((w.match(/runLeadNurture\(/g) || []).length, 1, "[N4.12] uma única chamada");
  assert.doesNotMatch(hourly, /runLeadNurture\(/, "[N4.13] fora do ciclo horário");
  assert.match(hourly, /dispatchNurture\(normalized\)/, "[N4.14] o ciclo horário só despacha");
  assert.ok(w.indexOf("if(p===NURTURE_SELF_PATH)") < w.indexOf("applySalesSwitch(await readSalesSwitch(normalized));"), "[N4.15] rota antes de qualquer outra subrequisição");
  for (const f of readdirSync(new URL("../.github/workflows/", import.meta.url))) assert.doesNotMatch(readTextNormalized(new URL("../.github/workflows/" + f, import.meta.url)), /api\/internal\/nurture/, "[N4.16] nenhum workflow dispara a nutrição: " + f);
});

test("N5 interrupção entre envio e banco: nunca duplica; perda de resposta reenvia com a mesma chave e o provedor deduplica", async () => {
  // Provedor falso com a semântica do Resend: mesma Idempotency-Key = mesma mensagem (não reenvia).
  const delivered = new Map();
  const mkNet = (mode) => {
    const net = fakeNet();
    net.fetchImpl = async (u, init = {}) => {
      if (String(u) !== "https://api.resend.com/emails") return new Response("{}", { status: 200 });
      const key = init.headers["Idempotency-Key"];
      if (!delivered.has(key)) delivered.set(key, JSON.parse(init.body).to[0]);
      if (mode === "resposta_perdida") throw new TypeError("network connection lost"); // entregue, mas a resposta não voltou
      return new Response("{}", { status: 200 });
    };
    return net;
  };
  // (a) Resposta perdida depois da entrega: a reserva é liberada e a próxima execução reenvia com a MESMA chave.
  const db = fakeDb(4);
  const n1 = mkNet("resposta_perdida");
  await withFetch(n1.fetchImpl, () => runLeadNurture(n1.env, { sqlFactory: db.sqlFactory }));
  assert.equal([...db.rows.values()].filter((r) => r.nurture_step === 0).length, 4, "[N5.1] sem confirmação a reserva é liberada");
  const n2 = mkNet("ok");
  await withFetch(n2.fetchImpl, () => runLeadNurture(n2.env, { sqlFactory: db.sqlFactory }));
  assert.equal(delivered.size, 4, "[N5.2] cada lead recebeu 1 mensagem (chave repetida = deduplicada no provedor)");
  assert.equal([...db.rows.values()].filter((r) => r.nurture_step === 1).length, 4, "[N5.3] todos avançaram depois da confirmação");
  // (b) Invocação abortada depois de um envio confirmado (o banco cai no meio do laço): o lead enviado já teve o passo
  // avançado ANTES do envio (reserva), então a execução seguinte nunca o reenvia; os demais seguem normalmente.
  const db2 = fakeDb(3);
  const base = db2.sqlFactory();
  let claims = 0;
  const flaky = () => ({ query: async (q, p) => { if (/returning email/.test(q) && ++claims === 2) throw new Error("banco indisponível: invocação abortada"); return base.query(q, p); } });
  const n3 = fakeNet();
  const aborted = await withFetch(n3.fetchImpl, () => runLeadNurture(n3.env, { sqlFactory: flaky }).then(() => "ok", () => "abortada"));
  assert.equal(aborted, "abortada", "[N5.4] a invocação caiu no meio");
  const first = n3.mails().map((m) => m.to);
  assert.equal(first.length, 1, "[N5.5] um envio antes da queda");
  const n4 = fakeNet();
  await withFetch(n4.fetchImpl, () => runLeadNurture(n4.env, { sqlFactory: db2.sqlFactory }));
  const second = n4.mails().map((m) => m.to);
  assert.ok(!second.includes(first[0]), "[N5.6] o lead já enviado não recebe de novo");
  assert.equal(new Set([...first, ...second]).size, 3, "[N5.7] os 3 leads receberam exatamente 1 mensagem no total");
  assert.equal(first.length + second.length, 3, "[N5.8] nenhuma duplicata");
});

test("N6 consumo medido: mesmo com todo envio falhando (3 por lead) a execução para no teto e adia o restante", async () => {
  const db = fakeDb(40); const net = fakeNet({ fail: () => true });
  const before = db.calls.n;
  const out = await withFetch(net.fetchImpl, () => runLeadNurture(net.env, { sqlFactory: db.sqlFactory }));
  const external = (db.calls.n - before) + net.mails().length;
  assert.ok(external <= NURTURE_SUBREQUEST_BUDGET, "[N6.1] " + external);
  assert.equal(out.subrequests, external, "[N6.2] medido = contado");
  assert.equal(out.sent, 0, "[N6.3]");
  assert.equal([...db.rows.values()].filter((r) => r.nurture_step === 0).length, 40, "[N6.4] nenhum lead perdido: falhas liberam a reserva");
});
