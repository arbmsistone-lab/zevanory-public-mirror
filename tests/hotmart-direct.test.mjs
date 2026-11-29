// C1 (29/11/2026): divulgação pelos links diretos autorizados da Hotmart com a vitrine e o checkout próprio fechados.
// Contraprovas: fonte única (autorização canônica = verificador da P18), link exato, interruptor próprio fail-closed,
// redirecionamento rastreado só para kit autorizado, publicadores (Bluesky e blog) e não regressão da P18.
import test from "node:test";
import assert from "node:assert/strict";
import { readTextNormalized } from "./helpers/text.mjs";
import { readFileSync } from "node:fs";
import { validDirectProducts, DIRECT_SLUGS, directCheckoutUrl, directClickUrl, isAuthorizedDirectLink, readDirectSwitch, directRecordOpen, DIRECT_SWITCH_KEY, cleanSrc } from "../worker/hotmart-direct.mjs";
import { validateDirectAuthorization, checkLinkShape } from "../scripts/b0/p18-commercial.mjs";
import { HOTMART_CHECKOUT, handleHotmartClick } from "../worker/sales-public-worker.mjs";
import { productLink, generateNative, validateDraft } from "../worker/acquisition-engine.mjs";
import { blogCtaUrl, validBlogCta, salesLockReasons } from "../worker/blog-quality-gate.mjs";

const AUTH = JSON.parse(readTextNormalized(new URL("../data/p18-hotmart-direct-authorization.json", import.meta.url)));
const ALLOW = JSON.parse(readTextNormalized(new URL("../data/p18-commercial-allowlist.json", import.meta.url)));
const KITS = ["ia-na-pratica", "vendas-na-pratica", "lucro-e-caixa", "combo-ia-vendas", "negocio-completo"];

test("C1.1 fonte única: o Worker aceita e recusa a autorização exatamente como o verificador da P18", () => {
  assert.deepEqual([...DIRECT_SLUGS], KITS, "[C1.1.1] os 5 kits da autorização vigente");
  validateDirectAuthorization(AUTH, ALLOW); // a P18 aceita o arquivo real
  const cases = {
    assinatura: (d) => d.products.push({ slug: "conteudo-pronto", hotmart_product_id: "8704905", checkout_code: "X107980075B", offer: "4ydutio7", price_cash_brl: "197,00" }),
    oferta: (d) => { d.products[0].offer = "outra123"; },
    codigo: (d) => { d.products[0].checkout_code = "Z107979716H"; },
    produto: (d) => { d.products[0].hotmart_product_id = "1"; },
    vazio: (d) => { d.products = []; },
    escopo: (d) => { d.scope = "everything"; },
    schema: (d) => { d.schema = "x"; },
    sem_registro: (d) => { delete d.decision.record; },
    repetido: (d) => { d.products[1].slug = d.products[0].slug; },
    preco: (d) => { d.products[0].price_cash_brl = "97"; },
  };
  for (const [nome, f] of Object.entries(cases)) {
    const d = structuredClone(AUTH); f(d);
    assert.equal(validDirectProducts(d, ALLOW), null, "[C1.1.2] o Worker recusa: " + nome);
    assert.throws(() => validateDirectAuthorization(d, ALLOW), undefined, "[C1.1.3] a P18 também recusa: " + nome);
  }
});

test("C1.2 link direto exato: mesmo destino da página Hotmart do site e forma aceita pela lista fechada da P18", () => {
  for (const slug of KITS) {
    const u = directCheckoutUrl(slug, "bluesky_conteudo_20261129");
    assert.equal(u.split("&src=")[0], HOTMART_CHECKOUT[slug], "[C1.2.1] base igual à tabela do site: " + slug);
    assert.equal(checkLinkShape(u, ALLOW, { pageSlug: slug }).ok, true, "[C1.2.2] P18 aceita a forma: " + slug);
    assert.ok(isAuthorizedDirectLink(u, slug), "[C1.2.3]");
  }
  assert.equal(directCheckoutUrl("conteudo-pronto"), null, "[C1.2.4] assinatura nunca vira link direto");
  assert.equal(directCheckoutUrl("kit-inventado"), null, "[C1.2.5]");
  assert.equal(cleanSrc("Blue Sky!<x>"), "blueskyx", "[C1.2.6] origem só [a-z0-9_-]");
});

test("C1.3 conferência de link publicado: só o caminho rastreado do MESMO kit ou o link direto canônico", () => {
  const ok = directClickUrl("lucro-e-caixa", { source: "bluesky", campaign: "conteudo_20261129" });
  assert.equal(ok, "https://vendas.zevanory.api.br/hotmart/lucro-e-caixa/ir?utm_source=bluesky&utm_medium=organic&utm_campaign=conteudo_20261129", "[C1.3.1]");
  assert.ok(isAuthorizedDirectLink(ok, "lucro-e-caixa"), "[C1.3.2]");
  const bad = {
    outro_kit: [ok, "ia-na-pratica"],
    pagina_fechada: ["https://vendas.zevanory.api.br/hotmart/lucro-e-caixa?utm_source=bluesky", "lucro-e-caixa"],
    checkout_proprio: ["https://vendas.zevanory.api.br/comprar/ZEV-LCX-011", "lucro-e-caixa"],
    outra_oferta: ["https://pay.hotmart.com/L107979973K?off=zzzz1111", "lucro-e-caixa"],
    param_extra: ["https://pay.hotmart.com/L107979973K?off=ksb5di36&coupon=X", "lucro-e-caixa"],
    host_falso: ["https://pay.hotmart.com.evil.example/L107979973K?off=ksb5di36", "lucro-e-caixa"],
    http: ["http://vendas.zevanory.api.br/hotmart/lucro-e-caixa/ir", "lucro-e-caixa"],
    assinatura: ["https://pay.hotmart.com/X107980075B?off=4ydutio7", "conteudo-pronto"],
    utm_suja: ["https://vendas.zevanory.api.br/hotmart/lucro-e-caixa/ir?utm_source=<b>", "lucro-e-caixa"],
  };
  for (const [nome, [href, slug]] of Object.entries(bad)) assert.equal(isAuthorizedDirectLink(href, slug), false, "[C1.3.3] recusa: " + nome);
});

test("C1.4 interruptor próprio sales:direct:v1: aberto só com registro completo; qualquer falha = desligado", async () => {
  const env = (raw) => ({ ZEVANORY_PRIVATE_ARTIFACTS: { get: async (k) => (k === DIRECT_SWITCH_KEY ? raw : null) } });
  const rec = { open: true, at: "2026-11-29T18:00:00Z", by: "proprietário (Renan)", decision: "Ativo o C1 conforme a ordem de 29/11." };
  assert.equal((await readDirectSwitch(env(JSON.stringify(rec)))).open, true, "[C1.4.1]");
  assert.deepEqual((await readDirectSwitch(env(JSON.stringify(rec)))).products, KITS, "[C1.4.2]");
  for (const [nome, raw] of Object.entries({ ausente: null, json_invalido: "{", fechado: JSON.stringify({ ...rec, open: false }), sem_data: JSON.stringify({ ...rec, at: "ontem" }), sem_autor: JSON.stringify({ ...rec, by: "" }), sem_decisao: JSON.stringify({ ...rec, decision: "" }), string_true: JSON.stringify({ ...rec, open: "true" }) }))
    assert.equal((await readDirectSwitch(env(raw))).open, false, "[C1.4.3] desligado: " + nome);
  assert.equal((await readDirectSwitch({ ZEVANORY_PRIVATE_ARTIFACTS: { get: async () => { throw new Error("kv"); } } })).open, false, "[C1.4.4] erro de KV = desligado");
  assert.equal(directRecordOpen(null), false, "[C1.4.5]");
});

// Sales Worker com o núcleo falso: /api/sales/status, /api/sales/hotmart-status, /api/sales/direct-status e o funil.
function salesEnv({ full = false, hotmartProducts = [], direct = null } = {}) {
  const hits = [];
  // ASSETS falso: serve os arquivos reais de sales-public/ (404 para o resto), como o binding de produção.
  const ASSETS = { fetch: async (r) => { const pth = new URL(r.url).pathname; try { return new Response(readFileSync(new URL("../sales-public" + pth, import.meta.url)), { status: 200, headers: { "content-type": pth.endsWith(".html") ? "text/html; charset=utf-8" : "application/octet-stream" } }); } catch { return new Response("not found", { status: 404 }); } } };
  return { hits, env: { ASSETS, CORE: { fetch: async (u, init) => {
    const url = String(u);
    if (url.endsWith("/api/sales/status")) return new Response(JSON.stringify({ open: full }), { status: 200 });
    if (url.endsWith("/api/sales/hotmart-status")) return new Response(JSON.stringify({ open: hotmartProducts.length > 0, products: hotmartProducts }), { status: 200 });
    if (url.endsWith("/api/sales/direct-status")) return direct === "erro" ? new Response("x", { status: 500 }) : new Response(JSON.stringify(direct || { open: false, products: [] }), { status: 200 });
    if (url.startsWith("https://funnel.internal/hit")) { hits.push(JSON.parse(init.body)); return new Response("{}"); }
    return new Response("{}", { status: 404 });
  } } } };
}
const req = (path, ua = "Mozilla/5.0 (iPhone) Safari", method = "GET") => new Request("https://vendas.zevanory.api.br" + path, { method, headers: { "user-agent": ua, "accept-language": "pt-BR", "cf-connecting-ip": "203.0.113." + Math.floor(Math.random() * 200) } });
const ctx = () => { const p = []; return { waitUntil: (x) => p.push(x), done: () => Promise.all(p) }; };

test("C1.5 redirecionamento rastreado /hotmart/<kit>/ir: conta o clique e vai ao link direto; fechado = página de pausa", async () => {
  const on = { open: true, products: KITS };
  const { env, hits } = salesEnv({ direct: on }); const c = ctx();
  const r = await handleHotmartClick(req("/hotmart/lucro-e-caixa/ir?utm_source=bluesky&utm_medium=organic&utm_campaign=conteudo_20261129"), env, "lucro-e-caixa", c);
  await c.done();
  assert.equal(r.status, 302, "[C1.5.1]");
  assert.equal(r.headers.get("location"), "https://pay.hotmart.com/L107979973K?off=ksb5di36&src=bluesky_conteudo_20261129", "[C1.5.2] link direto canônico com a origem da campanha");
  assert.equal(hits.length, 1, "[C1.5.3] clique contado"); assert.equal(hits[0].metric, "hotmart_click", "[C1.5.4]"); assert.equal(hits[0].page, "lucro-e-caixa", "[C1.5.5]");
  assert.equal(hits[0].src, "bluesky", "[C1.5.6]"); assert.equal(hits[0].camp, "conteudo_20261129", "[C1.5.7]");
  assert.ok("asn" in hits[0] && "ua" in hits[0] && "al" in hits[0], "[C1.5.8] dados para o núcleo separar robô de pessoa");
  for (const [nome, cfg] of Object.entries({ interruptor_fechado: { direct: { open: false, products: [] } }, status_erro: { direct: "erro" }, kit_fora_da_lista: { direct: { open: true, products: ["ia-na-pratica"] } }, vendas_completas_abertas: { full: true, direct: on } })) {
    const s = salesEnv(cfg); const cc = ctx();
    const rr = await handleHotmartClick(req("/hotmart/lucro-e-caixa/ir"), s.env, "lucro-e-caixa", cc); await cc.done();
    assert.notEqual(rr.headers.get("location") || "", "https://pay.hotmart.com/L107979973K?off=ksb5di36&src=direto", "[C1.5.9] sem link direto: " + nome);
    if (nome !== "vendas_completas_abertas") { assert.equal(rr.status, 200, "[C1.5.10] página de pausa: " + nome); assert.match(await rr.text(), /Vendas pausadas/, "[C1.5.11] " + nome); }
  }
  const cp = await handleHotmartClick(req("/hotmart/conteudo-pronto/ir"), salesEnv({ direct: { open: true, products: [...KITS, "conteudo-pronto"] } }).env, "conteudo-pronto", ctx());
  assert.equal(cp.status, 404, "[C1.5.12] assinatura não tem rota de clique");
});

test("C1.6 Bluesky: com o C1 ativo o post leva o preço do kit e o caminho rastreado; sem ele, comportamento de vendas fechadas", () => {
  const entry = { day: "2026-11-29", angle: Object.keys({ educacao: 1 })[0], niche: "salão", product: { sku: "ZEV-LCX-011", name: "Lucro & Caixa" }, theme_id: "t" };
  let link;
  try { link = productLink(entry, "bluesky", { salesOpen: false, hotmartOpen: true, direct: true }); } catch (e) { link = null; }
  assert.equal(link, "https://vendas.zevanory.api.br/hotmart/lucro-e-caixa/ir?utm_source=bluesky&utm_medium=organic&utm_campaign=conteudo_20261129", "[C1.6.1]");
  assert.equal(productLink(entry, "bluesky", { salesOpen: false, hotmartOpen: false }), "https://vendas.zevanory.api.br/lucro-e-caixa?utm_source=bluesky&utm_medium=organic&utm_campaign=conteudo_20261129", "[C1.6.2] C1 desligado = página do produto (fechada)");
});

test("C1.7 blog: CTA rastreado só com o C1 ativo; página /hotmart/<kit> recusada no modo direct; preço do kit liberado", () => {
  const art = { product: "ZEV-LCX-011", day: "2026-11-29" };
  const direct = { full: false, hotmart: false, direct: true };
  assert.equal(blogCtaUrl(art, direct), "https://vendas.zevanory.api.br/hotmart/lucro-e-caixa/ir?utm_source=blog&utm_medium=organic&utm_campaign=blog_20261129", "[C1.7.1]");
  assert.equal(validBlogCta(blogCtaUrl(art, direct), art, direct), true, "[C1.7.2]");
  assert.equal(validBlogCta("https://vendas.zevanory.api.br/hotmart/lucro-e-caixa?utm_source=blog&utm_medium=organic&utm_campaign=blog_20261129", art, direct), false, "[C1.7.3]");
  assert.equal(validBlogCta(blogCtaUrl(art, direct), art, { full: false, hotmart: false, direct: false }), false, "[C1.7.4] desligado não aceita /ir");
  assert.match(blogCtaUrl(art, { full: false, hotmart: false, direct: false }), /\/material-gratuito\?/, "[C1.7.5] desligado = material gratuito");
  assert.deepEqual(salesLockReasons({ ...art, title: "Caixa", description: "Lucro & Caixa por R$ 147", body: "Veja: https://vendas.zevanory.api.br/hotmart/lucro-e-caixa/ir?utm_source=blog" }, direct), [], "[C1.7.6] preço e caminho do kit passam");
  assert.ok(salesLockReasons({ ...art, title: "x", description: "R$ 97 e https://vendas.zevanory.api.br/comprar/ZEV-IA-011", body: "" }, direct).length > 0, "[C1.7.7] outro preço e checkout próprio continuam barrados");
});

test("C1.8 lead rastreado: páginas de kit levam ao cadastro com ?produto=; o kit vira a origem do lead; LGPD e anti-robô mantidos", async () => {
  const { default: worker, leadPageFromReferer } = await import("../worker/sales-public-worker.mjs");
  const { interestFromPage } = await import("../worker/lead-magnet.mjs");
  // Páginas geradas: cada kit tem exatamente 1 link ao cadastro, com o próprio kit e UTM de lista de espera.
  for (const kit of KITS) {
    const html = readTextNormalized(new URL(`../sales-public/${kit}.html`, import.meta.url));
    const links = [...html.matchAll(/href="(\/material-gratuito\?[^"]*)" data-zev-lead="([^"]+)"/g)];
    assert.equal(links.length, 1, "[C1.8.1] " + kit);
    assert.equal(links[0][2], kit, "[C1.8.2] " + kit);
    assert.equal(links[0][1].replaceAll("&amp;", "&"), `/material-gratuito?produto=${kit}&utm_source=site&utm_medium=lista_espera&utm_campaign=${kit}`, "[C1.8.3] " + kit);
  }
  // Origem: só os 5 kits; outro valor ou outra página mantém o caminho de origem.
  const ref = (u) => leadPageFromReferer(new URL(u));
  assert.equal(ref("https://vendas.zevanory.api.br/material-gratuito?produto=lucro-e-caixa"), "/lucro-e-caixa", "[C1.8.4]");
  assert.equal(ref("https://vendas.zevanory.api.br/material-gratuito?produto=conteudo-pronto"), "/material-gratuito", "[C1.8.5]");
  assert.equal(ref("https://vendas.zevanory.api.br/material-gratuito?produto=%3Cscript%3E"), "/material-gratuito", "[C1.8.6]");
  assert.equal(ref("https://vendas.zevanory.api.br/calculadora-cmv?produto=lucro-e-caixa"), "/calculadora-cmv", "[C1.8.7]");
  assert.deepEqual(["/lucro-e-caixa", "/vendas-na-pratica", "/ia-na-pratica"].map(interestFromPage), ["caixa", "vendas", "ia"], "[C1.8.8] sequência certa por kit");
  // Ponta a ponta: o cadastro leva ao núcleo e-mail, consentimento e a página do kit; robô e honeypot não chegam ao núcleo.
  const sent = [];
  const env = { CORE: { fetch: async (u, init) => { if (String(u) === "https://leads.internal/subscribe") { sent.push(JSON.parse(init.body)); return new Response(JSON.stringify({ message: "Quase lá! Enviamos um link de confirmação para o seu e-mail." }), { status: 200 }); } return new Response("{}", { status: 200 }); } } };
  const post = (fields, ua = "Mozilla/5.0 (Linux; Android 14) Chrome/130 Mobile") => {
    const body = new URLSearchParams(fields);
    return worker.fetch(new Request("https://vendas.zevanory.api.br/material-gratuito/inscrever", { method: "POST", body, headers: { "content-type": "application/x-www-form-urlencoded", "user-agent": ua, referer: "https://vendas.zevanory.api.br/material-gratuito?produto=lucro-e-caixa&utm_source=site", "cf-connecting-ip": "203.0.113." + (sent.length + 10) } }), env, { waitUntil: () => {} });
  };
  const ok = await post({ email: "pessoa@example.com", nome: "Ana", consentimento: "sim" });
  assert.equal(ok.status, 200, "[C1.8.9]");
  assert.deepEqual(sent, [{ email: "pessoa@example.com", name: "Ana", consent: true, page: "/lucro-e-caixa" }], "[C1.8.10]");
  await post({ email: "robo@example.com", consentimento: "sim", website: "http://spam" });
  const bot = await post({ email: "robo2@example.com", consentimento: "sim" }, "curl/8.5");
  assert.equal(bot.status, 403, "[C1.8.11] automação recusada");
  assert.equal(sent.length, 1, "[C1.8.12] honeypot e robô não chegam ao núcleo");
});

test("C1.9 destino inviolável: nenhum parâmetro, caminho ou cabeçalho externo muda o link direto; kit = produto = oferta", async () => {
  const { default: worker } = await import("../worker/sales-public-worker.mjs");
  const on = { open: true, products: KITS };
  const ALLOW_P = Object.fromEntries(ALLOW.products.filter((p) => p.kind === "kit").map((p) => [p.slug, p]));
  const CANON = /^https:\/\/pay\.hotmart\.com\/([A-Z0-9]+)\?off=([a-z0-9]+)&src=([a-z0-9_-]{1,40})$/;
  const attacks = ["", "?url=https://evil.example", "?redirect=https%3A%2F%2Fevil.example", "?next=//evil.example", "?off=hackoff&checkout=X1",
    "?src=https://evil.example", "?utm_source=https://evil.example&utm_campaign=%0d%0aLocation:%20https://evil.example",
    "?utm_source=bluesky&utm_campaign=" + "a".repeat(300), "?utm_source=..%2F..%2Fevil", "?hotmart=Y107979937I&off=8mg88sdd", "#frag"];
  let n = 0;
  for (const kit of KITS) for (const q of attacks) {
    const { env } = salesEnv({ direct: on }); const c = ctx();
    const r = await worker.fetch(new Request("https://vendas.zevanory.api.br/hotmart/" + kit + "/ir" + q, { headers: { "user-agent": "Mozilla/5.0 (iPhone) Safari", host: "evil.example", referer: "https://evil.example/x", "x-forwarded-host": "evil.example" } }), env, c);
    await c.done();
    assert.equal(r.status, 302, `[C1.9.1] ${kit}${q}`);
    const m = String(r.headers.get("location")).match(CANON);
    assert.ok(m, `[C1.9.2] destino fora da forma canônica: ${kit}${q} -> ${r.headers.get("location")}`);
    assert.equal(m[1], ALLOW_P[kit].checkout_code, `[C1.9.3] produto do próprio kit: ${kit}${q}`);
    assert.equal(m[2], ALLOW_P[kit].offer, `[C1.9.4] oferta do próprio kit: ${kit}${q}`);
    assert.equal(r.headers.get("referrer-policy"), "no-referrer", "[C1.9.5]");
    n++;
  }
  assert.equal(n, KITS.length * attacks.length);
  // Caminhos fora da forma exata nunca redirecionam para a Hotmart.
  for (const path of ["/hotmart/LUCRO-E-CAIXA/ir", "/hotmart/lucro-e-caixa/ir/x", "/hotmart/kit-inexistente/ir", "/hotmart/conteudo-pronto/ir", "/hotmart/lucro-e-caixa/../ia-na-pratica/ir", "/hotmart/lucro-e-caixa%2Fir", "//evil.example/hotmart/lucro-e-caixa/ir", "/ir"]) {
    const { env } = salesEnv({ direct: on }); const c = ctx();
    const r = await worker.fetch(new Request("https://vendas.zevanory.api.br" + path, { headers: { "user-agent": "Mozilla/5.0 (iPhone) Safari" } }), env, c);
    await c.done();
    const loc = r.headers.get("location") || "";
    const normalized = new URL("https://vendas.zevanory.api.br" + path).pathname; // como o Request normaliza
    if (/^\/hotmart\/(ia-na-pratica|vendas-na-pratica|lucro-e-caixa|combo-ia-vendas|negocio-completo)\/ir\/?$/.test(normalized)) {
      // A URL normalizada pelo próprio Request é um caminho válido de outro kit: o destino é o do kit normalizado.
      assert.match(loc, CANON, "[C1.9.6] " + path); continue;
    }
    assert.doesNotMatch(loc, /hotmart\.com|evil/, `[C1.9.7] ${path} -> ${r.status} ${loc}`);
  }
});

test("C1.10 interruptor C1 desligado (ou vendas completas abertas) bloqueia todo acesso comercial intermediado, nos 5 kits", async () => {
  const { default: worker } = await import("../worker/sales-public-worker.mjs");
  const cases = { desligado: { direct: { open: false, products: [] } }, ausente: {}, erro_status: { direct: "erro" }, lista_vazia: { direct: { open: true, products: [] } }, vendas_completas_abertas: { full: true, direct: { open: true, products: KITS } } };
  for (const [nome, cfg] of Object.entries(cases)) for (const kit of KITS) {
    const s = salesEnv(cfg); const c = ctx();
    const r = await worker.fetch(req("/hotmart/" + kit + "/ir?utm_source=bluesky"), s.env, c); await c.done();
    assert.doesNotMatch(r.headers.get("location") || "", /pay\.hotmart\.com/, `[C1.10.1] ${nome}/${kit}`);
    assert.equal(s.hits.filter((h) => h.metric === "hotmart_click").length, 0, `[C1.10.2] nenhum clique comercial contado: ${nome}/${kit}`);
    if (nome !== "vendas_completas_abertas") assert.match(await r.text(), /Vendas pausadas/, `[C1.10.3] ${nome}/${kit}`);
  }
  // Núcleo: o estado efetivo exige o interruptor aberto E as duas travas do site fechadas.
  const { directModeActive } = await import("../worker/hotmart-direct.mjs");
  assert.equal(directModeActive({ full: false, hotmart: false, switchOpen: true }), true, "[C1.10.4]");
  for (const st of [{ full: true, hotmart: false, switchOpen: true }, { full: false, hotmart: true, switchOpen: true }, { full: false, hotmart: false, switchOpen: false }, { full: false, hotmart: false }]) assert.equal(directModeActive(st), false, "[C1.10.5] " + JSON.stringify(st));
  // Vitrine e checkout próprio continuam fechados com o C1 ligado: /comprar e a página /hotmart/<kit> não vendem.
  for (const path of ["/comprar/ZEV-LCX-011", "/hotmart/lucro-e-caixa"]) {
    const s = salesEnv({ direct: { open: true, products: KITS } }); const c = ctx();
    const r = await worker.fetch(req(path), s.env, c); await c.done();
    assert.doesNotMatch(r.headers.get("location") || "", /pay\.hotmart\.com|mercadopago/, "[C1.10.6] " + path);
    assert.doesNotMatch(await r.text(), /href="https:\/\/pay\.hotmart\.com/, "[C1.10.7] " + path);
  }
});

test("C1.11 métricas indisponíveis não impedem a compra legítima; a validação comercial continua obrigatória", async () => {
  const { default: worker } = await import("../worker/sales-public-worker.mjs");
  const on = { open: true, products: KITS };
  const CANON = "https://pay.hotmart.com/L107979973K?off=ksb5di36&src=bluesky";
  // Serviço de métricas fora do ar de 4 formas: exceção, 500, resposta pendurada e waitUntil quebrado.
  const modes = {
    excecao: async () => { throw new TypeError("metrics down"); },
    http_500: async () => new Response("x", { status: 500 }),
    pendurada: () => new Promise(() => {}),
  };
  for (const [nome, hit] of Object.entries(modes)) {
    const base = salesEnv({ direct: on }).env;
    const env = { ...base, CORE: { fetch: (u, i) => (String(u).startsWith("https://funnel.internal/hit") ? hit() : base.CORE.fetch(u, i)) } };
    const c = ctx();
    const r = await Promise.race([worker.fetch(req("/hotmart/lucro-e-caixa/ir?utm_source=bluesky"), env, c), new Promise((res) => setTimeout(() => res("timeout"), 3000))]);
    assert.notEqual(r, "timeout", "[C1.11.1] a resposta não espera as métricas: " + nome);
    assert.equal(r.status, 302, "[C1.11.2] " + nome); assert.equal(r.headers.get("location"), CANON, "[C1.11.3] " + nome);
  }
  { const env = salesEnv({ direct: on }).env; const r = await worker.fetch(req("/hotmart/lucro-e-caixa/ir?utm_source=bluesky"), env, { waitUntil: () => { throw new Error("waitUntil indisponível"); } });
    assert.equal(r.status, 302, "[C1.11.4] waitUntil quebrado não barra a compra"); }
  // A validação comercial NÃO é dispensada: sem a leitura do interruptor (núcleo fora do ar) não há link direto.
  const down = { ...salesEnv({ direct: on }).env, CORE: { fetch: async () => { throw new TypeError("core down"); } } };
  const r = await worker.fetch(req("/hotmart/lucro-e-caixa/ir?utm_source=bluesky"), down, ctx());
  assert.doesNotMatch(r.headers.get("location") || "", /pay\.hotmart\.com/, "[C1.11.5] núcleo indisponível = fechado (falha fechada)");
});
