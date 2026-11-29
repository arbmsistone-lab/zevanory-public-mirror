// Estratégia comercial C1 (decisão do proprietário, 29/11/2026, "ORDEM MESTRE DE EXECUÇÃO — RODADA 2", item 4):
// com a vitrine do site e o checkout próprio FECHADOS, a divulgação automática leva SÓ aos links diretos da Hotmart
// dos kits listados na autorização comercial canônica (data/p18-hotmart-direct-authorization.json: decisão de 25/11,
// reafirmada em 27/11 e confirmada em 29/11 — F09).
//
// Fonte única: o MESMO arquivo que o verificador oficial da P18 confere em todo PR e ao vivo. Este módulo repete as
// regras de forma do verificador (schema, escopo, lista fechada data/p18-commercial-allowlist.json) para poder rodar no
// Worker, e o teste tests/hotmart-direct.test.mjs garante que os dois aceitam e recusam os mesmos arquivos.
// Falha em qualquer regra => nenhum link direto (fail-closed): a divulgação volta ao comportamento de vendas fechadas.
import AUTH from "../data/p18-hotmart-direct-authorization.json" with { type: "json" };
import ALLOW from "../data/p18-commercial-allowlist.json" with { type: "json" };

export const DIRECT_SCHEMA = "zevanory.p18.hotmart-direct-authorization.v1";
export const DIRECT_SCOPE = "site_locked_direct_hotmart_links";
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

// Devolve a lista validada [{slug, product_id, checkout_code, offer, price_cash_brl}] ou null (inválida).
export function validDirectProducts(auth = AUTH, allow = ALLOW) {
  try {
    if (!isObj(auth) || auth.schema !== DIRECT_SCHEMA || auth.scope !== DIRECT_SCOPE) return null;
    const d = auth.decision;
    if (!isObj(d) || typeof d.by !== "string" || typeof d.text !== "string" || typeof d.record !== "string" || !ISO.test(d.at || "")) return null;
    if (!Array.isArray(auth.products) || auth.products.length === 0) return null;
    if (!isObj(allow) || !Array.isArray(allow.products) || !Array.isArray(allow.checkout_hosts)) return null;
    const seen = new Set(), out = [];
    for (const e of auth.products) {
      if (!isObj(e) || typeof e.slug !== "string" || seen.has(e.slug)) return null;
      seen.add(e.slug);
      const p = allow.products.find((x) => x.slug === e.slug);
      if (!p || p.kind !== "kit") return null;                                   // assinatura nunca entra
      if (String(p.hotmart_product_id) !== String(e.hotmart_product_id) || p.checkout_code !== e.checkout_code || p.offer !== e.offer) return null;
      if (!/^\d{1,4},\d{2}$/.test(String(e.price_cash_brl || ""))) return null;
      if (!/^[A-Z0-9]{6,20}$/.test(e.checkout_code) || !/^[a-z0-9]{4,16}$/.test(e.offer)) return null;
      out.push(Object.freeze({ slug: e.slug, product_id: String(e.hotmart_product_id), checkout_code: e.checkout_code, offer: e.offer, price_cash_brl: e.price_cash_brl }));
    }
    if (!allow.checkout_hosts.includes("pay.hotmart.com")) return null;
    return Object.freeze(out);
  } catch { return null; }
}

const PRODUCTS = validDirectProducts();
export const DIRECT_SLUGS = Object.freeze(PRODUCTS ? PRODUCTS.map((p) => p.slug) : []);
export const directProduct = (slug) => (PRODUCTS || []).find((p) => p.slug === slug) || null;

// Origem para o relatório de vendas da Hotmart (parâmetro "src", o único extra aceito pela lista fechada da P18).
export function cleanSrc(v) {
  const x = String(v ?? "").toLowerCase().trim().replace(/[^a-z0-9_-]/g, "").slice(0, 40);
  return x || "direto";
}
// Link direto canônico: https://pay.hotmart.com/<código>?off=<oferta>&src=<origem>. Nada mais.
export function directCheckoutUrl(slug, src = "direto") {
  const p = directProduct(slug);
  if (!p) return null;
  const u = "https://pay.hotmart.com/" + p.checkout_code + "?off=" + p.offer + "&src=" + cleanSrc(src);
  return /^https:\/\/pay\.hotmart\.com\/[A-Z0-9]+\?off=[a-z0-9]+&src=[a-z0-9_-]{1,40}$/.test(u) ? u : null;
}
// Caminho rastreado no site de vendas (conta o clique, separa robô de pessoa no núcleo, e redireciona ao link direto).
// A PÁGINA /hotmart/<kit> continua fechada; só o redirecionamento /ir existe para os kits autorizados.
export const DIRECT_CLICK_ORIGIN = "https://vendas.zevanory.api.br";
export function directClickUrl(slug, { source = "direto", medium = "organic", campaign = "" } = {}) {
  if (!directProduct(slug)) return null;
  const q = new URLSearchParams();
  const c = (v, n) => String(v ?? "").toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, n);
  q.set("utm_source", c(source, 24) || "direto"); q.set("utm_medium", c(medium, 24) || "organic");
  if (c(campaign, 48)) q.set("utm_campaign", c(campaign, 48));
  return DIRECT_CLICK_ORIGIN + "/hotmart/" + slug + "/ir?" + q.toString();
}
// Conferência de um link publicado: SÓ o caminho rastreado de um kit autorizado (com UTM válidas) ou o link direto
// canônico do mesmo kit. Qualquer outro host, caminho, kit ou parâmetro é recusado.
export function isAuthorizedDirectLink(href, slug) {
  let u; try { u = new URL(String(href)); } catch { return false; }
  if (u.protocol !== "https:" || u.username || u.password || u.port || u.hash) return false;
  const p = directProduct(slug);
  if (!p) return false;
  if (u.hostname === "vendas.zevanory.api.br") {
    if (u.pathname !== "/hotmart/" + slug + "/ir") return false;
    for (const [k, v] of u.searchParams) if (!["utm_source", "utm_medium", "utm_campaign"].includes(k) || !/^[a-z0-9_-]{1,48}$/.test(v)) return false;
    return true;
  }
  if (u.hostname === "pay.hotmart.com") {
    if (u.pathname !== "/" + p.checkout_code || u.searchParams.get("off") !== p.offer) return false;
    for (const [k, v] of u.searchParams) if (!(k === "off" || (k === "src" && /^[a-z0-9_-]{1,40}$/.test(v)))) return false;
    return true;
  }
  return false;
}
// Modo C1 ativo: autorização válida E vitrine/checkout próprio fechados E modo Hotmart do site fechado.
export function directModeActive({ full, hotmart, switchOpen }) {
  return full === false && hotmart === false && switchOpen === true && DIRECT_SLUGS.length > 0;
}

// Interruptor próprio do C1 (KV sales:direct:v1). A ADOÇÃO da estratégia foi decidida pelo proprietário; a ATIVAÇÃO em
// produção é um ato separado e autorizado (gravar {"open":true,"at":"<ISO>","by":"proprietário","decision":"<texto>"}).
// Falha fechada: KV ausente, JSON inválido, registro incompleto ou autorização canônica inválida = DESLIGADO.
export const DIRECT_SWITCH_KEY = "sales:direct:v1";
export function directRecordOpen(record) {
  return isObj(record) && record.open === true && ISO.test(String(record.at || "")) && typeof record.by === "string" && record.by.length > 0
    && typeof record.decision === "string" && record.decision.length >= 10 && DIRECT_SLUGS.length > 0;
}
export async function readDirectSwitch(env) {
  try {
    const raw = await env?.ZEVANORY_PRIVATE_ARTIFACTS?.get?.(DIRECT_SWITCH_KEY);
    const rec = raw ? JSON.parse(raw) : null;
    return directRecordOpen(rec) ? { open: true, revision: String(rec.at).slice(0, 40), products: [...DIRECT_SLUGS] } : { open: false, revision: null, products: [] };
  } catch { return { open: false, revision: null, products: [] }; }
}
