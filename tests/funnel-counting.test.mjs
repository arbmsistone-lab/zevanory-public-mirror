// Funil v2 (AVAL Sol 23/10): vendas multimeios com integridade, lista de espera ≠ intenção ≠ lead,
// denominadores compatíveis, cinco conversões separadas e estado Hotmart derivado das seis sondas.
import test from "node:test";
import assert from "node:assert/strict";
import { readTextNormalized } from "./helpers/text.mjs";
import {
  combineSales, salesMetric, brtDay, knownCount, hotmartEdgeDays, funnelMetrics, windowDays, mergeDaily, classifyHotmartProbe, hotmartLockState, hotmartModeText,
  evaluateBuyFlow, WAITLIST_CLICK_INSTRUMENTED, WAITLIST_CAPTURE_LIVE, LEAD_CAPTURE, CLASSES,
} from "../scripts/audit/funnel-counting.mjs";
import { evaluateInventory } from "../scripts/audit/autonomy-inventory.mjs";
import worker from "../worker/sales-public-worker.mjs";

const now = Date.parse("2026-10-23T15:00:00Z");
const at = new Date(now - 30 * 60e3).toISOString();
const ledger = (byDay) => ({ schema: "zevanory-sales/v1", updatedAt: at, byDay });
const CLEAN = Object.freeze({ paidWithoutConfirmedEvent: 0, statusMismatch: 0, confirmedEventWithoutOrder: 0, extraOrdersSameSession: 0 });
const own = (byDay, integrity = CLEAN) => ({ mode: "production", counted: true, byDay, integrity: { ...integrity } });
const days30 = windowDays(now, 30);

test("vendas: checkout próprio por provedor + Hotmart, sem dupla contagem, completas só com as duas fontes", () => {
  const c = combineSales({ sales: ledger({ "2026-10-20": { approved: 1, grossCents: 19700, reversed: 1 } }), own: own({ "2026-10-21": { mercadopago: { confirmed: 2, grossCents: 39400 }, asaas: { confirmed: 1, grossCents: 19700 }, hotmart: { confirmed: 5, grossCents: 1 } } }), days: days30 });
  assert.equal(c.total, 4, "[FU01.1]"); assert.equal(c.complete, true, "[FU01.2]");
  assert.deepEqual(c.checkoutProprio.byProvider, { mercadopago: 2, asaas: 1 }, "[FU01.3]");
  assert.equal(c.checkoutProprio.ignoredNonOwnProvider, 5, "[FU01.4] rótulo Hotmart dentro do ledger próprio nunca conta");
  const m = salesMetric(c, { window: "30d", updatedAt: at, now, definition: "Vendas" });
  assert.equal(m.integrityClass, "COMPLETE", "[FU01.5]"); assert.equal(m.source, "Checkout próprio (Mercado Pago/Asaas) + Hotmart", "[FU01.6]");
  for (const k of ["window", "numerator", "dedup", "sources", "freshness"]) assert.ok(m[k], "[FU01.7] " + k);
  assert.match(m.definition, /Mercado Pago 2, Asaas 1/, "[FU01.8]");
});

test("vendas: fonte ausente vira PARTIAL/MISSING, nunca zero silencioso; modo teste é zero verdadeiro", () => {
  const partial = salesMetric(combineSales({ sales: ledger({}), own: { mode: "production", counted: false }, days: days30 }), { window: "30d", updatedAt: at, now, definition: "V" });
  assert.equal(partial.integrityClass, "PARTIAL", "[FU02.1]"); assert.match(partial.source, /NÃO VERIFICADO/, "[FU02.2]");
  const none = combineSales({ sales: null, own: null, days: days30 });
  assert.equal(none.total, null, "[FU02.3]");
  assert.equal(salesMetric(none, { window: "30d", updatedAt: at, now, definition: "V" }).integrityClass, "MISSING", "[FU02.4]");
  const test_ = combineSales({ sales: ledger({}), own: { mode: "test", counted: false }, days: days30 });
  assert.equal(test_.total, 0, "[FU02.5]"); assert.equal(test_.complete, true, "[FU02.6]");
  const noPostback = salesMetric(combineSales({ sales: null, own: own({}), days: days30 }), { window: "30d", updatedAt: at, now, definition: "V" });
  assert.equal(noPostback.value, null, "[FU02.7]"); assert.equal(noPostback.integrityClass, "PARTIAL", "[FU02.8] Hotmart sem nenhum postback não prova zero: zero vira nulo");
  assert.equal(salesMetric(combineSales({ sales: ledger({}), own: own({}), days: days30 }), { window: "30d", updatedAt: "2026-10-22T00:00:00Z", now, definition: "V" }).integrityClass, "STALE", "[FU02.9]");
});

for (const marker of ["paidWithoutConfirmedEvent", "statusMismatch", "confirmedEventWithoutOrder", "extraOrdersSameSession"]) {
  test(`vendas: marcador ${marker} > 0 impede COMPLETE, zero vira nulo e o contador é publicado`, () => {
    const c = combineSales({ sales: ledger({}), own: own({}, { ...CLEAN, [marker]: 1 }), days: days30 });
    assert.equal(c.complete, false, "[FU03.1]");
    const m = salesMetric(c, { window: "30d", updatedAt: at, now, definition: "V" });
    assert.equal(m.value, null, "[FU03.2] zero com marcador não é zero comprovado");
    assert.equal(m.integrityClass, "PARTIAL", "[FU03.3]");
    assert.equal(m.integrityMarkers[marker], 1, "[FU03.4]");
    assert.match(m.definition, new RegExp(marker + "=1"), "[FU03.5]");
    assert.deepEqual(knownCount(m), { value: null, integrityClass: "PARTIAL", lowerBound: false }, "[FU03.6]");
    const withSale = salesMetric(combineSales({ sales: ledger({}), own: own({ [days30[2]]: { mercadopago: { confirmed: 1 } } }, { ...CLEAN, [marker]: 2 }), days: days30 }), { window: "30d", updatedAt: at, now, definition: "V" });
    assert.deepEqual([withSale.value, withSale.integrityClass], [1, "PARTIAL"], "[FU03.7] positivo com marcador = limite inferior");
  });
}
test("vendas: marcador ausente no resumo conta como desconhecido (nunca limpo)", () => {
  const m = salesMetric(combineSales({ sales: ledger({}), own: own({}, {}), days: days30 }), { window: "30d", updatedAt: at, now, definition: "V" });
  assert.equal(m.integrityClass, "PARTIAL", "[FU04.1]"); assert.equal(m.value, null, "[FU04.2]");
});

test("vendas: janela por dia (BRT) e reembolsos à parte; previsão soma as duas fontes", () => {
  const c = combineSales({ sales: ledger({ "2026-09-01": { approved: 9 } }), own: own({ "2026-09-01": { mercadopago: { confirmed: 9 } }, "2026-10-23": { mercadopago: { confirmed: 1, grossCents: 100 } } }), days: days30 });
  assert.equal(c.total, 1, "[FU05.1] fora da janela não entra");
  assert.deepEqual(mergeDaily(ledger({ "2026-10-23": { approved: 1, grossCents: 5 } }), own({ "2026-10-23": { asaas: { confirmed: 2, grossCents: 10 } } }))["2026-10-23"], { approved: 3, grossCents: 15 }, "[FU05.2]");
});

const funnel = (daily, extra = {}) => ({ generatedAt: at, daily, sources: { direto: { views: 100, checkout_intent: 20, hotmart_view: 5, subscribe_click: 1, lead_submit: 3, waitlist_cta_view: 7 } }, last7Days: { cleanVisitors: 50, leads: 2, leadsPending: 1, leadsConfirmed: 1 }, pages: {}, ...extra });
const fullDaily = (fill) => Object.fromEntries(windowDays(now, 30).map((d) => [d, { site_visitors: 10, ...fill(d) }]));

test("lista de espera é interesse, nunca lead nem intenção; clique externo não medido = MISSING", () => {
  const m = funnelMetrics({ funnel: funnel(fullDaily(() => ({ waitlist_cta_view: 3 }))), sales: ledger({}), own: own({}), now, funnelAt: at, salesAt: at });
  assert.equal(m.waitlistCtaViews30.value, 90, "[FU06.1]"); assert.equal(m.waitlistCtaViews30.integrityClass, "COMPLETE", "[FU06.2]");
  assert.equal(WAITLIST_CLICK_INSTRUMENTED, false, "[FU06.3]");
  assert.equal(m.waitlistClicks30.value, null, "[FU06.4]"); assert.equal(m.waitlistClicks30.integrityClass, "MISSING", "[FU06.5]");
  assert.equal(WAITLIST_CAPTURE_LIVE, false, "[FU06.6]");
  assert.equal(m.waitlistLeadsConfirmed.integrityClass, "MISSING", "[FU06.7]");
  assert.equal(m.conversions.waitlistCtr.integrityClass, "MISSING", "[FU06.8]");
  assert.equal(m.conversions.waitlistCapture.integrityClass, "MISSING", "[FU06.9]");
  assert.equal(m.leadsConfirmed7.value, 1, "[FU06.10] só confirmados em Leads confirmados");
  assert.equal(m.leadsPending7.value, 1, "[FU06.11]");
});

test("intenção transacional só com vendas abertas; série antiga fica LEGACY_MIXED e não é reclassificada", () => {
  const closed = funnelMetrics({ funnel: funnel(fullDaily(() => ({ waitlist_cta_view: 3 }))), sales: ledger({}), own: own({}), now, funnelAt: at, salesAt: at });
  assert.equal(closed.transactionalIntent30.value, null, "[FU07.1] sem dia aberto não existe intenção (não é zero de demanda)");
  assert.equal(closed.legacyMixedClicks30.value, 26, "[FU07.2]"); assert.equal(closed.legacyMixedClicks30.integrityClass, "LEGACY_MIXED", "[FU07.3]");
  const open = funnelMetrics({ funnel: funnel(fullDaily(() => ({ buy_cta_view: 4, own_checkout_started: 1, own_checkout_started_raw: 3 }))), sales: ledger({}), own: own({}), now, funnelAt: at, salesAt: at });
  assert.equal(open.transactionalIntent30.value, 30, "[FU07.4]"); assert.equal(open.transactionalIntent30.raw, 90, "[FU07.5]");
  assert.equal(open.transactionalIntent30.integrityClass, "PARTIAL", "[FU07.6] Hotmart/assinatura não observáveis");
});

test("cinco conversões separadas: mesmas janelas, dias fechados fora, nunca páginas vistas", () => {
  const d = windowDays(now, 30);
  const openSet = new Set(d.slice(0, 10)); // 10 dias abertos
  const daily = fullDaily((day) => (openSet.has(day) ? { buy_cta_view: 20, own_checkout_started: 2 } : { waitlist_cta_view: 5 }));
  const byDay = Object.fromEntries([...openSet].map((day) => [day, { mercadopago: { confirmed: 1, grossCents: 19700 } }]));
  const m = funnelMetrics({ funnel: funnel(daily), sales: ledger({}), own: own(byDay), now, funnelAt: at, salesAt: at });
  assert.equal(m.conversions.checkoutStart.value, 10, "[FU08.1] 20 intenções ÷ 200 expostos ao botão de compra");
  assert.equal(m.conversions.visitorToSale.value, 10, "[FU08.2] 10 vendas ÷ 100 visitor-days dos dias abertos (dias fechados fora)");
  assert.equal(m.conversions.visitorToSale.denominator, "visitantes elegíveis (visitor-days) nos dias abertos", "[FU08.3]");
  assert.equal(m.conversions.checkoutCompletion.value, 50, "[FU08.4] 9 vendas ÷ 18 intenções com 24 h de maturação");
  for (const c of Object.values(m.conversions)) { assert.ok(CLASSES.includes(c.integrityClass), "[FU08.5]"); assert.ok(c.numerator && c.denominator && c.window && c.dedup, "[FU08.6]"); }
});

test("visitantes: legado vira visitor-page-days; visitor-days com cobertura parcial é PARTIAL", () => {
  const partialDaily = { [new Date(now).toISOString().slice(0, 10)]: { site_visitors: 4 } };
  const m = funnelMetrics({ funnel: funnel(partialDaily), sales: ledger({}), own: own({}), now, funnelAt: at, salesAt: at });
  assert.equal(m.visitorPageDays7.unit, "visitor-page-days", "[FU09.1]");
  assert.equal(m.visitorDays7.value, 4, "[FU09.2]"); assert.equal(m.visitorDays7.integrityClass, "PARTIAL", "[FU09.3]");
  assert.equal(m.pageviews30.unit, "pageviews", "[FU09.4]");
  const legacy = funnelMetrics({ funnel: funnel(undefined), sales: ledger({}), own: own({}), now, funnelAt: at, salesAt: at });
  assert.equal(legacy.visitorDays7.integrityClass, "MISSING", "[FU09.5] resumo sem v2 não inventa visitor-days");
});

test("Hotmart: erro 049 = encerrada; oferta só 'aceitando' com prova positiva; P0 com vendas fechadas", () => {
  const closed049 = { slug: "ia-na-pratica", http: 200, finalHost: "pay.hotmart.com", finalPath: "/error", errorCode: "049", offerMarker: false };
  assert.equal(classifyHotmartProbe(closed049), "closed", "[FU10.1]");
  assert.equal(classifyHotmartProbe({ http: 200, blockedText: true }), "inconclusive", "[FU10.2] PR3 r2: texto genérico sem destino oficial e sem 049 não comprova fechamento");
  assert.equal(classifyHotmartProbe({ http: 200, finalHost: "pay.hotmart.com", finalPath: "/F107979716H", offerMarker: true }), "accepting", "[FU10.3]");
  assert.equal(classifyHotmartProbe({ http: 200, finalHost: "pay.hotmart.com", finalPath: "/F107979716H", offerMarker: false }), "inconclusive", "[FU10.4]");
  assert.equal(classifyHotmartProbe({ http: 0 }), "error", "[FU10.5]");
  const six = ["a", "b", "c", "d", "e", "f"].map((slug) => ({ ...closed049, slug }));
  const lock = hotmartLockState(six, false);
  assert.equal(lock.state, "closed", "[FU10.6]"); assert.equal(lock.severity, null, "[FU10.7]");
  assert.match(hotmartModeText(lock), /0\/6 ofertas aceitando pagamento, 6\/6 encerradas \(erro 049\)/, "[FU10.8]");
  const bypass = hotmartLockState([...six.slice(1), { slug: "a", http: 200, finalHost: "pay.hotmart.com", finalPath: "/X", offerMarker: true }], false);
  assert.equal(bypass.state, "p0_bypass", "[FU10.9]"); assert.equal(bypass.severity, "P0", "[FU10.10]");
  assert.equal(hotmartLockState([...six.slice(1), { slug: "a", http: 0 }], false).state, "unverified", "[FU10.11] sem resposta não é fechado");
  assert.equal(hotmartLockState(six, true).state, "closed_while_open", "[FU10.12]");
  const inv = (h, salesOpen) => evaluateInventory({ processes: [{ id: "hotmart-checkout", eligible: true, state: "autonomous", evidence: { type: "hotmart" } }] }, { hotmart: h, salesOpen }, now).processes[0];
  assert.equal(inv(six, false).proven, true, "[FU10.13]");
  const p0 = inv(bypass.offers.map((o) => ({ slug: o.slug, http: 200, finalHost: "pay.hotmart.com", finalPath: o.state === "accepting" ? "/X" : "/error", errorCode: o.state === "accepting" ? null : "049", offerMarker: o.state === "accepting" })), false);
  assert.equal(p0.proven, false, "[FU10.14]"); assert.equal(p0.failed, true, "[FU10.15]"); assert.match(p0.how, /^P0/, "[FU10.16]");
});

test("caminho de compra: com vendas fechadas o aviso de fechado é o estado esperado; divergência é falha", () => {
  const recs = [{ sku: "ZEV-IA-011", state: "closed" }];
  assert.deepEqual(evaluateBuyFlow(recs, false).map((r) => r.ok), [true], "[FU11.1]");
  assert.deepEqual(evaluateBuyFlow([{ state: "checkout" }], false).map((r) => r.ok), [false], "[FU11.2]");
  const inv = (buyFlow, salesOpen) => evaluateInventory({ processes: [{ id: "buy-flow", eligible: true, state: "autonomous", evidence: { type: "buyflow" } }] }, { buyFlow, salesOpen }, now).processes[0];
  assert.equal(inv(recs, false).proven, true, "[FU11.3]");
  assert.equal(inv([{ state: "checkout" }], false).failed, true, "[FU11.4] pagamento abrindo com vendas fechadas");
  assert.equal(inv(recs, null).proven, false, "[FU11.5] interruptor desconhecido não prova nada");
});

// Sales Worker: exposure rides the page view; real intent only after the server created the session.
const hits = [];
const env = (open, checkoutStatus = 201) => ({
  CORE: { fetch: async (u, init = {}) => {
    u = String(u);
    if (u.includes("funnel.internal")) { hits.push(JSON.parse(init.body)); return new Response(null, { status: 204 }); }
    if (u.includes("/api/sales/status")) return new Response(JSON.stringify({ open }), { status: 200 });
    if (u.includes("checkout.internal")) return new Response(JSON.stringify({ checkout_url: "https://www.mercadopago.com.br/checkout/v1/redirect?x=1" }), { status: checkoutStatus });
    return new Response("{}", { status: 200 });
  } },
  ASSETS: { fetch: async () => new Response("<html><head></head><body><main><h1>x</h1></main></body></html>", { status: 200 }) },
});
const waits = [];
const ctx = { waitUntil: (p) => waits.push(p) };
const req = (path, init = {}) => new Request("https://vendas.zevanory.api.br" + path, { ...init, headers: { "user-agent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/124", ...(init.headers || {}) } });

test("Worker de vendas: página de produto conta exposição ao CTA certo; intenção só após sessão criada", async () => {
  hits.length = 0;
  await worker.fetch(req("/ia-na-pratica"), env(false), ctx); await Promise.all(waits);
  assert.deepEqual(hits.map((h) => [h.page, h.metric, h.cta]), [["ia-na-pratica", "views", "waitlist"]], "[FU12.1]");
  hits.length = 0;
  await worker.fetch(req("/ia-na-pratica"), env(true), ctx); await Promise.all(waits);
  assert.equal(hits[0].cta, "buy", "[FU12.2]");
  hits.length = 0;
  await worker.fetch(req("/ferramentas"), env(false), ctx); await Promise.all(waits);
  assert.equal(hits[0].cta, undefined, "[FU12.3] página sem interruptor não é exposição");
  hits.length = 0;
  // DEC-05 (fase 1 só Hotmart): com vendas abertas o POST do checkout próprio é recusado (503) antes de criar
  // sessão no Mercado Pago, logo nenhuma intenção own_checkout_started é contada.
  { const e = env(true), core = e.CORE.fetch, seen = []; e.CORE.fetch = async (u, init) => { seen.push(String(u)); return core(u, init); };
    const r = await worker.fetch(req("/comprar/ZEV-IA-011", { method: "POST" }), e, ctx); await Promise.all(waits);
    assert.equal(r.status, 503, "[FU12.4] checkout próprio travado (DEC-05)");
    assert.equal(r.headers.get("location"), null, "[FU12.4] sem redirecionamento a checkout");
    assert.equal(seen.filter((u) => u.includes("checkout.internal")).length, 0, "[FU12.4] nenhuma sessão de checkout criada");
    assert.equal(hits.filter((h) => h.metric === "own_checkout_started").length, 0, "[FU12.4] sem sessão = nenhuma intenção"); }
  // DEC-05: o caminho legado de checkout próprio não pode emitir intenção nem mesmo em código
  // inalcançável; protege contra regressão quando futuras mudanças tocarem a trava. Mata F13.
  const buySource = readTextNormalized(new URL("../worker/sales-public-worker.mjs", import.meta.url));
  const buyHandler = buySource.split("async function handleBuy(request,env,sku,ctx){")[1]?.split("// Lead magnet form")[0] || "";
  assert.ok(buyHandler.length > 400, "[FU12.4] caminho legado precisa continuar auditável");
  assert.doesNotMatch(buyHandler, /countView\([^;\n]*"own_checkout_started"/, "[FU12.4] DEC-05 proíbe contagem de intenção no checkout próprio desabilitado");
  hits.length = 0;
  await worker.fetch(req("/comprar/ZEV-IA-011", { method: "POST" }), env(true, 503), ctx); await Promise.all(waits);
  assert.equal(hits.filter((h) => h.metric === "own_checkout_started").length, 0, "[FU12.5] sessão não criada = nenhuma intenção");
  hits.length = 0;
  await worker.fetch(req("/comprar/ZEV-IA-011", { method: "POST" }), env(false), ctx); await Promise.all(waits);
  assert.equal(hits.length, 0, "[FU12.6] vendas fechadas: nada");
});

test("flags fixadas ao código: nenhum emissor de waitlist_click; captura de leads do Material gratuito está no ar", () => {
  const src = readTextNormalized(new URL("../worker/sales-public-worker.mjs", import.meta.url));
  assert.equal(/waitlist_click/.test(src), WAITLIST_CLICK_INSTRUMENTED, "[FU13.1] ao instrumentar o clique, ligar WAITLIST_CLICK_INSTRUMENTED");
  const page = readTextNormalized(new URL("../sales-public/material-gratuito.html", import.meta.url));
  assert.equal(LEAD_CAPTURE.live, true, "[FU13.2]");
  assert.match(page, /<form class="lead-form" method="post" action="\/material-gratuito\/inscrever">/, "[FU13.3]");
  assert.match(src, /url\.pathname==="\/material-gratuito\/inscrever"\) return handleLead/, "[FU13.4]");
});

// Runs the real snapshot main() against an in-memory KV and a closed-sales site; returns the snapshot.
async function runSnapshot({ funnelSummary = null, ledgerSummary = null, salesOpen = false, hotmartOpen, buyHtml = "<h1>Vendas abrem em breve</h1>" } = {}) {
  const store = new Map();
  if (funnelSummary) store.set("zpc-funnel:v1:summary", JSON.stringify(funnelSummary));
  if (ledgerSummary) store.set("zpc:sales:v1:summary", JSON.stringify(ledgerSummary));
  const realFetch = globalThis.fetch, realLog = console.log;
  globalThis.fetch = async (u, o = {}) => {
    u = String(u);
    const res = (status, body) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
    if (u.includes("/storage/kv/")) {
      if (u.includes("/keys?")) return res(200, { result: [] });
      const k = decodeURIComponent(u.match(/values\/([^?]+)/)[1]);
      if ((o.method || "GET") === "PUT") { store.set(k, o.body); return res(200, {}); }
      return store.has(k) ? res(200, store.get(k)) : res(404, "");
    }
    if (u.includes("/api/sales/status")) return res(200, { open: salesOpen });
    if (u.includes("/api/sales/hotmart-status")) return res(200, hotmartOpen === undefined ? {} : { open: hotmartOpen });
    if (u.includes("/comprar/")) return res(200, buyHtml);
    return res(200, {});
  };
  console.log = () => {};
  Object.assign(process.env, { CLOUDFLARE_API_TOKEN: "t", CLOUDFLARE_ACCOUNT_ID: "a", KV_NAMESPACE_ID: "n" });
  try {
    const { main, SNAPSHOT_KEY } = await import("../scripts/audit/command-center-snapshot.mjs");
    await main();
    return JSON.parse(store.get(SNAPSHOT_KEY));
  } finally { globalThis.fetch = realFetch; console.log = realLog; }
}
// A day well inside every window, in both calendars (São Paulo for own/v2, UTC key for the Hotmart ledger).
const inside = () => brtDay(Date.now() - 5 * 864e5);
const fSummary = (ownCheckout, day = inside()) => ({ generatedAt: new Date().toISOString(), daily: { [day]: { site_visitors: 3, waitlist_cta_view: 2 } }, sources: { direto: { views: 9, checkout_intent: 4 } }, last7Days: { cleanVisitors: 5, leads: 1, leadsPending: 0, leadsConfirmed: 1 }, pages: {}, products: {}, ownCheckout });
const lSummary = (byDay) => ({ schema: "zevanory-sales/v1", updatedAt: new Date().toISOString(), totals: {}, byDay });
const BANNED = /wa\.me|5588992545413|558892545413/i;

test("snapshot: Vendas (30d) soma checkout próprio + Hotmart com rótulo honesto; nada de 'Hotmart vendendo' constante", async () => {
  const day = inside();
  const snap = await runSnapshot({ funnelSummary: fSummary({ mode: "production", counted: true, byDay: { [day]: { mercadopago: { confirmed: 1, grossCents: 19700 } } }, integrity: { ...CLEAN } }), ledgerSummary: lSummary({ [day]: { approved: 1, grossCents: 24700 } }) });
  assert.equal(snap.funnel.sales30.value, 2, "[FU14.1]");
  assert.equal(snap.funnel.sales30.source, "Checkout próprio (Mercado Pago/Asaas) + Hotmart", "[FU14.2]");
  assert.deepEqual([snap.funnel.sales30.parts.checkoutProprio.total, snap.funnel.sales30.parts.hotmart.total], [1, 1], "[FU14.3]");
  assert.equal(snap.goals.find((g) => g.id === "first-sale").current, 2, "[FU14.4]");
  assert.equal(snap.revenue.grossTotalCents.value, 44400, "[FU14.5]");
  assert.equal(snap.funnel.intents30.value, null, "[FU14.6] vendas fechadas: sem intenção transacional");
  assert.equal(snap.funnel.legacyMixedClicks30.value, 4, "[FU14.7]");
  assert.equal(snap.funnel.leads7.value, 1, "[FU14.8]"); assert.match(snap.funnel.leads7.source, /confirmados/, "[FU14.9]");
  assert.ok(snap.funnel.conversions && Object.keys(snap.funnel.conversions).length === 5, "[FU14.10]");
  assert.doesNotMatch(snap.operations.checkoutMode, /Hotmart vendendo/, "[FU14.11]");
  assert.match(snap.operations.checkoutMode, /^Vendas fechadas/, "[FU14.12]");
  assert.ok(snap.operations.buyFlow.every((b) => b.state === "closed" && b.expected === "closed" && b.ok), "[FU14.13]");
  assert.ok(!snap.recommendations.some((r) => /checkout da Hotmart/.test(r.action)), "[FU14.14] nunca recomenda contornar a trava");
});

test("falso zero proibido: fonte desconhecida propaga null/PARTIAL a marcos, previsão, recomendação e lista do dono", async () => {
  assert.deepEqual(knownCount({ value: 0, integrityClass: "PARTIAL" }), { value: null, integrityClass: "PARTIAL", lowerBound: false }, "[FU15.1]");
  assert.deepEqual(knownCount({ value: 2, integrityClass: "PARTIAL" }), { value: 2, integrityClass: "PARTIAL", lowerBound: true }, "[FU15.2]");
  assert.deepEqual(knownCount({ value: 0, integrityClass: "COMPLETE" }), { value: 0, integrityClass: "COMPLETE", lowerBound: false }, "[FU15.3]");
  const unknown = await runSnapshot({ funnelSummary: fSummary({ mode: "production", counted: false, byDay: {} }), ledgerSummary: lSummary({}) });
  for (const id of ["first-sale", "paid-traffic", "fortnight", "month"]) {
    const g = unknown.goals.find((x) => x.id === id);
    assert.equal(g.current, null, "[FU15.4] " + (id + ": nunca 0 com fonte faltando")); assert.equal(g.integrityClass, "PARTIAL", "[FU15.5] " + id);
  }
  assert.equal(unknown.forecast.status, "unverified", "[FU15.6]");
  assert.ok(unknown.recommendations.some((r) => /NÃO VERIFICADAS/.test(r.title)), "[FU15.7]");
  assert.ok(!unknown.recommendations.some((r) => /\(0\/7 vendas\)/.test(r.title)), "[FU15.8]");
  assert.match(unknown.autonomy.ownerOnly.find((x) => /tráfego pago/i.test(x.what)).status, /não verificadas/, "[FU15.9]");
  assert.equal(unknown.revenue.grossTotalCents.value, null, "[FU15.10]");
  const lower = await runSnapshot({ funnelSummary: fSummary({ mode: "production", counted: false, byDay: {} }), ledgerSummary: lSummary({ [inside()]: { approved: 1, grossCents: 100 } }) });
  const g = lower.goals.find((x) => x.id === "first-sale");
  assert.deepEqual([g.current, g.lowerBound, g.integrityClass], [1, true, "PARTIAL"], "[FU15.11] parcial > 0 é limite inferior, declarado");
  assert.ok(lower.recommendations.some((r) => r.title === "Tráfego pago bloqueado (≥1/7 vendas)"), "[FU15.12]");
  assert.equal(lower.forecast.status, "unverified", "[FU15.13]");
  assert.equal(lower.revenue.grossTotalCents.value, null, "[FU15.14] receita parcial não vira meta atingida/medida");
  assert.equal(lower.goals.find((x) => x.id === "month").current, null, "[FU15.15]");
});

test("métricas antigas só-Hotmart removidas; nenhum número/link de WhatsApp no snapshot nem no código novo", async () => {
  const snap = await runSnapshot({ funnelSummary: fSummary({ mode: "test", counted: false, byDay: {} }), ledgerSummary: lSummary({}) });
  for (const k of ["netMonthCents", "netTotalCents", "feesCents", "affiliateCents", "refunds", "refundedCents", "avgTicketCents", "abandoned", "declined", "byProduct", "bySource", "byPayment", "recent"]) assert.ok(!(k in snap.revenue), "[FU16.1] " + ("removida: " + k));
  const text = JSON.stringify(snap);
  assert.doesNotMatch(text, /Hotmart \(postback autenticado\)/, "[FU16.2] nenhuma métrica rotulada só Hotmart");
  assert.doesNotMatch(text, BANNED, "[FU16.3]");
  for (const f of ["../scripts/audit/funnel-counting.mjs", "../scripts/audit/autonomy-inventory.mjs", "../scripts/ci/mutants_funnel_v2.py", "../.github/workflows/funnel-v2.yml", "./integration/funnel-own-sales-postgres.test.mjs", "../worker/funnel.mjs"])
    assert.doesNotMatch(readTextNormalized(new URL(f, import.meta.url)), BANNED, "[FU16.4] " + f);
  // Lines this PR adds to the sales Worker (exposure + server-side intent) carry no contact link.
  const spw = readTextNormalized(new URL("../worker/sales-public-worker.mjs", import.meta.url)).split("\n").filter((l) => /own_checkout_started|toggleOpen|extra=null|\{cta:/.test(l));
  assert.ok(spw.length >= 3, "[FU16.5]"); for (const l of spw) assert.doesNotMatch(l, BANNED, "[FU16.6]");
});

test("intenção legada removida: abrir /comprar/ não conta nada; só a sessão criada no servidor conta", async () => {
  const src = readTextNormalized(new URL("../worker/sales-public-worker.mjs", import.meta.url));
  assert.doesNotMatch(src, /"checkout_intent"/, "[FU17.1] nenhum emissor de checkout_intent");
  hits.length = 0;
  await worker.fetch(req("/comprar/ZEV-IA-011"), env(true), ctx); await Promise.all(waits);
  assert.equal(hits.length, 0, "[FU17.2] GET da página de compra com vendas abertas não é intenção");
});

test("calendário único: Hotmart (dia UTC) na borda da janela torna o total PARTIAL; conversão visitante→venda PARTIAL com Hotmart", () => {
  const days = windowDays(now, 30);
  const [first, next] = hotmartEdgeDays(days);
  assert.equal(first, days[days.length - 1], "[FU18.1]"); assert.equal(next, "2026-10-24", "[FU18.2]");
  const edge = salesMetric(combineSales({ sales: ledger({ [first]: { approved: 1 } }), own: own({}), days }), { window: "30d", updatedAt: at, now, definition: "V" });
  assert.equal(edge.integrityClass, "PARTIAL", "[FU18.3]");
  const mid = salesMetric(combineSales({ sales: ledger({ [days[10]]: { approved: 1 } }), own: own({}), days }), { window: "30d", updatedAt: at, now, definition: "V" });
  assert.equal(mid.integrityClass, "COMPLETE", "[FU18.4]");
  const daily = fullDaily(() => ({ buy_cta_view: 5 }));
  const ok = funnelMetrics({ funnel: funnel(daily), sales: ledger({}), own: own({}), now, funnelAt: at, salesAt: at });
  assert.equal(ok.conversions.visitorToSale.integrityClass, "COMPLETE", "[FU18.5] mesmo calendário dos dois lados");
  const withHot = funnelMetrics({ funnel: funnel(daily), sales: ledger({ [days[3]]: { approved: 1 } }), own: own({}), now, funnelAt: at, salesAt: at });
  assert.equal(withHot.conversions.visitorToSale.integrityClass, "PARTIAL", "[FU18.6]");
});

test("modo Hotmart: 5 kits aceitando com o interruptor completo fechado é o normal; Conteúdo Pronto aceitando é P0", async () => {
  const accept = (slug) => ({ slug, http: 200, finalHost: "pay.hotmart.com", finalPath: "/X", offerMarker: true });
  const shut = (slug) => ({ slug, http: 200, finalHost: "pay.hotmart.com", finalPath: "/error", errorCode: "049", offerMarker: false });
  const KITS = ["ia-na-pratica", "vendas-na-pratica", "lucro-e-caixa", "combo-ia-vendas", "negocio-completo"];
  const normal = [...KITS.map(accept), shut("conteudo-pronto")];
  const leakProbes = [...KITS.map(accept), accept("conteudo-pronto")];
  const lock = hotmartLockState(normal, false, true);
  assert.equal(lock.state, "selling_hotmart", "[FU19.1]"); assert.equal(lock.severity, null, "[FU19.2]");
  assert.equal(hotmartLockState(normal, false, null).state, "p0_bypass", "[FU19.3] modo Hotmart desconhecido = fechado: kits aceitando seguem P0");
  const leak = hotmartLockState(leakProbes, false, true);
  assert.equal(leak.state, "p0_subscription_bypass", "[FU19.4]"); assert.equal(leak.severity, "P0", "[FU19.5]");
  assert.deepEqual(leak.leaking, ["conteudo-pronto"], "[FU19.6]");
  const degraded = [...KITS.slice(1).map(accept), shut("ia-na-pratica"), shut("conteudo-pronto")];
  assert.equal(hotmartLockState(degraded, false, true).state, "degraded_hotmart", "[FU19.7]");
  // /comprar/<SKU> no modo Hotmart leva à compra pela Hotmart (foreign_checkout) — esperado; checkout próprio não.
  assert.deepEqual(evaluateBuyFlow([{ state: "foreign_checkout" }], false, true).map((r) => r.ok), [true], "[FU19.8]");
  assert.deepEqual(evaluateBuyFlow([{ state: "foreign_checkout" }], false, null).map((r) => r.ok), [false], "[FU19.9]");
  assert.deepEqual(evaluateBuyFlow([{ state: "checkout" }], false, true).map((r) => r.ok), [false], "[FU19.10] checkout próprio no modo Hotmart diverge");
  const inv = (type, ctx) => evaluateInventory({ processes: [{ id: "x", eligible: true, state: "autonomous", evidence: { type } }] }, ctx, now).processes[0];
  assert.equal(inv("hotmart", { hotmart: normal, salesOpen: false, hotmartOpen: true }).proven, true, "[FU19.11]");
  const p0 = inv("hotmart", { hotmart: leakProbes, salesOpen: false, hotmartOpen: true });
  assert.equal(p0.proven, false, "[FU19.12]"); assert.equal(p0.failed, true, "[FU19.13]"); assert.match(p0.how, /^P0: Conteúdo Pronto/, "[FU19.14]");
  assert.equal(inv("buyflow", { buyFlow: [{ state: "foreign_checkout" }], salesOpen: false, hotmartOpen: true }).proven, true, "[FU19.15]");
  const deg = inv("hotmart", { hotmart: degraded, salesOpen: false, hotmartOpen: true });
  assert.equal(deg.proven, false, "[FU19.16] kit fora do ar no modo Hotmart não é prova"); assert.equal(deg.failed, true, "[FU19.17]");
  // Snapshot lê /api/sales/hotmart-status: modo Hotmart é o estado normal (sem P0, sem divergência do caminho de compra).
  const snap = await runSnapshot({ hotmartOpen: true, buyHtml: '<a href="https://pay.hotmart.com/F107979716H?off=g9knd34r">Comprar</a>' });
  assert.match(snap.operations.checkoutMode, /^Vendendo pela Hotmart \(5 kits abertos; interruptor completo fechado/, "[FU19.18]");
  assert.ok(snap.operations.buyFlow.length > 0 && snap.operations.buyFlow.every((b) => b.state === "foreign_checkout" && b.expected === "foreign_checkout" && b.ok), "[FU19.19]");
  assert.ok(!snap.recommendations.some((r) => /^P0|Caminho de compra diverge/.test(r.title)), "[FU19.20]");
  assert.equal(snap.operations.hotmartSwitch, true, "[FU19.21]");
});

test("vitrine fechada + links diretos autorizados (decisão de 25/11, F09): só os kits da autorização podem aceitar; o resto é P0", async () => {
  const accept = (slug) => ({ slug, http: 200, finalHost: "pay.hotmart.com", finalPath: "/X", offerMarker: true });
  const shut = (slug) => ({ slug, http: 200, finalHost: "pay.hotmart.com", finalPath: "/error", errorCode: "049", offerMarker: false });
  const KITS = ["ia-na-pratica", "vendas-na-pratica", "lucro-e-caixa", "combo-ia-vendas", "negocio-completo"];
  const real = [...KITS.map(accept), shut("conteudo-pronto")];
  const ok = hotmartLockState(real, false, false, KITS);
  assert.equal(ok.state, "selling_direct_authorized", "[FU20.1]"); assert.equal(ok.severity, null, "[FU20.2]");
  assert.equal(hotmartLockState(real, false, false).state, "p0_bypass", "[FU20.3] sem a autorização, kits aceitando com vendas fechadas seguem P0");
  assert.equal(hotmartLockState(real, false, false, []).state, "p0_bypass", "[FU20.4] autorização vazia não libera nada");
  assert.equal(hotmartLockState(real, false, false, ["kit-inventado"]).state, "p0_bypass", "[FU20.5] autorização fora da lista fechada é ignorada");
  const leak = hotmartLockState([...KITS.map(accept), accept("conteudo-pronto")], false, false, KITS);
  assert.equal(leak.state, "p0_bypass", "[FU20.6] Conteúdo Pronto aceitando = P0"); assert.deepEqual(leak.leaking, ["conteudo-pronto"], "[FU20.7]");
  const partial = hotmartLockState([...KITS.map(accept), shut("conteudo-pronto")], false, false, KITS.slice(0, 4));
  assert.equal(partial.state, "p0_bypass", "[FU20.8] kit aceitando sem estar na autorização = P0");
  const deg = hotmartLockState([...KITS.slice(1).map(accept), shut("ia-na-pratica"), shut("conteudo-pronto")], false, false, KITS);
  assert.equal(deg.state, "degraded_direct_authorized", "[FU20.9]");
  assert.equal(hotmartLockState(KITS.map(shut), false, false, KITS).state, "closed", "[FU20.10] tudo fechado continua coerente");
  const inv = (ctx) => evaluateInventory({ processes: [{ id: "x", eligible: true, state: "autonomous", evidence: { type: "hotmart" } }] }, ctx, now).processes[0];
  assert.equal(inv({ hotmart: real, salesOpen: false, hotmartOpen: false, directAuthorized: KITS }).proven, true, "[FU20.11]");
  assert.equal(inv({ hotmart: real, salesOpen: false, hotmartOpen: false }).failed, true, "[FU20.12] sem autorização no contexto o inventário acusa P0");
  const degInv = inv({ hotmart: [...KITS.slice(1).map(accept), shut("ia-na-pratica"), shut("conteudo-pronto")], salesOpen: false, hotmartOpen: false, directAuthorized: KITS });
  assert.equal(degInv.failed, true, "[FU20.13]"); assert.equal(degInv.proven, false, "[FU20.15] kit autorizado fora do ar nunca prova");
  // Autorização que cita algo fora dos 5 kits (ex.: a assinatura) é inválida inteira: nada é liberado.
  const cpOnly = hotmartLockState([...KITS.map(shut), accept("conteudo-pronto")], false, false, ["conteudo-pronto"]);
  assert.equal(cpOnly.state, "p0_bypass", "[FU20.14] assinatura nunca vira autorização direta");
});
