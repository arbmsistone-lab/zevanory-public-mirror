// ZEVANORY | P18 ao vivo com o preço lido de SÃO PAULO. O runner do GitHub recebe a oferta convertida em USD (#1109);
// a prova do preço à vista em BRL vem da Edge Function "p18-leitura-br" (Supabase Free da ZEVANORY), invocada com
// x-region: sa-east-1, que roda AS MESMAS regras deste verificador (o sha256 de scripts/b0/p18-commercial.mjs vem na
// resposta e precisa ser igual ao deste checkout). O resto do live (trava, canal, rotas do site, identidade do produto e
// do produtor, Conteúdo Pronto) continua sendo lido pelo runner, sem mudança.
// Falha fechada, por kit autorizado (nunca PASS sem a leitura de São Paulo válida):
//   sem resposta / HTTP ≠ 200 / não JSON          → authorized_direct_price_unverified:sem_leitura_brasil
//   x-sb-edge-region ou region ≠ sa-east-1         → leitura_br_regiao_divergente:<região>
//   verificador da função ≠ verificador local      → leitura_br_verificador_divergente
//   leitura com mais de 15 min (ou do futuro)       → leitura_br_fora_do_prazo
//   produto ou oferta ≠ decisão                     → authorized_direct_offer_mismatch:<produto>/<oferta>
//   moeda ≠ BRL (inclui USD sem preço à vista)      → authorized_direct_price_currency:<moedas>
//   preço à vista ausente                           → authorized_direct_price_unverified:sem_preco_brasil
//   preço à vista ≠ decidido                        → authorized_direct_price_mismatch:<valor>
// Somente GET, sem cookie, sem segredo; host da função limitado a *.supabase.co e ao caminho fixo.
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";
import { loadAllowlist, loadDirectAuthorization, runLive, buildReport, PASS, FAIL } from "./p18-commercial.mjs";

export const BR_REGION = "sa-east-1";
export const BR_MAX_AGE_MS = 15 * 60 * 1000;
export const BR_PATH = "/functions/v1/p18-leitura-br";
const HERE = dirname(fileURLToPath(import.meta.url));
// Mesmo hash do gerador da função (scripts/p18/edge/build.mjs): fim de linha normalizado para \n (Windows/CRLF).
export const verifierSha256 = (file = join(HERE, "p18-commercial.mjs")) => createHash("sha256").update(readFileSync(file, "utf8").replace(/\r\n?/g, "\n")).digest("hex");

// ---------------------------------------------------------------- prazo da evidência (job próprio, depois do live)
// O job "prazo" roda DEPOIS do job live (needs: live) e lê, pela API do GitHub, o resultado EFETIVO do job live e do
// passo versionado PROOF_STEP — da execução atual e das anteriores. Nada vem do log (F01).
// PASS OFICIAL EM BRL de uma tentativa (run id + run_attempt) = no máximo um job LIVE_JOB_NAME nessa tentativa, com
// status completed e conclusion success (inclui todos os passos depois da prova), e exatamente um passo PROOF_STEP com
// conclusion success e completed_at válido, dentro da janela do job e não no futuro. A data da prova = completed_at
// do passo (F04). Cada run conta só pela sua última tentativa, lida em /attempts/{n}/jobs com run_attempt conferido em
// cada job: uma reexecução não herda a prova de outra tentativa.
// Histórico (F03): runs e jobs paginados até total_count, com cada objeto validado; truncado, inválido, inconsistente
// ou sem a execução atual = INDISPONIVEL, nunca decisão conclusiva (F02: independe do resultado atual).
// Decisão (F05) — código de saída do job prazo: 0 só em OK; ALERTA, EXPIRADO e INDISPONIVEL saem 1 (o job e a
// execução ficam vermelhos; o relatório p18-prazo.json e o resumo do job registram o estado).
export const LIVE_JOB_NAME = "p18-commercial / live (somente GET)";
// v2 (29/11): a prova passou a exigir também a identidade do projeto Supabase e o bundle_sha256 da função inteira.
// Uma prova v1 (critérios antigos) NUNCA é aceita como v2: o nome do passo é comparado por igualdade exata.
export const PROOF_STEP = "P18 prova BRL oficial v2";
export const PRAZO_JOB_NAME = "p18-commercial / prazo da evidência";
export const ALERT_CONSECUTIVE = 2, EXPIRY_MS = 24 * 3600 * 1000;
// F07 — janela de busca × validade. A API filtra por created_at, a validade conta do completed_at da prova. Uma prova
// só pode terminar até RUN_MAX_SPAN_MS depois da criação da execução: fila máxima do GitHub Actions (24 h) + limite
// de execução de job hospedado (6 h; o job live tem timeout-minutes 12). Logo, toda prova ainda válida (≤ 24 h) vem
// de execução criada há no máximo EXPIRY_MS + RUN_MAX_SPAN_MS = 54 h: a busca usa essa janela e a prova que termina
// além de created_at + RUN_MAX_SPAN_MS é rejeitada (fora da janela da execução).
export const RUN_MAX_SPAN_MS = 30 * 3600 * 1000, HISTORY_WINDOW_MS = EXPIRY_MS + RUN_MAX_SPAN_MS;
// Sem tolerância para o futuro: "agora" é o relógio do PRÓPRIO GitHub (cabeçalho Date da resposta da API), o mesmo
// que carimba completed_at; o relógio do runner não entra. Qualquer instante depois de "agora" é inválido.
export const MAX_PAGES = 10, PER_PAGE = 100;
const isoOk = (t) => typeof t === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(t) && Number.isFinite(Date.parse(t));
const SHA40 = /^[0-9a-f]{40}$/;

// Classifica UMA tentativa. kind: pass_oficial_brl | sem_prova_brl | provisorio | ignorar. at = data que vale.
export function classifyRun(run, now = Date.now()) {
  if (!run || run.head_branch !== "gh-pages" || !["schedule", "workflow_dispatch"].includes(run.event)) return { kind: "ignorar", reason: "fora_do_escopo" };
  const lives = (Array.isArray(run.jobs) ? run.jobs : []).filter((j) => j && j.name === LIVE_JOB_NAME);
  const fallbackAt = isoOk(run.created_at) ? run.created_at : null;
  if (lives.length === 0) return { kind: "sem_prova_brl", reason: "job_live_ausente", at: fallbackAt };
  if (lives.length > 1) return { kind: "sem_prova_brl", reason: "job_live_duplicado", at: fallbackAt };
  const job = lives[0];
  if (job.status !== "completed") return { kind: "provisorio", reason: "job_live_nao_concluido", at: fallbackAt };
  // Datas do job: válidas, em ordem, depois da criação da execução e não no futuro (relógio do GitHub).
  const created = Date.parse(run.created_at), js = Date.parse(job.started_at), jc = Date.parse(job.completed_at);
  if (!isoOk(job.started_at) || !isoOk(job.completed_at) || js > jc || js < created || jc > now) return { kind: "sem_prova_brl", reason: "job_datas_invalidas", at: fallbackAt };
  const jobAt = job.completed_at;
  if (job.conclusion !== "success") return { kind: "sem_prova_brl", reason: "job_live_" + String(job.conclusion), at: jobAt };
  const proofs = (Array.isArray(job.steps) ? job.steps : []).filter((st) => st && st.name === PROOF_STEP);
  if (proofs.length !== 1) return { kind: "sem_prova_brl", reason: proofs.length ? "passo_prova_duplicado" : "passo_prova_ausente", at: jobAt };
  const pr = proofs[0];
  if (pr.conclusion !== "success") return { kind: "sem_prova_brl", reason: "passo_prova_" + String(pr.conclusion), at: jobAt };
  if (!isoOk(pr.completed_at)) return { kind: "sem_prova_brl", reason: "prova_sem_data", at: jobAt };
  const t = Date.parse(pr.completed_at);
  if (t > now) return { kind: "sem_prova_brl", reason: "prova_no_futuro", at: jobAt };
  if (t < js || t > jc) return { kind: "sem_prova_brl", reason: "prova_fora_do_job", at: jobAt };
  if (t - created > RUN_MAX_SPAN_MS) return { kind: "sem_prova_brl", reason: "prova_fora_da_janela_da_execucao", at: jobAt };
  return { kind: "pass_oficial_brl", reason: "ok", at: pr.completed_at };
}

// hist = {ok:true, runs:[...], server_now, current_run_id, current_run_attempt} | {ok:false, reason}
// "now" da decisão = hist.server_now (cabeçalho Date do GitHub). runnerNow só serve de sanidade (±10 min).
const UNAVAIL = (reason) => ({ decision: "INDISPONIVEL", history_available: false, reason, consecutive_failures: null, last_pass_at: null, hours_since_pass: null, current: null, now: null });
export function deadlineStatus(hist, runnerNow = Date.now()) {
  if (!hist || hist.ok !== true || !Array.isArray(hist.runs)) return UNAVAIL(hist?.reason || "historico_ausente");
  if (!isoOk(hist.server_now) || Math.abs(Date.parse(hist.server_now) - runnerNow) > 10 * 60 * 1000) return UNAVAIL("relogio_do_github_invalido");
  const now = Date.parse(hist.server_now);
  const seen = new Set();
  for (const r of hist.runs) { if (seen.has(String(r.id))) return UNAVAIL("run_duplicado"); seen.add(String(r.id)); }
  const cls = hist.runs.map((r) => ({ id: r.id, attempt: r.run_attempt, ...classifyRun(r, now) })).filter((c) => c.kind !== "ignorar");
  let current = null;
  if (hist.current_run_id) {
    current = cls.find((c) => c.id === hist.current_run_id) || null;
    if (!current) return UNAVAIL("execucao_atual_ausente");
    if (!Number.isInteger(hist.current_run_attempt) || current.attempt !== hist.current_run_attempt) return UNAVAIL("tentativa_atual_divergente");
    if (current.kind === "provisorio") return UNAVAIL("execucao_atual_provisoria");
  }
  if (cls.some((c) => !c.at)) return UNAVAIL("data_invalida");
  const ordered = cls.filter((c) => c.kind !== "provisorio").sort((x, y) => Date.parse(y.at) - Date.parse(x.at) || y.id - x.id);
  let consecutive = 0;
  for (const c of ordered) { if (c.kind === "pass_oficial_brl") break; consecutive++; }
  const lastPass = ordered.find((c) => c.kind === "pass_oficial_brl") || null;
  const age = lastPass ? now - Date.parse(lastPass.at) : null;
  const valid = lastPass !== null && age >= 0 && age <= EXPIRY_MS;
  const decision = !valid ? "EXPIRADO" : consecutive >= ALERT_CONSECUTIVE ? "ALERTA" : "OK";
  return { decision, history_available: true, reason: null, consecutive_failures: consecutive, last_pass_at: lastPass?.at ?? null,
    hours_since_pass: age === null ? null : Math.round((age / 3600000) * 100) / 100, current: current ? { id: current.id, attempt: current.attempt, kind: current.kind, reason: current.reason } : null, now: hist.server_now };
}
export const deadlineExitCode = (st) => (st && st.decision === "OK" ? 0 : 1);

// API do GitHub, somente GET, só o próprio repositório; paginação até total_count e validação de cada objeto.
export async function collectHistory({ repo, token, fetchImpl = fetch, now = Date.now(), workflow = "p18-commercial-check.yml", currentRunId = null, currentRunAttempt = null } = {}) {
  const bad = (reason) => ({ ok: false, reason });
  if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo) || !token) return bad("sem_token_ou_repo");
  let serverNow = null;
  const api = async (path) => {
    const r = await fetchImpl("https://api.github.com/repos/" + repo + path, { method: "GET", headers: { accept: "application/vnd.github+json", authorization: "Bearer " + token, "x-github-api-version": "2022-11-28" } });
    if (r.status !== 200) throw new Error("http_" + r.status);
    // Relógio do GitHub: o MAIOR cabeçalho Date entre as respostas (a última leitura define "agora").
    const d = Date.parse(typeof r.headers?.get === "function" ? r.headers.get("date") : NaN);
    if (!Number.isFinite(d)) throw new Error("sem_data_do_github");
    if (serverNow === null || d > serverNow) serverNow = d;
    return JSON.parse(await r.text());
  };
  const pages = async (path, key) => {
    const all = []; let total = null;
    for (let page = 1; page <= MAX_PAGES; page++) {
      const j = await api(path + (path.includes("?") ? "&" : "?") + `per_page=${PER_PAGE}&page=${page}`);
      if (!j || !Number.isInteger(j.total_count) || j.total_count < 0 || !Array.isArray(j[key])) throw new Error("resposta_invalida");
      if (total === null) total = j.total_count; else if (j.total_count !== total) throw new Error("total_mudou");
      all.push(...j[key]);
      if (all.length >= total || j[key].length < PER_PAGE) break;
    }
    if (all.length !== total) throw new Error("historico_incompleto");
    return all;
  };
  try {
    const since = new Date(now - HISTORY_WINDOW_MS).toISOString().slice(0, 19) + "Z";
    const runs = await pages(`/actions/workflows/${workflow}/runs?branch=gh-pages&created=%3E%3D${since}`, "workflow_runs");
    const out = [];
    for (const r of runs) {
      if (!r || !Number.isInteger(r.id) || !Number.isInteger(r.run_attempt) || r.run_attempt < 1 || !isoOk(r.created_at) || typeof r.event !== "string" || typeof r.head_branch !== "string" || !SHA40.test(String(r.head_sha)) || typeof r.status !== "string") throw new Error("run_invalido");
      if (r.head_branch !== "gh-pages" || !["schedule", "workflow_dispatch"].includes(r.event)) continue;
      if (r.status !== "completed" && r.id !== currentRunId) continue; // outra execução em andamento: ainda não é histórico
      const jobs = await pages(`/actions/runs/${r.id}/attempts/${r.run_attempt}/jobs`, "jobs");
      for (const j of jobs) {
        if (!j || !Number.isInteger(j.id) || j.run_id !== r.id || j.run_attempt !== r.run_attempt || j.head_sha !== r.head_sha || typeof j.name !== "string" || typeof j.status !== "string" || !Array.isArray(j.steps)) throw new Error("job_invalido");
      }
      out.push({ id: r.id, run_attempt: r.run_attempt, event: r.event, head_branch: r.head_branch, head_sha: r.head_sha, created_at: r.created_at,
        jobs: jobs.map((j) => ({ name: j.name, status: j.status, conclusion: j.conclusion ?? null, started_at: j.started_at ?? null, completed_at: j.completed_at ?? null,
          steps: j.steps.map((st) => ({ name: st.name, conclusion: st.conclusion ?? null, completed_at: st.completed_at ?? null })) })) });
    }
    return { ok: true, runs: out, server_now: new Date(serverNow).toISOString().replace(/\.\d{3}Z$/, "Z"), current_run_id: currentRunId, current_run_attempt: currentRunAttempt };
  } catch (e) { return bad(String(e?.message || e).slice(0, 60)); }
}

// Endpoint = projeto Supabase IDENTIFICADO: data/p18-leitura-br-endpoint.json traz url e project_ref; o host tem de
// ser <project_ref>.supabase.co e a função tem de responder o mesmo project_ref (do runtime) e o bundle_sha256 do
// arquivo que o repositório gera (código inteiro, não só o verificador).
export function brEndpointOk(url, projectRef) {
  try { const u = new URL(url); return /^[a-z0-9]{20}$/.test(String(projectRef)) && u.protocol === "https:" && u.hostname === projectRef + ".supabase.co" && u.pathname === BR_PATH && !u.search && !u.hash && !u.username && !u.password && !u.port; }
  catch { return false; }
}
export async function expectedBundleSha256(root) {
  const { build } = await import("../p18/edge/build.mjs");
  return build(root).meta.bundle_sha256;
}
export async function fetchBrRead(url, { projectRef, fetchImpl = fetch, timeoutMs = 120_000 } = {}) {
  if (!brEndpointOk(url, projectRef)) return { ok: false, error: "endpoint_invalido" };
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), timeoutMs);
  const init = { method: "GET", headers: { accept: "application/json", "x-region": BR_REGION }, credentials: "omit", redirect: "error", cache: "no-store", signal: ctl.signal };
  try {
    const r = await fetchImpl(url, init);
    const edge = typeof r.headers?.get === "function" ? r.headers.get("x-sb-edge-region") : null;
    if (r.status !== 200) return { ok: false, status: r.status, edge_region: edge, error: "http_" + r.status };
    let json; try { json = JSON.parse(await r.text()); } catch { return { ok: false, status: 200, edge_region: edge, error: "nao_json" }; }
    return { ok: true, status: 200, edge_region: edge, json };
  } catch (e) { return { ok: false, error: "rede:" + String(e?.message || e).slice(0, 60) }; }
  finally { clearTimeout(t); }
}
export function decideBrEvidence(br, entry, { verifierSha, bundleSha, projectRef, now = Date.now() } = {}) {
  const F = (reason) => ({ verdict: FAIL, reason });
  if (!br || !br.ok) return F("authorized_direct_price_unverified:sem_leitura_brasil" + (br?.error ? ":" + br.error : ""));
  const j = br.json || {};
  if (br.edge_region !== BR_REGION) return F("leitura_br_regiao_divergente:" + (br.edge_region || "ausente"));
  if (j.region !== BR_REGION) return F("leitura_br_regiao_divergente:" + (j.region || "ausente"));
  if (!verifierSha || j.verifier?.verifier_sha256 !== verifierSha) return F("leitura_br_verificador_divergente");
  if (!bundleSha || j.function?.bundle_sha256 !== bundleSha) return F("leitura_br_funcao_divergente");
  if (!projectRef || j.function?.project_ref !== projectRef) return F("leitura_br_projeto_divergente:" + (j.function?.project_ref || "ausente"));
  const at = Date.parse(j.started_at);
  if (!Number.isFinite(at) || now - at > BR_MAX_AGE_MS || at - now > 60_000) return F("leitura_br_fora_do_prazo");
  const k = (Array.isArray(j.kits) ? j.kits : []).find((x) => x && x.slug === entry.slug);
  if (!k) return F("authorized_direct_price_unverified:sem_leitura_brasil:kit_ausente");
  if (k.product !== entry.hotmart_product_id || k.offer !== entry.offer) return F("authorized_direct_offer_mismatch:" + k.product + "/" + k.offer);
  const seen = Array.isArray(k.currencies_seen) ? k.currencies_seen : [];
  if ((k.currency && k.currency !== "BRL") || seen.some((c) => c !== "BRL")) return F("authorized_direct_price_currency:" + ([...new Set([k.currency, ...seen].filter(Boolean))].join("|") || "ausente"));
  if (!k.cash_price) return F("authorized_direct_price_unverified:sem_preco_brasil");
  if (k.cash_price !== entry.price_cash_brl) return F("authorized_direct_price_mismatch:" + k.cash_price);
  if (k.currency !== "BRL" || k.verdict !== PASS) return F(k.reason || "authorized_direct_price_unverified:sem_preco_brasil");
  return { verdict: PASS, reason: "open_authorized_direct_hotmart" };
}
// Aplica a leitura de São Paulo ao relatório do live: só nos checkouts dos kits autorizados que o runner viu ABERTOS
// com produto e produtor corretos (state open). Fechado, divergente ou ilegível no runner continua reprovando.
// A leitura de São Paulo só SUBSTITUI o motivo de preço do runner (authorized_direct_price_* ou o PASS do estado
// autorizado); qualquer outra falha comercial original do runner é preservada intacta.
const PRICE_REASON = /^(authorized_direct_price_|open_authorized_direct_hotmart$)/;
export function applyBrEvidence(report, br, direct, { verifierSha, bundleSha, projectRef, now = Date.now() } = {}) {
  const results = report.results.map((r) => {
    if (r.source !== "live:checkout" || !r.authorized_direct) return r;
    const entry = direct.products.find((x) => x.slug === r.slug);
    const k = br?.json?.kits?.find?.((x) => x && x.slug === r.slug) || null;
    const evidence = { edge_region: br?.edge_region ?? null, region: br?.json?.region ?? null, started_at: br?.json?.started_at ?? null,
      product: k?.product ?? null, offer: k?.offer ?? null, currency: k?.currency ?? null, currencies_seen: k?.currencies_seen ?? [], cash_price: k?.cash_price ?? null, error: br?.ok ? null : br?.error ?? "sem_resposta" };
    if (r.state !== "open" || !PRICE_REASON.test(String(r.reason))) return { ...r, br: evidence };
    const d = decideBrEvidence(br, entry, { verifierSha, bundleSha, projectRef, now });
    return { ...r, verdict: d.verdict, reason: d.reason, runner_reason: r.reason, br: evidence };
  });
  const { mode, results: _r, counts: _c, verdict: _v, reason: _re, schema: _s, ...extra } = report;
  return buildReport(mode, results, { ...extra, br_read: { endpoint_ok: !!br?.ok, edge_region: br?.edge_region ?? null, started_at: br?.json?.started_at ?? null, verifier_match: br?.json?.verifier?.verifier_sha256 === verifierSha,
    bundle_match: !!bundleSha && br?.json?.function?.bundle_sha256 === bundleSha, project_ref: br?.json?.function?.project_ref ?? null, project_match: !!projectRef && br?.json?.function?.project_ref === projectRef } });
}

async function main(argv) {
  const arg = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
  if (argv.includes("--deadline")) {
    // Job "prazo" (depois do live): resultado efetivo do job live e do passo de prova, desta e das execuções anteriores.
    const runId = Number(process.env.GITHUB_RUN_ID) || null, runAttempt = Number(process.env.GITHUB_RUN_ATTEMPT) || null;
    const hist = await collectHistory({ repo: process.env.GITHUB_REPOSITORY, token: process.env.GH_TOKEN, currentRunId: runId, currentRunAttempt: runAttempt });
    const st = deadlineStatus(hist);
    const out = arg("--out", null);
    if (out) writeFileSync(out, JSON.stringify({ schema: "zevanory.p18.prazo.v2", at: new Date().toISOString(), run_id: runId, run_attempt: runAttempt, proof_step: PROOF_STEP, ...st }, null, 2) + "\n");
    console.log(`P18_PRAZO decisao=${st.decision} historico=${st.history_available ? "disponivel" : "indisponivel:" + st.reason} falhas_seguidas=${st.consecutive_failures ?? "-"} ultimo_pass_oficial_brl=${st.last_pass_at ?? "nenhum"} horas_desde_pass=${st.hours_since_pass ?? "-"} atual=${st.current ? st.current.kind + ":" + st.current.reason : "-"}`);
    if (st.decision === "INDISPONIVEL") console.log(`::error title=P18_HISTORICO_INDISPONIVEL::${st.reason}: prazo não comprovável (falha fechada)`);
    if (st.decision === "ALERTA") console.log(`::error title=P18_ALERTA_SEM_EVIDENCIA::${st.consecutive_failures} execuções oficiais seguidas sem PASS em BRL`);
    if (st.decision === "EXPIRADO") console.log(`::error title=P18_EVIDENCIA_EXPIRADA::nenhum PASS oficial em BRL válido nas últimas 24 h (último: ${st.last_pass_at ?? "nenhum"})`);
    return deadlineExitCode(st);
  }
  const out = arg("--out", null), root = arg("--root", "."), endpointFile = arg("--br-endpoint", "data/p18-leitura-br-endpoint.json");
  const allow = loadAllowlist(root), direct = loadDirectAuthorization(root, allow);
  let ep = null; try { ep = JSON.parse(readFileSync(join(root, endpointFile), "utf8")); } catch { ep = null; }
  const projectRef = ep?.project_ref ?? null;
  const br = ep?.url ? await fetchBrRead(ep.url, { projectRef }) : { ok: false, error: "endpoint_nao_configurado" };
  const bundleSha = await expectedBundleSha256(root);
  let renderCheckout = null;
  if (argv.includes("--browser")) renderCheckout = (await import("./p18-commercial-browser.mjs")).makeBrowserRenderer(allow);
  let base; try { base = await runLive({ allow, direct, renderCheckout }); } finally { await renderCheckout?.close?.(); }
  const report = applyBrEvidence(base, br, direct, { verifierSha: verifierSha256(), bundleSha, projectRef });
  if (out) writeFileSync(out, JSON.stringify(report, null, 2) + "\n");
  console.log(`P18_BR_READ ok=${br.ok} http=${br.status ?? "-"} x-sb-edge-region=${br.edge_region ?? "-"} region=${br.json?.region ?? "-"} started=${br.json?.started_at ?? "-"} project=${report.br_read.project_ref ?? "-"} project_match=${report.br_read.project_match} bundle_match=${report.br_read.bundle_match} verifier_match=${report.br_read.verifier_match}${br.error ? " erro=" + br.error : ""}`);
  for (const r of report.results) console.log(`${r.verdict} ${r.source} ${r.slug ?? "-"} ${r.reason}${r.link ? " " + r.link : ""}`);
  for (const r of report.results) if (r.br) console.log(`P18_BR_EVIDENCE ${r.slug} produto=${r.br.product} oferta=${r.br.offer} moeda=${r.br.currency} moedas_vistas=${(r.br.currencies_seen || []).join(",")} a_vista=${r.br.cash_price} regiao=${r.br.edge_region} lido_em=${r.br.started_at}`);
  console.log(`P18_COMMERCIAL mode=${report.mode} verdict=${report.verdict} total=${report.counts.total} pass=${report.counts.pass} fail=${report.counts.fail} sales_mode=${report.sales_mode} hotmart_channel=${report.hotmart_channel} br=${br.ok ? "ok" : "sem_leitura"}`);
  return report.verdict === PASS ? 0 : 1;
}
if (import.meta.url === pathToFileURL(process.argv[1] || "").href) main(process.argv.slice(2)).then((c) => { process.exitCode = c; }, (e) => { console.error(String(e?.stack || e)); process.exitCode = 2; });
