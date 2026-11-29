// Nutrição em invocação própria (/api/internal/nurture/run): prova de orçamento do Workers Free (50 subrequisições
// externas por invocação), idempotência, concorrência e ausência de mensagens duplicadas.
// Banco falso em memória que reproduz as consultas de runLeadNurture; a reserva (update ... where nurture_step=$3
// returning) é atômica como a linha do PostgreSQL. Nenhuma rede real: fetch global substituído e contado.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runLeadNurture, NURTURE_BATCH, CONSENT_FOLLOWUPS } from "../worker/lead-magnet.mjs";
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

test("N1 orçamento: com 200 leads em dia, cada execução fica em <= 50 subrequisições externas e o lote drena sem perder ninguém", async () => {
  const db = fakeDb(200); const net = fakeNet();
  let runs = 0;
  while ([...db.rows.values()].some((r) => r.nurture_step === 0) && runs < 40) {
    const before = db.calls.n, fetchBefore = net.sent.length;
    const out = await withFetch(net.fetchImpl, () => runLeadNurture(net.env, { sqlFactory: db.sqlFactory }));
    const external = (db.calls.n - before) + (net.sent.length - fetchBefore);
    assert.ok(external <= 50, `[N1.1] execução ${runs + 1}: ${external} subrequisições externas`);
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

test("N4 invocação: a nutrição só roda na rota própria autenticada; o ciclo horário não a chama e o snapshot a dispara uma vez por hora", () => {
  const w = readFileSync(new URL("../worker/cloudflare-worker.compat.mjs", import.meta.url), "utf8");
  const hourly = w.slice(w.indexOf("let supportOverdue = false;"), w.indexOf("wrapped.email ="));
  assert.equal((w.match(/runLeadNurture\(/g) || []).length, 1, "[N4.1] uma única chamada");
  assert.doesNotMatch(hourly, /runLeadNurture\(/, "[N4.2] fora do ciclo horário");
  const route = w.slice(w.indexOf('if (url.pathname === "/api/internal/nurture/run")'), w.indexOf('if (url.pathname === "/api/internal/voice-eval/run")'));
  assert.match(route, /!== "POST"\) return new Response\(JSON\.stringify\(\{ error: "method_not_allowed" \}\), \{ status: 405/, "[N4.3] só POST");
  assert.match(route, /if \(!verifyOperatorToken\(normalized, request\.headers\.get\("x-backup-token"\)\)\) return .*status: 401/, "[N4.4] token de operador");
  assert.ok(route.indexOf("verifyOperatorToken") < route.indexOf("runLeadNurture"), "[N4.5] autentica antes de rodar");
  const wf = readFileSync(new URL("../.github/workflows/command-center-snapshot.yml", import.meta.url), "utf8");
  assert.equal((wf.match(/api\/internal\/nurture\/run/g) || []).length, 1, "[N4.6] uma chamada por execução do snapshot");
  assert.match(wf, /^concurrency:/m, "[N4.7] o snapshot não roda sobreposto a si mesmo");
});
