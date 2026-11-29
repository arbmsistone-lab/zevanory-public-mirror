// P18 ao vivo com o preço lido de São Paulo (scripts/b0/p18-live-br.mjs). Sem rede.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readTextNormalized } from "./helpers/text.mjs";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { loadAllowlist, loadDirectAuthorization, buildReport, PASS, FAIL } from "../scripts/b0/p18-commercial.mjs";
import { applyBrEvidence, decideBrEvidence, fetchBrRead, brEndpointOk, verifierSha256, expectedBundleSha256, BR_MAX_AGE_MS, deadlineStatus, deadlineExitCode, classifyRun, collectHistory, LIVE_JOB_NAME, PROOF_STEP, PRAZO_JOB_NAME, EXPIRY_MS } from "../scripts/b0/p18-live-br.mjs";
import { build } from "../scripts/p18/edge/build.mjs";

const allow = loadAllowlist("."), direct = loadDirectAuthorization(".", allow);
const SHA = createHash("sha256").update(readTextNormalized("scripts/b0/p18-commercial.mjs")).digest("hex");
const NOW = Date.parse("2026-11-27T22:00:00Z");
const REF = "abcdefghijklmnopqrst";
const URL_OK = "https://" + REF + ".supabase.co/functions/v1/p18-leitura-br";
const BUNDLE = build(".").meta.bundle_sha256;
const OPT = { verifierSha: SHA, bundleSha: BUNDLE, projectRef: REF, now: NOW };
const kitOf = (e, over = {}) => ({ slug: e.slug, at: "2026-11-27T21:59:10Z", http: 200, product: e.hotmart_product_id, offer: e.offer, currency: "BRL", currencies_seen: ["BRL"], cash_price: e.price_cash_brl, expected_brl: e.price_cash_brl, structured: "ok", verdict: "PASS", reason: "open_authorized_direct_hotmart", ...over });
const brOk = (over = {}, kitOver = () => ({})) => ({ ok: true, status: 200, edge_region: "sa-east-1", json: { schema: "zevanory.p18.leitura-br.v1", started_at: "2026-11-27T21:59:00Z", region: "sa-east-1", verifier: { verifier_sha256: SHA }, function: { bundle_sha256: BUNDLE, project_ref: REF }, verdict: "PASS",
  kits: direct.products.map((e) => kitOf(e, kitOver(e))), conteudo_pronto: { closed: true } , ...over } });
// Relatório do runner (fora do Brasil): kits abertos com identidade certa, preço não verificado (USD); site e CP ok.
function runnerReport({ kitState = () => "open" } = {}) {
  const results = [];
  for (const p of allow.products) {
    results.push({ source: "live:site_route", slug: p.slug, verdict: PASS, reason: "site_route_paused_as_expected" });
    const e = direct.products.find((x) => x.slug === p.slug);
    if (e) { const st = kitState(p.slug); results.push({ source: "live:checkout", slug: p.slug, authorized_direct: true, state: st, verdict: FAIL, reason: st === "open" ? "authorized_direct_price_unverified" : st === "closed" ? "authorized_direct_open_but_closed" : "product_id_mismatch" }); }
    else results.push({ source: "live:checkout", slug: p.slug, state: "closed", verdict: PASS, reason: "closed_as_expected" });
  }
  return buildReport("live", results, { sales_mode: "globally-blocked", hotmart_channel: false });
}
const reasons = (rep) => rep.results.filter((r) => r.verdict === FAIL).map((r) => [r.slug, r.reason]);
const one = (slug, reason) => direct.products.map((e) => [e.slug, e.slug === slug ? reason : null]).filter((x) => x[1]);

test("P18LB.1: leitura de São Paulo válida (sa-east-1, verificador igual, BRL, 97/97/147/157/247) → live PASS", () => {
  const rep = applyBrEvidence(runnerReport(), brOk(), direct, OPT);
  assert.equal(rep.verdict, PASS, "[P18LB.1] " + JSON.stringify(reasons(rep)));
  assert.equal(rep.results.filter((r) => r.reason === "open_authorized_direct_hotmart").length, 5);
  assert.deepEqual(rep.results.filter((r) => r.br).map((r) => [r.slug, r.br.currency, r.br.cash_price, r.br.edge_region]), direct.products.map((e) => [e.slug, "BRL", e.price_cash_brl, "sa-east-1"]), "[P18LB.1] evidência por kit");
  assert.equal(rep.br_read.verifier_match, true);
});

test("P18LB.2: região incorreta, falta de evidência, USD, preço divergente, verificador diferente, fora do prazo → FAIL", () => {
  const all = (rep, reason) => assert.deepEqual(reasons(rep), direct.products.map((e) => [e.slug, reason]), "[P18LB.2] " + reason);
  all(applyBrEvidence(runnerReport(), { ...brOk(), edge_region: "us-east-1" }, direct, OPT), "leitura_br_regiao_divergente:us-east-1");
  all(applyBrEvidence(runnerReport(), brOk({ region: "us-east-1" }), direct, OPT), "leitura_br_regiao_divergente:us-east-1");
  all(applyBrEvidence(runnerReport(), { ...brOk(), edge_region: null }, direct, OPT), "leitura_br_regiao_divergente:ausente");
  all(applyBrEvidence(runnerReport(), { ok: false, error: "rede:timeout" }, direct, OPT), "authorized_direct_price_unverified:sem_leitura_brasil:rede:timeout");
  all(applyBrEvidence(runnerReport(), null, direct, OPT), "authorized_direct_price_unverified:sem_leitura_brasil");
  all(applyBrEvidence(runnerReport(), brOk({}, () => ({ currency: null, currencies_seen: ["USD"], cash_price: null, verdict: "FAIL", reason: "authorized_direct_price_unverified" })), direct, OPT), "authorized_direct_price_currency:USD");
  all(applyBrEvidence(runnerReport(), brOk({}, () => ({ currency: "USD", currencies_seen: ["USD"] })), direct, OPT), "authorized_direct_price_currency:USD");
  all(applyBrEvidence(runnerReport(), brOk({}, () => ({ cash_price: null, currencies_seen: [] , verdict: "FAIL", reason: "authorized_direct_price_unverified" })), direct, OPT), "authorized_direct_price_unverified:sem_preco_brasil");
  all(applyBrEvidence(runnerReport(), brOk({ verifier: { verifier_sha256: "0".repeat(64) } }), direct, OPT), "leitura_br_verificador_divergente");
  all(applyBrEvidence(runnerReport(), brOk(), direct, { ...OPT, now: NOW + BR_MAX_AGE_MS }), "leitura_br_fora_do_prazo");
  all(applyBrEvidence(runnerReport(), brOk({ kits: [] }), direct, OPT), "authorized_direct_price_unverified:sem_leitura_brasil:kit_ausente");
  const div = applyBrEvidence(runnerReport(), brOk({}, (e) => (e.slug === "lucro-e-caixa" ? { cash_price: "97,00" } : {})), direct, OPT);
  assert.deepEqual(reasons(div), one("lucro-e-caixa", "authorized_direct_price_mismatch:97,00"), "[P18LB.2] preço divergente");
  const off = applyBrEvidence(runnerReport(), brOk({}, (e) => (e.slug === "ia-na-pratica" ? { offer: "outra123" } : {})), direct, OPT);
  assert.deepEqual(reasons(off), one("ia-na-pratica", "authorized_direct_offer_mismatch:8704733/outra123"), "[P18LB.2] oferta divergente");
});

test("P18LB.3: a leitura de São Paulo não salva kit fechado ou com identidade divergente no runner; Conteúdo Pronto e site seguem do runner", () => {
  const rep = applyBrEvidence(runnerReport({ kitState: (s) => (s === "negocio-completo" ? "closed" : s === "ia-na-pratica" ? "mismatch" : "open") }), brOk(), direct, OPT);
  assert.deepEqual(reasons(rep), [["ia-na-pratica", "product_id_mismatch"], ["negocio-completo", "authorized_direct_open_but_closed"]], "[P18LB.3]");
  assert.equal(rep.results.find((r) => r.slug === "conteudo-pronto" && r.source === "live:checkout").reason, "closed_as_expected");
});

test("P18LB.4: chamada só GET, sem cookie, com x-region: sa-east-1, só ao endpoint fixo do Supabase; lê x-sb-edge-region", async () => {
  const calls = [];
  const f = async (u, init) => { calls.push({ u, init }); return { status: 200, headers: { get: (k) => (k === "x-sb-edge-region" ? "sa-east-1" : null) }, text: async () => JSON.stringify({ region: "sa-east-1" }) }; };
  const r = await fetchBrRead(URL_OK, { projectRef: REF, fetchImpl: f });
  assert.deepEqual([r.ok, r.edge_region, r.json.region], [true, "sa-east-1", "sa-east-1"]);
  assert.deepEqual([calls[0].init.method, calls[0].init.credentials, calls[0].init.headers["x-region"], calls[0].init.headers.cookie, calls[0].init.redirect], ["GET", "omit", "sa-east-1", undefined, "error"], "[P18LB.4] forma da chamada");
  for (const bad of ["http://abcdefghijklmnopqrst.supabase.co/functions/v1/p18-leitura-br", "https://abcdefghijklmnopqrst.supabase.co/functions/v1/outra", URL_OK + "?x=1", "https://evil.example/functions/v1/p18-leitura-br", "https://x.supabase.co.evil.example/functions/v1/p18-leitura-br"])
    assert.equal(brEndpointOk(bad, REF), false, "[P18LB.4] endpoint recusado: " + bad);
  assert.deepEqual(await fetchBrRead("https://evil.example/x", { projectRef: REF, fetchImpl: f }), { ok: false, error: "endpoint_invalido" });
  assert.deepEqual(await fetchBrRead("https://zzzzzzzzzzzzzzzzzzzz.supabase.co/functions/v1/p18-leitura-br", { projectRef: REF, fetchImpl: f }), { ok: false, error: "endpoint_invalido" }, "[P18LB.4] host de outro projeto");
  assert.equal((await fetchBrRead(URL_OK, { projectRef: REF, fetchImpl: async () => ({ status: 503, headers: { get: () => null }, text: async () => "" }) })).error, "http_503");
  assert.equal((await fetchBrRead(URL_OK, { projectRef: REF, fetchImpl: async () => { throw new Error("timeout"); } })).error, "rede:timeout");
  assert.equal(verifierSha256(), SHA, "[P18LB.4] sha do verificador local");
});


// ---------------------------------------------------------------- prazo da evidência: matriz adversarial (F01–F05)
const iso = (min) => new Date(NOW - min * 60000).toISOString();
const SHA_A = "a".repeat(40);
const proofStep = (conclusion = "success", min = 30) => ({ name: PROOF_STEP, conclusion, completed_at: min === null ? null : iso(min) });
// Uma tentativa de execução com o job live; minutos = quanto tempo atrás.
function mkRun({ id = 1, attempt = 1, event = "schedule", branch = "gh-pages", min = 32, live = {}, lives = null, extraJobs = [] } = {}) {
  const L = { name: LIVE_JOB_NAME, status: "completed", conclusion: "success", started_at: iso(min - 0.5), completed_at: iso(min - 3),
    steps: [{ name: "Verificação comercial live", conclusion: "success", completed_at: iso(min - 2) }, proofStep("success", min - 2.5), { name: "Relatório", conclusion: "success", completed_at: iso(min - 2.9) }], ...live };
  return { id, run_attempt: attempt, event, head_branch: branch, head_sha: SHA_A, created_at: iso(min), jobs: [...(lives ?? [L]), ...extraJobs] };
}
const SERVER_NOW = new Date(NOW).toISOString().replace(/\.\d{3}Z$/, "Z");
const H = (runs, current = null, attempt) => ({ ok: true, runs, server_now: SERVER_NOW, current_run_id: current,
  current_run_attempt: current === null ? null : attempt ?? (runs.find((r) => r.id === current)?.run_attempt ?? 1) });

test("P18LB.5 (F01): só a conclusão EFETIVA do passo versionado e do job conta; log não decide; job não concluído é provisório", () => {
  assert.equal(classifyRun(mkRun(), NOW).kind, "pass_oficial_brl", "[P18LB.5] referência: job e passo verdes");
  // Log 'válido' não importa: o passo oficial reprovado (ou pulado, ou cancelado) nunca é PASS.
  for (const c of ["failure", "skipped", "cancelled", null]) {
    const r = classifyRun(mkRun({ live: { conclusion: c === "failure" ? "failure" : "success", steps: [{ name: "Verificação comercial live", conclusion: "success" }, proofStep(c, 29)] } }), NOW);
    assert.equal(r.kind, "sem_prova_brl", "[P18LB.5] passo oficial " + c);
  }
  // Passo aprovado com job reprovado depois (falha posterior ao passo oficial).
  const late = classifyRun(mkRun({ live: { conclusion: "failure", steps: [proofStep("success", 29), { name: "Relatório", conclusion: "failure", completed_at: iso(28.9) }] } }), NOW);
  assert.deepEqual([late.kind, late.reason], ["sem_prova_brl", "job_live_failure"], "[P18LB.5] passo aprovado, job reprovado depois");
  // Job cancelado, pulado ou ausente; job duplicado; passo duplicado ou ausente.
  for (const c of ["cancelled", "skipped"]) assert.equal(classifyRun(mkRun({ live: { conclusion: c } }), NOW).kind, "sem_prova_brl", "[P18LB.5] job " + c);
  assert.deepEqual(classifyRun(mkRun({ lives: [] }), NOW).reason, "job_live_ausente", "[P18LB.5] job ausente");
  assert.deepEqual(classifyRun(mkRun({ lives: [mkRun().jobs[0], mkRun().jobs[0]] }), NOW).reason, "job_live_duplicado");
  assert.deepEqual(classifyRun(mkRun({ live: { steps: [proofStep(), proofStep()] } }), NOW).reason, "passo_prova_duplicado");
  assert.deepEqual(classifyRun(mkRun({ live: { steps: [{ name: "P18 prova BRL oficial v0", conclusion: "success", completed_at: iso(30) }] } }), NOW).reason, "passo_prova_ausente", "[P18LB.5] outro nome não conta");
  // Job do live ainda em andamento = provisório: não é PASS e não entra na sequência.
  const prov = mkRun({ id: 9, min: 1, live: { status: "in_progress", conclusion: null } });
  assert.equal(classifyRun(prov, NOW).kind, "provisorio");
  const st = deadlineStatus(H([prov], 9), NOW);
  assert.deepEqual([st.decision, st.reason, st.last_pass_at], ["INDISPONIVEL", "execucao_atual_provisoria", null], "[P18LB.5] execução atual provisória: sem decisão conclusiva");
  // Outra execução provisória (não a atual) não conta nem como PASS nem na sequência.
  const st2 = deadlineStatus(H([mkRun({ id: 8, min: 5 }), prov], 8), NOW);
  assert.deepEqual([st2.decision, st2.consecutive_failures], ["OK", 0], "[P18LB.5] provisória alheia ignorada");
  // Provisória alheia mais recente não interrompe a sequência de falhas nem vira PASS.
  const seq = deadlineStatus(H([mkRun({ id: 11, min: 4, live: { conclusion: "failure" } }), mkRun({ id: 10, min: 5, live: { conclusion: "failure" } }), mkRun({ id: 12, min: 1, live: { status: "in_progress", conclusion: null } }), mkRun({ id: 1, min: 60 })], 11), NOW);
  assert.deepEqual([seq.decision, seq.consecutive_failures], ["ALERTA", 2], "[P18LB.5] provisória não interrompe a sequência");
  // Fora do escopo: PR, outra branch.
  assert.equal(classifyRun(mkRun({ event: "pull_request" }), NOW).kind, "ignorar");
  assert.equal(classifyRun(mkRun({ branch: "feat/x" }), NOW).kind, "ignorar");
});

test("P18LB.6 (F02/F05): histórico indisponível é INDISPONIVEL mesmo com PASS atual; só OK sai 0", () => {
  for (const reason of ["http_503", "historico_incompleto", "resposta_invalida", "sem_token_ou_repo"]) {
    const st = deadlineStatus({ ok: false, reason }, NOW);
    assert.deepEqual([st.decision, st.history_available, st.reason, deadlineExitCode(st)], ["INDISPONIVEL", false, reason, 1], "[P18LB.6] " + reason);
  }
  assert.equal(deadlineStatus(null, NOW).decision, "INDISPONIVEL");
  // Execução atual com PASS, mas ausente do histórico lido → indisponível (não “consertado” pelo PASS atual).
  const st2 = deadlineStatus(H([mkRun({ id: 1 })], 2), NOW);
  assert.deepEqual([st2.decision, st2.reason], ["INDISPONIVEL", "execucao_atual_ausente"], "[P18LB.6] atual ausente");
  // Atual com PASS e histórico disponível → OK, saída 0. Expirado e alerta saem 1.
  const ok = deadlineStatus(H([mkRun({ id: 2, min: 3 })], 2), NOW);
  assert.deepEqual([ok.decision, ok.current.kind, deadlineExitCode(ok)], ["OK", "pass_oficial_brl", 0]);
  const al = deadlineStatus(H([mkRun({ id: 3, min: 3, live: { conclusion: "failure" } }), mkRun({ id: 2, min: 33, live: { conclusion: "failure" } }), mkRun({ id: 1, min: 63 })], 3), NOW);
  assert.deepEqual([al.decision, al.consecutive_failures, deadlineExitCode(al)], ["ALERTA", 2, 1], "[P18LB.6] 2 seguidas = ALERTA, saída 1");
  assert.equal(deadlineExitCode(deadlineStatus(H([]), NOW)), 1, "[P18LB.6] nenhum PASS registrado = EXPIRADO, saída 1");
  assert.equal(deadlineStatus(H([]), NOW).decision, "EXPIRADO");
  assert.equal(deadlineStatus(H([]), NOW).history_available, true, "[P18LB.6] nenhum PASS ≠ indisponível");
});

test("P18LB.7 (F04): validade de 24 h conta da conclusão da prova; limite exato; futuro, data inválida, duplicidade e reexecução", () => {
  const at = (minutesAgo) => mkRun({ id: 1, min: minutesAgo + 2.5, live: { started_at: iso(minutesAgo + 2), completed_at: iso(minutesAgo - 0.1), steps: [proofStep("success", minutesAgo)] } });
  const exact = deadlineStatus(H([at(24 * 60)]), NOW);
  assert.deepEqual([exact.decision, exact.hours_since_pass], ["OK", 24], "[P18LB.7] exatamente 24 h = ainda válido");
  const over = deadlineStatus(H([at(24 * 60 + 1 / 60)]), NOW);
  assert.equal(over.decision, "EXPIRADO", "[P18LB.7] 24 h + 1 s = expirado");
  // Data = conclusão da prova, não a criação da execução (fila longa: criada há 25 h, prova há 23 h).
  const queued = mkRun({ id: 1, min: 25 * 60, live: { started_at: iso(23 * 60 + 1), completed_at: iso(23 * 60 - 1), steps: [proofStep("success", 23 * 60)] } });
  assert.deepEqual([deadlineStatus(H([queued]), NOW).decision, deadlineStatus(H([queued]), NOW).last_pass_at], ["OK", iso(23 * 60)], "[P18LB.7] vale a conclusão da prova");
  // Prova no futuro, sem data, fora da janela do job.
  const fut = mkRun({ live: { steps: [proofStep("success", -0.05)] } });
  assert.deepEqual([classifyRun(fut, NOW).reason, deadlineStatus(H([fut]), NOW).decision], ["prova_no_futuro", "EXPIRADO"], "[P18LB.7] prova 3 s no futuro (sem tolerância)");
  const jobFut = mkRun({ live: { completed_at: iso(-5), steps: [proofStep("success", 10)] } });
  assert.equal(classifyRun(jobFut, NOW).reason, "job_datas_invalidas", "[P18LB.7] job concluído no futuro");
  assert.equal(classifyRun(mkRun({ live: { steps: [proofStep("success", null)] } }), NOW).reason, "prova_sem_data");
  assert.equal(classifyRun(mkRun({ live: { steps: [{ ...proofStep(), completed_at: "ontem" }] } }), NOW).reason, "prova_sem_data", "[P18LB.7] data inválida");
  assert.equal(classifyRun(mkRun({ min: 60, live: { started_at: iso(59), completed_at: iso(58), steps: [proofStep("success", 120)] } }), NOW).reason, "prova_fora_do_job");
  // Duplicidade: o mesmo run duas vezes (ou duas tentativas) no histórico → indisponível.
  assert.equal(deadlineStatus(H([mkRun({ id: 5 }), mkRun({ id: 5 })]), NOW).reason, "run_duplicado");
  assert.equal(deadlineStatus(H([mkRun({ id: 5, attempt: 1 }), mkRun({ id: 5, attempt: 2 })]), NOW).reason, "run_duplicado", "[P18LB.7] duas tentativas do mesmo run");
  // Reexecução: vale só a última tentativa; a tentativa 2 sem prova não herda o PASS da tentativa 1.
  const rerun = mkRun({ id: 7, attempt: 2, min: 10, live: { conclusion: "failure", steps: [proofStep("skipped", 9)] } });
  const st = deadlineStatus(H([rerun], 7), NOW);
  assert.deepEqual([st.decision, st.current.kind, st.current.attempt], ["EXPIRADO", "sem_prova_brl", 2], "[P18LB.7] reexecução não reutiliza prova");
  // Data inválida da execução sem job (sem data utilizável) → indisponível, nunca decisão.
  assert.equal(deadlineStatus(H([{ ...mkRun({ lives: [] }), created_at: "x" }]), NOW).reason, "data_invalida");
});

// API falsa do GitHub: runs paginados e jobs por tentativa.
function fakeApi({ runs, total = runs.length, perPage = 100, jobsOf = (r) => r.jobs.map((j, i) => ({ id: r.id * 100 + i, run_id: r.id, run_attempt: r.run_attempt, head_sha: r.head_sha, ...j })), jobsTotal = null, totalShift = 0 }) {
  const calls = [];
  const f = async (u, init) => {
    calls.push({ u, m: init.method, auth: !!init.headers.authorization });
    const url = new URL(u), page = Number(url.searchParams.get("page")), pp = Number(url.searchParams.get("per_page"));
    const resp = (body) => ({ status: 200, headers: { get: (k) => (k === "date" ? new Date(NOW).toUTCString() : null) }, text: async () => JSON.stringify(body) });
    if (/\/actions\/workflows\/[^/]+\/runs$/.test(url.pathname)) {
      const slice = runs.slice((page - 1) * perPage, page * perPage).map((r) => ({ id: r.id, run_attempt: r.run_attempt, event: r.event, head_branch: r.head_branch, head_sha: r.head_sha, created_at: r.created_at, status: r.status ?? "completed" }));
      return resp({ total_count: total + (page > 1 ? totalShift : 0), workflow_runs: slice });
    }
    const m = url.pathname.match(/\/actions\/runs\/(\d+)\/attempts\/(\d+)\/jobs$/);
    if (m) { const r = runs.find((x) => x.id === Number(m[1])); const js = jobsOf(r, Number(m[2])); return resp({ total_count: jobsTotal ?? js.length, jobs: js.slice((page - 1) * pp, page * pp) }); }
    return { status: 404, text: async () => "{}" };
  };
  f.calls = calls; return f;
}
const many = (n) => Array.from({ length: n }, (_, i) => mkRun({ id: 1000 + i, min: 30 + i * 0.1 }));

test("P18LB.8 (F03): paginação até total_count e validação integral; truncado, inválido ou inconsistente = indisponível", async () => {
  const C = { repo: "o/r", token: "t", now: NOW };
  const full = await collectHistory({ ...C, fetchImpl: fakeApi({ runs: many(150) }) });
  assert.deepEqual([full.ok, full.runs.length], [true, 150], "[P18LB.8] 150 runs em 2 páginas");
  assert.equal(deadlineStatus(full, NOW).decision, "OK");
  const f1 = fakeApi({ runs: many(150) }); await collectHistory({ ...C, fetchImpl: f1 });
  assert.ok(f1.calls.every((c) => c.m === "GET" && c.auth && c.u.startsWith("https://api.github.com/repos/o/r/")), "[P18LB.8] só GET no próprio repositório");
  assert.equal((await collectHistory({ ...C, fetchImpl: fakeApi({ runs: many(130), total: 150 }) })).reason, "historico_incompleto", "[P18LB.8] paginação incompleta");
  assert.equal((await collectHistory({ ...C, fetchImpl: fakeApi({ runs: many(150), totalShift: 1 }) })).reason, "total_mudou", "[P18LB.8] total mudou entre páginas");
  assert.equal((await collectHistory({ ...C, fetchImpl: fakeApi({ runs: many(1200), perPage: 100 }) })).reason, "historico_incompleto", "[P18LB.8] acima do limite de páginas");
  assert.equal((await collectHistory({ ...C, fetchImpl: fakeApi({ runs: [mkRun()], jobsTotal: 5 }) })).reason, "historico_incompleto", "[P18LB.8] jobs truncados");
  assert.equal((await collectHistory({ ...C, fetchImpl: fakeApi({ runs: [{ ...mkRun(), head_sha: "xyz" }] }) })).reason, "run_invalido", "[P18LB.8] run inválido");
  assert.equal((await collectHistory({ ...C, fetchImpl: fakeApi({ runs: [mkRun({ attempt: 2 })], jobsOf: (r) => r.jobs.map((j, i) => ({ id: i, run_id: r.id, run_attempt: 1, head_sha: r.head_sha, ...j })) }) })).reason, "job_invalido", "[P18LB.8] job de outra tentativa (reexecução)");
  assert.equal((await collectHistory({ ...C, fetchImpl: fakeApi({ runs: [mkRun()], jobsOf: (r) => r.jobs.map((j, i) => ({ id: i, run_id: 999, run_attempt: r.run_attempt, head_sha: r.head_sha, ...j })) }) })).reason, "job_invalido", "[P18LB.8] job de outro run");
  assert.equal((await collectHistory({ ...C, fetchImpl: async () => ({ status: 503, text: async () => "" }) })).reason, "http_503", "[P18LB.8] API indisponível");
  assert.equal((await collectHistory({ ...C, fetchImpl: async () => ({ status: 200, headers: { get: (k) => (k === "date" ? new Date(NOW).toUTCString() : null) }, text: async () => "{\"x\":1}" }) })).reason, "resposta_invalida");
  assert.equal((await collectHistory({ ...C, fetchImpl: async () => ({ status: 200, headers: { get: () => null }, text: async () => "{\"total_count\":0,\"workflow_runs\":[]}" }) })).reason, "sem_data_do_github", "[P18LB.8] sem relógio do GitHub = indisponível");
  assert.equal((await collectHistory({ ...C, token: "" })).reason, "sem_token_ou_repo");
  // A execução atual (em andamento) entra; outras em andamento ficam de fora.
  const cur = mkRun({ id: 77, min: 2 }); cur.status = "in_progress";
  const other = mkRun({ id: 78, min: 1 }); other.status = "in_progress";
  const h = await collectHistory({ ...C, currentRunId: 77, fetchImpl: fakeApi({ runs: [other, cur] }) });
  assert.deepEqual(h.runs.map((r) => r.id), [77], "[P18LB.8] só a execução atual em andamento");
});

test("P18LB.9: evidência BRL não apaga falhas comerciais originais; identidade do projeto e do código inteiro da função", () => {
  const base = runnerReport();
  base.results.push({ source: "live:lock", slug: null, verdict: FAIL, reason: "sales_mode_unexpected:enabled" });
  base.results.find((r) => r.source === "live:site_route" && r.slug === "ia-na-pratica").verdict = FAIL;
  base.results.find((r) => r.source === "live:site_route" && r.slug === "ia-na-pratica").reason = "site_route_open_while_locked";
  const ck = base.results.find((r) => r.source === "live:checkout" && r.slug === "vendas-na-pratica"); ck.reason = "hotmart_open_while_locked";
  const cp = base.results.find((r) => r.source === "live:checkout" && r.slug === "conteudo-pronto"); cp.verdict = FAIL; cp.reason = "hotmart_open_while_locked"; cp.state = "open";
  const rep = applyBrEvidence(buildReport("live", base.results, { sales_mode: "enabled", hotmart_channel: false }), brOk(), direct, OPT);
  assert.deepEqual(reasons(rep).sort(), [[null, "sales_mode_unexpected:enabled"], ["conteudo-pronto", "hotmart_open_while_locked"], ["ia-na-pratica", "site_route_open_while_locked"], ["vendas-na-pratica", "hotmart_open_while_locked"]].sort(), "[P18LB.9] falhas originais preservadas");
  assert.equal(rep.verdict, FAIL);
  // Identidade: outro projeto, outro código da função, função sem identidade.
  const all = (r, reason) => assert.deepEqual(reasons(r), direct.products.map((e) => [e.slug, reason]), "[P18LB.9] " + reason);
  all(applyBrEvidence(runnerReport(), brOk({ function: { bundle_sha256: BUNDLE, project_ref: "zzzzzzzzzzzzzzzzzzzz" } }), direct, OPT), "leitura_br_projeto_divergente:zzzzzzzzzzzzzzzzzzzz");
  all(applyBrEvidence(runnerReport(), brOk({ function: { bundle_sha256: "0".repeat(64), project_ref: REF } }), direct, OPT), "leitura_br_funcao_divergente");
  all(applyBrEvidence(runnerReport(), brOk({ function: undefined }), direct, OPT), "leitura_br_funcao_divergente");
  all(applyBrEvidence(runnerReport(), brOk(), direct, { ...OPT, projectRef: null }), "leitura_br_projeto_divergente:" + REF);
  assert.deepEqual([applyBrEvidence(runnerReport(), brOk(), direct, OPT).br_read.bundle_match, applyBrEvidence(runnerReport(), brOk(), direct, OPT).br_read.project_match], [true, true]);
});

test("P18LB.10: workflow — passo de prova com id; job prazo depois do live, com actions: read só nele e saída do node", async () => {
  const wf = readTextNormalized(".github/workflows/p18-commercial-check.yml");
  assert.ok(wf.includes("    name: " + LIVE_JOB_NAME + "\n") && wf.includes("    name: " + PRAZO_JOB_NAME + "\n"), "[P18LB.10] nomes dos jobs");
  assert.ok(wf.includes("      - name: " + PROOF_STEP + "\n        id: prova_brl_oficial\n"), "[P18LB.10] passo de prova com id");
  const prazo = wf.slice(wf.indexOf("\n  prazo:\n"));
  assert.match(prazo, /\n    needs: live\n/); assert.match(prazo, /if: \$\{\{ always\(\) && github\.event_name != 'pull_request' && github\.ref == 'refs\/heads\/gh-pages' \}\}/);
  assert.match(prazo, /\n    permissions:\n      contents: read\n      actions: read/);
  assert.match(prazo, /code=\$\{PIPESTATUS\[0\]\}[\s\S]*exit "\$code"/, "[P18LB.10] saída do node");
  assert.equal((wf.match(/actions:\s*read/g) || []).length, 1, "[P18LB.10] uma única concessão");
  assert.ok(!/P18_COMMERCIAL mode=live verdict=PASS[^\n]*\n[^\n]*cur=PASS/.test(wf) && !wf.includes("--current"), "[P18LB.10] prazo não lê o log para decidir");
  // CLI do prazo sem token: INDISPONIVEL e saída 1 (consequência operacional: job vermelho).
  const { spawnSync } = await import("node:child_process");
  const r = spawnSync(process.execPath, ["scripts/b0/p18-live-br.mjs", "--deadline"], { env: { ...process.env, GH_TOKEN: "", GITHUB_REPOSITORY: "" }, encoding: "utf8" });
  assert.equal(r.status, 1, "[P18LB.10] saída 1");
  assert.match(r.stdout, /P18_PRAZO decisao=INDISPONIVEL historico=indisponivel:sem_token_ou_repo/);
  assert.equal(await expectedBundleSha256("."), BUNDLE, "[P18LB.10] hash esperado do código inteiro da função");
});

test("P18LB.11 (F06/F07): prova v1 não vale como v2; janela de busca cobre execução criada há > 26 h; relógio do GitHub; sem tolerância; tentativa atual", async () => {
  // F06: passo v1 verde (critérios antigos) não é aprovação v2.
  const v1 = mkRun({ live: { steps: [{ name: "P18 prova BRL oficial v1", conclusion: "success", completed_at: iso(29.5) }] } });
  assert.deepEqual([classifyRun(v1, NOW).kind, classifyRun(v1, NOW).reason], ["sem_prova_brl", "passo_prova_ausente"], "[P18LB.11] prova v1 rejeitada");
  assert.equal(deadlineStatus(H([v1]), NOW).decision, "EXPIRADO", "[P18LB.11] só v1 no histórico = expirado");
  assert.equal(PROOF_STEP, "P18 prova BRL oficial v2");
  // F07: execução criada há 27 h, na fila por 4 h, prova há 23 h → válida e dentro da janela de busca.
  const late = mkRun({ id: 3, min: 27 * 60, live: { started_at: iso(23 * 60 + 1), completed_at: iso(23 * 60 - 1), steps: [proofStep("success", 23 * 60)] } });
  assert.deepEqual([deadlineStatus(H([late]), NOW).decision, deadlineStatus(H([late]), NOW).last_pass_at], ["OK", iso(23 * 60)], "[P18LB.11] criada > 26 h, prova < 24 h");
  const calls = [];
  const f = fakeApi({ runs: [late] }); const fx = async (u, init) => { calls.push(u); return f(u, init); };
  const h = await collectHistory({ repo: "o/r", token: "t", now: NOW, fetchImpl: fx });
  assert.equal(h.runs.length, 1, "[P18LB.11] a coleta traz a execução de 27 h");
  const since = new URL(calls[0]).searchParams.get("created");
  assert.equal(since, ">=" + new Date(NOW - 54 * 3600 * 1000).toISOString().slice(0, 19) + "Z", "[P18LB.11] janela = 24 h de validade + 30 h de vida máxima da execução");
  // Prova além de created_at + 30 h: fora da janela da execução.
  const tooLate = mkRun({ id: 4, min: 32 * 60, live: { started_at: iso(32 * 60 - 1), completed_at: iso(60 - 2), steps: [proofStep("success", 60)] } });
  assert.equal(classifyRun(tooLate, NOW).reason, "prova_fora_da_janela_da_execucao");
  // Relógio: decisão pelo Date do GitHub, não pelo runner; relógio ausente ou muito divergente = indisponível.
  const edge = mkRun({ id: 5, min: 24 * 60 + 2.5, live: { started_at: iso(24 * 60 + 2), completed_at: iso(24 * 60 - 0.1), steps: [proofStep("success", 24 * 60)] } });
  assert.equal(deadlineStatus(H([edge]), NOW + 5 * 60000).decision, "OK", "[P18LB.11] runner 5 min adiantado não expira: vale o relógio do GitHub (exatamente 24 h)");
  assert.equal(deadlineStatus({ ...H([edge]), server_now: "x" }, NOW).reason, "relogio_do_github_invalido");
  assert.equal(deadlineStatus(H([edge]), NOW + 11 * 60000).reason, "relogio_do_github_invalido", "[P18LB.11] divergência > 10 min");
  assert.equal(deadlineStatus({ ...H([edge]), server_now: new Date(NOW + 1000).toISOString().replace(/\.\d{3}Z$/, "Z") }, NOW).decision, "EXPIRADO", "[P18LB.11] 24 h + 1 s no relógio do GitHub");
  // Datas do job.
  assert.equal(classifyRun(mkRun({ live: { started_at: iso(40) } }), NOW).reason, "job_datas_invalidas", "[P18LB.11] job iniciado antes da criação");
  assert.equal(classifyRun(mkRun({ live: { started_at: iso(29), completed_at: iso(30) } }), NOW).reason, "job_datas_invalidas", "[P18LB.11] fim antes do início");
  assert.equal(classifyRun(mkRun({ live: { started_at: null } }), NOW).reason, "job_datas_invalidas", "[P18LB.11] sem início");
  // Identidade da tentativa atual.
  const cur = mkRun({ id: 9, attempt: 2, min: 5 });
  assert.equal(deadlineStatus(H([cur], 9, 2), NOW).decision, "OK");
  assert.equal(deadlineStatus(H([cur], 9, 1), NOW).reason, "tentativa_atual_divergente", "[P18LB.11] tentativa atual diferente da lida");
  assert.equal(deadlineStatus({ ...H([cur], 9), current_run_attempt: null }, NOW).reason, "tentativa_atual_divergente");
});
