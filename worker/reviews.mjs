// Customer ratings (fidelização + prova social honesta).
// * Only paying customers can rate: each link is HMAC-bound to a paid order (D+5 post-sale e-mail).
// * One click picks the score; the comment and the permission to publish it are optional.
// * The sales pages show the average only with 3+ real ratings — never invented social proof.
// * Every rating reaches the control panel (Atendimento) so the owner can act on low scores.

import { alertOwnerNow } from "./owner-alerts.mjs";
import { CUSTOMER_RULE_7D } from "./politica-unica.mjs";
import { createDiag, DIAG_RID_HEADER, ridFrom } from "./diag-stages.mjs";

const CORE = "https://zevanory.api.br";
const SUPPORT_EMAIL = "suporte@zevanory.api.br";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MIN_PUBLIC = 3;
let schemaReady = false;

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const json = (status, body, extra = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "x-content-type-options": "nosniff", ...extra } });
const page = (status, title, body) => new Response(`<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title>
<style>body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#0b1220;color:#e6edf6;margin:0;display:grid;place-items:center;min-height:100vh;padding:16px}main{width:100%;max-width:480px;background:#111a2c;border:1px solid #1f2b44;border-radius:12px;padding:28px}h1{font-size:21px;margin:0 0 12px}p,label{color:#a9b6c9;line-height:1.55}.stars{font-size:34px;letter-spacing:4px;color:#fbbf24}textarea{width:100%;box-sizing:border-box;min-height:110px;border-radius:8px;border:1px solid #2a3a58;background:#0b1220;color:#e6edf6;padding:12px;font:inherit;margin:6px 0 12px}.c{display:flex;gap:10px;align-items:flex-start}.c input{min-width:22px;min-height:22px}button{width:100%;min-height:48px;background:#2dd4a7;color:#04241b;border:0;border-radius:8px;font-weight:700;font-size:16px;cursor:pointer;margin-top:8px}</style></head><body><main><h1>${esc(title)}</h1>${body}<p>Dúvidas: ${SUPPORT_EMAIL}</p></main></body></html>`, { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", "x-frame-options": "DENY", "referrer-policy": "no-referrer" } });

async function hmacHex(secret, value) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return [...new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(String(value))))].map((b) => b.toString(16).padStart(2, "0")).join("");
}
const secretFor = (env) => (env.RESEND_API_KEY ? "zevanory-review-v1:" + env.RESEND_API_KEY : "");

export async function reviewLinks(env, orderId) {
  const secret = secretFor(env);
  if (!secret || !UUID.test(String(orderId))) return [];
  const t = (await hmacHex(secret, String(orderId).toLowerCase())).slice(0, 32);
  return [1, 2, 3, 4, 5].map((n) => `${CORE}/avaliar?o=${String(orderId).toLowerCase()}&n=${n}&t=${t}`);
}

async function validToken(env, orderId, token) {
  const secret = secretFor(env);
  if (!secret || !UUID.test(orderId) || !/^[0-9a-f]{32}$/.test(token)) return false;
  return (await hmacHex(secret, orderId)).slice(0, 32) === token;
}

export async function ensureReviewSchema(sql) {
  if (schemaReady) return;
  await sql.query(`create table if not exists zevanory_reviews (
    order_id uuid primary key, offer_id text not null, rating smallint not null check (rating between 1 and 5),
    comment text, publish_consent boolean not null default false, created_at timestamptz not null default now(), updated_at timestamptz not null default now())`, []);
  schemaReady = true;
}

const mask = (text) => String(text || "").replace(/[^\s@<>()]+@[^\s@<>()]+/g, "***@***").replace(/\+?\d[\d\s().-]{7,}\d/g, "***").slice(0, 1000);

export async function reviewSummary(sql, diag = null) {
  // P19 fase 1: com diag, o DDL idempotente e a consulta são medidos em separado (entrada e saída nos logs).
  const step = (name, fn) => (diag ? diag.stage(name, "db", fn) : fn());
  await step("pg_review_schema", () => ensureReviewSchema(sql));
  const rows = await step("pg_review_summary", () => sql.query(`select offer_id, count(*)::int as n, round(avg(rating)::numeric, 1)::float as avg
      from zevanory_reviews group by offer_id`, []));
  const out = {};
  for (const r of rows) if (Number(r.n) >= MIN_PUBLIC) out[r.offer_id] = { count: Number(r.n), average: Number(r.avg) };
  return out;
}

export const REVIEW_SUMMARY_CACHE_KEY = "https://zevanory-cache.internal/reviews-summary/v1";
export const REVIEW_SUMMARY_TTL_S = 3600;
export async function cachedReviewSummary(cache, now = Date.now()) {
  if (!cache) return null;
  try {
    const hit = await cache.match(new Request(REVIEW_SUMMARY_CACHE_KEY));
    if (!hit) return null;
    const v = await hit.json();
    const age = now - Date.parse(v?.at);
    if (v?.v !== 1 || !v.products || typeof v.products !== "object" || Array.isArray(v.products) || !(age >= 0 && age < REVIEW_SUMMARY_TTL_S * 1000)) return null;
    return { products: v.products, at: v.at };
  } catch { return null; }
}
export async function storeReviewSummary(cache, products, now = Date.now()) {
  if (!cache) return;
  try { await cache.put(new Request(REVIEW_SUMMARY_CACHE_KEY), new Response(JSON.stringify({ v: 1, at: new Date(now).toISOString(), products }), { headers: { "content-type": "application/json", "cache-control": `max-age=${REVIEW_SUMMARY_TTL_S}` } })); } catch {}
}
// L1 Neon (OSFI-005/006, 08/12): o resumo PÚBLICO também fica numa cópia GLOBAL no KV, além do Cache API por colo.
// Evidência: 84% dos despertares do Neon de 06–07/12 começaram 0–30 s depois de uma execução do monitor P18 (que abre as
// páginas de produto a cada 5 min; cada página chama este resumo) e a cópia por colo vence em 1 h em cada colo do runner.
// Contrato de PROPAGAÇÃO (não é instantâneo): uma avaliação nova aparece (a) no colo onde entrou, na hora; (b) nos colos
// sem cópia local, depois da propagação do KV (eventual; ~60 s pela documentação da Cloudflare); (c) nos colos com cópia
// local, em até 1 h (mesmo contrato do #1123, idade declarada); mais até 10 min no cache em memória do Worker de vendas
// e até 10 min em caches HTTP (max-age da resposta). Expectativa em condições normais: ~1 h 21 min (NÃO é limite
// garantido: o KV é eventualmente consistente). Os 24 h são a validade da cópia no KV; os caches seguintes somam à idade
// efetiva do selo exibido. `onlyIfNewer` reduz sobrescritas fora de ordem, mas não é atômico (risco residual só do selo).
// A regravação após uma avaliação faz UMA consulta de agregação a mais, com o banco já acordado pelo INSERT. Se a regravação do KV falhar (e a
// exclusão também), a cópia anterior pode seguir até o fim da validade dela (REVIEW_SUMMARY_KV_MAX_AGE_S = 24 h, contada
// da consulta real): a falha é registrada (log sanitizado `reviews_summary_kv_update_failed`), a avaliação do cliente
// continua gravada e a resposta dele não muda. Vencida, ausente, malformada ou KV fora => lê o banco (comportamento
// anterior). Ordem: cada cópia carrega o instante da consulta real (`at`, tirado ANTES da consulta); uma leitura do banco
// só grava se não houver no KV cópia válida mais nova (uma consulta antiga que termina depois não sobrescreve a nova).
// A chave guarda SÓ: offer_id público -> {count, average} e {v, at}. Nada aqui é prova de saúde, decisão comercial,
// entrega ou pagamento (só o selo "★ média · N avaliações", com N >= 3).
export const REVIEW_SUMMARY_KV_KEY = "reviews:summary:v1";
export const REVIEW_SUMMARY_KV_MAX_AGE_S = 24 * 3600;
export async function kvReviewSummary(kv, now = Date.now()) {
  if (!kv || typeof kv.get !== "function") return null;
  try {
    const raw = await kv.get(REVIEW_SUMMARY_KV_KEY);
    if (raw == null) return null;
    const v = JSON.parse(String(raw));
    const at = Date.parse(v?.at), age = now - at;
    if (v?.v !== 1 || !Number.isFinite(at) || !v.products || typeof v.products !== "object" || Array.isArray(v.products) || !(age >= 0 && age < REVIEW_SUMMARY_KV_MAX_AGE_S * 1000)) return null;
    for (const r of Object.values(v.products)) if (!r || !Number.isInteger(r.count) || r.count < MIN_PUBLIC || !(Number(r.average) >= 1 && Number(r.average) <= 5)) return null;
    return { products: v.products, at: v.at };
  } catch { return null; }
}
export async function storeKvReviewSummary(kv, products, now = Date.now(), { onlyIfNewer = false } = {}) {
  if (!kv || typeof kv.put !== "function") return false;
  try {
    if (onlyIfNewer) { const cur = await kvReviewSummary(kv); if (cur && Date.parse(cur.at) > now) return true; }  // já há cópia mais nova: nada a fazer
    await kv.put(REVIEW_SUMMARY_KV_KEY, JSON.stringify({ v: 1, at: new Date(now).toISOString(), products }), { expirationTtl: REVIEW_SUMMARY_KV_MAX_AGE_S + 3600 });
    return true;
  } catch { return false; }
}
const logKvFailure = (stage) => { try { console.error("reviews_summary_kv_update_failed", JSON.stringify({ stage })); } catch {} };
export async function handleReviews(request, env, { sqlFactory, cache = globalThis.caches?.default } = {}) {
  const url = new URL(request.url);
  if (url.pathname !== "/avaliar" && url.pathname !== "/api/reviews/summary") return null;
  // P0 cota Neon (01/12): ≈86 leituras/h do resumo (páginas do site de vendas) mantinham o banco acordado.
  // O resumo é PÚBLICO e só muda quando um cliente avalia. Cópia de até 1 h no Cache API, lida ANTES de criar qualquer
  // cliente do banco (a leitura da cópia não abre conexão). A invalidação do Cache API é por colo: POST /avaliar apaga
  // a cópia do colo onde a avaliação entrou; nos demais colos a cópia vence em até 1 h (declarado na resposta pela
  // idade). Não é prova de disponibilidade de nada.
  if (url.pathname === "/api/reviews/summary" && request.method === "GET") {
    const cached = await cachedReviewSummary(cache);
    if (cached) {
      const age = Math.max(0, Math.round((Date.now() - Date.parse(cached.at)) / 1000));
      return json(200, { ok: true, minimum: MIN_PUBLIC, products: cached.products, summary_checked_at: cached.at, summary_age_s: age, summary_cached: true, summary_note: "copia_ate_1h_por_regiao" }, { "cache-control": "public, max-age=600", "x-zevanory-cache": "hit" });
    }
  }
  if (url.pathname === "/api/reviews/summary" && request.method === "GET") {
    const stored = await kvReviewSummary(env.ZEVANORY_PRIVATE_ARTIFACTS);
    if (stored) {
      const age = Math.max(0, Math.round((Date.now() - Date.parse(stored.at)) / 1000));
      await storeReviewSummary(cache, stored.products, Date.parse(stored.at));
      return json(200, { ok: true, minimum: MIN_PUBLIC, products: stored.products, summary_checked_at: stored.at, summary_age_s: age, summary_cached: true, summary_note: "copia_kv_ate_24h_regravada_a_cada_avaliacao" }, { "cache-control": "public, max-age=300" });
    }
  }
  if (!sqlFactory || !env.DATABASE_URL) return json(503, { ok: false });
  const sql = sqlFactory(env.DATABASE_URL);

  if (url.pathname === "/api/reviews/summary") {
    if (request.method !== "GET") return json(405, { ok: false });
    const diag = createDiag("/api/reviews/summary", { rid: ridFrom(request) });
    try { const t0 = Date.now(); const products = await reviewSummary(sql, diag); await storeReviewSummary(cache, products, t0); if (env.ZEVANORY_PRIVATE_ARTIFACTS && !(await storeKvReviewSummary(env.ZEVANORY_PRIVATE_ARTIFACTS, products, t0, { onlyIfNewer: true }))) logKvFailure("read_write"); return json(200, { ok: true, minimum: MIN_PUBLIC, products, summary_checked_at: new Date().toISOString(), summary_age_s: 0, summary_cached: false }, { "cache-control": "public, max-age=600", "server-timing": diag.serverTiming(), [DIAG_RID_HEADER]: diag.rid }); }
    catch { return json(200, { ok: true, minimum: MIN_PUBLIC, products: {} }, { "cache-control": "no-store", "server-timing": diag.serverTiming(), [DIAG_RID_HEADER]: diag.rid }); }
  }

  const orderId = String(url.searchParams.get("o") || "").toLowerCase();
  const token = String(url.searchParams.get("t") || "");
  const preset = Math.min(5, Math.max(1, Number(url.searchParams.get("n")) || 5));
  if (!(await validToken(env, orderId, token))) return page(400, "Link inválido", "<p>Use o link do e-mail de acompanhamento da sua compra.</p>");
  const order = (await sql.query("select order_id, offer_id, status, certification_pilot from orders where order_id=$1 limit 1", [orderId]))[0];
  if (!order || !["paid", "refunded", "partially_refunded"].includes(String(order.status))) return page(400, "Pedido não encontrado", "<p>Escreva para o suporte se precisar de ajuda.</p>");

  if (request.method === "GET" || request.method === "HEAD") {
    return page(200, "Sua avaliação", `<p class="stars" aria-label="${preset} de 5">${"★".repeat(preset)}${"☆".repeat(5 - preset)}</p><form method="post"><input type="hidden" name="n" value="${preset}"><label for="c">Quer contar o que funcionou ou o que faltou? (opcional)</label><textarea id="c" name="comentario" maxlength="800"></textarea><label class="c"><input type="checkbox" name="publicar" value="sim"> Autorizo a ZEVANORY a publicar meu comentário com o meu primeiro nome.</label><button type="submit">Enviar avaliação</button></form>`);
  }
  if (request.method !== "POST") return json(405, { ok: false });
  let form; try { form = await request.formData(); } catch { form = new FormData(); }
  const rating = Math.min(5, Math.max(1, Number(form.get("n")) || preset));
  const comment = String(form.get("comentario") || "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 800);
  const consent = String(form.get("publicar") || "") === "sim";
  await ensureReviewSchema(sql);
  await sql.query(`insert into zevanory_reviews (order_id, offer_id, rating, comment, publish_consent) values ($1::uuid, $2, $3, $4, $5)
      on conflict (order_id) do update set rating = excluded.rating, comment = excluded.comment, publish_consent = excluded.publish_consent, updated_at = now()`,
    [orderId, String(order.offer_id || ""), rating, comment || null, consent]);
  try { await cache?.delete?.(new Request(REVIEW_SUMMARY_CACHE_KEY)); } catch {}
  // L1: a avaliação nova regrava a cópia GLOBAL (o banco já está acordado pelo INSERT; nenhuma consulta extra fora dele).
  // Falha ao regravar => tenta apagar; falha também ao apagar => registra e a cópia anterior segue até a validade dela.
  // Nada disso muda a resposta do cliente: a avaliação já está gravada.
  {
    const kv = env.ZEVANORY_PRIVATE_ARTIFACTS;
    let fresh = null, t0 = Date.now();
    try { fresh = await reviewSummary(sql); } catch { logKvFailure("summary_query"); }
    if (!(fresh && await storeKvReviewSummary(kv, fresh, t0, { onlyIfNewer: true }))) {
      if (fresh) logKvFailure("write");
      let apagou = false;
      try { if (kv && typeof kv.delete === "function") { await kv.delete(REVIEW_SUMMARY_KV_KEY); apagou = true; } } catch {}
      if (!apagou) logKvFailure("delete");
    }
  }
  try {
    await env.ZEVANORY_PRIVATE_ARTIFACTS?.put?.(`zpc-activity:v1:support:${Date.now()}:review-${orderId.slice(0, 8)}`, JSON.stringify({
      title: `Avaliação ${rating}/5 · ${String(order.offer_id || "")}${rating <= 3 ? " · ATENÇÃO" : ""}`,
      detail: (comment ? `Comentário: ${mask(comment)}` : "Sem comentário.") + (consent ? "\n\nCliente autorizou publicar com o primeiro nome." : ""),
      status: rating <= 3 ? "open" : "resolved", channel: "email", product: String(order.offer_id || ""),
      sourceKey: `review:${orderId}`, evidence: [`order:${orderId.slice(0, 8)}`, `rating:${rating}`, `publish_consent:${consent}`, new Date().toISOString()],
    }), { expirationTtl: 30 * 24 * 3600 });
  } catch {}
  if (rating <= 3) await alertOwnerNow(env, { category: "complaint", channel: "Avaliação", contact: orderId, excerpt: comment || `nota ${rating}/5 sem comentário`, reason: `nota ${rating}/5 no ${String(order.offer_id || "")} (pedido ${orderId.slice(0, 8)})` }).catch(() => null);
  return page(200, "Obrigado pela avaliação!", rating <= 3
    ? `<p>Sentimos que não atendeu como esperado. Nossa equipe vai entrar em contato pelo e-mail da compra para ajudar. Lembre: você pode desistir em ${esc(CUSTOMER_RULE_7D)}, com devolução integral, em <a href="https://zevanory.api.br/pedir-reembolso">zevanory.api.br/pedir-reembolso</a>.</p>`
    : "<p>Sua nota ajuda outros empreendedores a decidir e nos ajuda a melhorar o material.</p>");
}
