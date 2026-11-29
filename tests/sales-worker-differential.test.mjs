// Sol 232 (#914): functional audit of the sales Worker changes, isolated from the design.
// The gh-pages Worker is rebuilt by reverse-applying #914's two hunks to the current file and proven
// byte-identical to the gh-pages blob (git blob id pinned below). Both Workers then answer the SAME
// request matrix (every public route, unknown paths, /api/*, /comprar/*, /assinar, /hotmart, assets,
// robots/sitemap, the tombstone, /health; GET and HEAD; sales closed AND open) and the test asserts
// the only differences are the intended ones:
//   1. unknown PAGE paths: designed /404.html, status 404, noindex, no-store (was a plain 404);
//   2. the Hotmart variant (only served while sales are open) rewrites the new list items.
// NC-017 (tests/helpers/sales-worker-nc017-hunks.mjs, reverse-applied first and pinned to the 81d637e blob) adds:
//   3. DEC-04: /conteudo-pronto and /assinar/conteudo-pronto are 404 noindex no-store, no redirect, same security headers;
//   4. DEC-05: /comprar/<SKU> never opens an own checkout (closed: notice page; open: 302 only to /hotmart/<slug>);
//   5. DEC-02: open product pages differ only in the JSON-LD Offer price.
// Everything else (status, every header incl. CSP/security headers, body bytes) is identical.
// Documented in docs/evidence/sales-ux/worker-changes.md.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, rmSync, readdirSync, existsSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readTextNormalized } from "./helpers/text.mjs";
import { NC017_SALES_WORKER_HUNKS, NC017_BASE_BLOB } from "./helpers/sales-worker-nc017-hunks.mjs";
import { reverseHotmartMode, HOTMART_MODE_WORKER_BLOB, HOTMART_MODE_BASE_BLOB } from "./helpers/sales-worker-hotmart-mode-hunks.mjs";
import { reverseFunilClique, FUNIL_CLIQUE_WORKER_BLOB, FUNIL_CLIQUE_BASE_BLOB } from "./helpers/sales-worker-funil-clique-hunks.mjs";
import { reverseD12, D12_PREVIOUS_WORKER_BLOB } from "./helpers/sales-worker-d12-hunks.mjs";
import { reverseC1, C1_PREVIOUS_WORKER_BLOB } from "./helpers/sales-worker-c1-hunks.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const PUB = join(ROOT, "sales-public");
// git rev-parse origin/gh-pages:worker/sales-public-worker.mjs at the base of #914 (gh-pages 5bb6b552) was
// 9e7e708aac4e7ea28de07a410bfcd44e9df71a68. #893 (funnel v2) changes this Worker on a branch that also starts at
// 5bb6b552, so once it is merged the pre-#914 Worker is the #893 one: reverse-applying #914's two hunks must give
// exactly git rev-parse 4dce12c3:worker/sales-public-worker.mjs (#893 head before merging #914), pinned below.
const GH_PAGES_BLOB = "86c5337c33588b50012266698c9dd0d18300e237";
// Modo Hotmart (roteiro v5.0, Nível 1): o Worker atual = Worker P03 + hunks do modo Hotmart. Os hunks são revertidos
// primeiro (cada um exatamente uma vez) e o resultado tem de ser o blob P03 pinado abaixo; o comportamento do modo
// Hotmart é provado em tests/sales-hotmart-mode.test.mjs.
// Funil (GPT-6, 15/11/2026): o Worker atual = Worker do modo Hotmart + hunks da rota de clique; revertidos primeiro.
// D12 (19/11/2026): o Worker atual = Worker do funil + hunks do interruptor por produto; revertidos primeiro.
// C1 (29/11/2026): o Worker atual = Worker do D12 + hunks dos links diretos autorizados; revertidos primeiro.
const C1_SRC = readTextNormalized(join(ROOT, "worker/sales-public-worker.mjs"));
const D12_SRC = reverseC1(C1_SRC);
const FUNIL_CLIQUE_SRC = reverseD12(D12_SRC);
const HOTMART_MODE_SRC = reverseFunilClique(FUNIL_CLIQUE_SRC);
const CANDIDATE_SRC = reverseHotmartMode(HOTMART_MODE_SRC);
// P03 O2: /index.html (cópia física do catálogo) é servido como a página solucoes, para o interruptor de
// vendas também reescrevê-lo. Fora da matriz deste teste (index.html é excluído das páginas); o hunk é
// revertido aqui e o arquivo resultante tem de ser exatamente o candidato R124 pinado abaixo.
const P03_INDEX_ALIAS_WORKER_BLOB="6a497854832d63b2f255d4561aa06ca64d9f6848";
const P03_INDEX_ALIAS_HUNK='  // P03 O2: /index.html (physical copy of the catalog, canonical /solucoes) is the catalog page too, so the\n  // sales switch rewrites it like /solucoes; served raw it kept "vendas fechadas" even with sales open.\n  else if(url.pathname==="/index.html") { url.pathname="/solucoes.html"; page="solucoes"; }\n';
const NEW_SRC = CANDIDATE_SRC.split(P03_INDEX_ALIAS_HUNK).length === 2 ? CANDIDATE_SRC.replace(P03_INDEX_ALIAS_HUNK, "") : CANDIDATE_SRC;
const R124_CHAT_WORKER_BLOB="41b16c3aca1b27d0dd5e5ebee4c771850cd2b183";
const R124_CHAT_PAGES_CURRENT="// R120 DEC-20: all informational sales HTML routes, still OFF unless both Workers explicitly enable chat.\nexport const SITE_CHAT_PAGES=Object.freeze(new Set([...htmlRoutes]));";
const R124_CHAT_PAGES_PREVIOUS="export const SITE_CHAT_PAGES=Object.freeze(new Set([\"solucoes\",\"ia-na-pratica\",\"vendas-na-pratica\",\"lucro-e-caixa\",\"combo-ia-vendas\",\"negocio-completo\",\"conteudo-pronto\",\"termos\",\"privacidade\",\"reembolso\"]));";
const R124_CHAT_ONLY_CSP="  // R124: enable Turnstile only on a page actually serving the chat; OFF retains the exact historical CSP.\n  if(response.status===200&&page&&shouldInjectSiteChat(page,env)){\n    headers.set(\"content-security-policy\",CSP\n      .replace(\"https://static.cloudflareinsights.com\",\"https://static.cloudflareinsights.com https://challenges.cloudflare.com\")\n      .replace(\"https://*.mercadopago.com.br\",\"https://*.mercadopago.com.br https://challenges.cloudflare.com\"));\n  }\n";

const HUNK_HOTMART_NEW = `  // Design PR: the hero payment facts are a list (no "·" chain); each item has its Hotmart wording.
  ["Pagamento processado pelo Mercado Pago (Pix ou cartão)","Pagamento processado pela Hotmart (Pix, cartão ou boleto)"],
  [\`Entrega por e-mail em \${DELIVERY_72H}\`,"Acesso por e-mail após a confirmação do pagamento"],
  ["<strong>Pagamento</strong><span>processado pelo Mercado Pago","<strong>Pagamento</strong><span>processado pela Hotmart"],
`;
const HUNK_HOTMART_OLD = `  [\`Pagamento pelo Mercado Pago (Pix ou cartão) · entrega por e-mail em \${DELIVERY_72H} · arrependimento em 7 dias corridos.\`,"Pagamento pela Hotmart (Pix, cartão ou boleto) · acesso por e-mail após a confirmação · arrependimento em 7 dias corridos."],
`;
const HUNK_404 = `  // Designed 404 for unknown PAGE paths (no file extension); asset 404s stay plain. Never cached.
  if(response.status===404&&!page&&(request.method==="GET"||request.method==="HEAD")&&!/\\.[a-z0-9]{1,8}$/i.test(url.pathname)){
    const nf=await env.ASSETS.fetch(new Request(new URL("/404.html",request.url),{method:"GET"}));
    if(nf.status===200) return new Response(request.method==="HEAD"?null:nf.body,{status:404,headers:applySecurityHeaders(new Headers({"content-type":"text/html; charset=utf-8","cache-control":"no-store","x-robots-tag":"noindex"}))});
  }
`;
const gitBlob = (s) => { const b = Buffer.from(s, "utf8"); return createHash("sha1").update(`blob ${b.length}\0`).update(b).digest("hex"); };

async function loadWorkers() {
  // NC-017 first: reverse its exact hunks to get the Worker at 81d637e (pinned), then #914's two hunks.
  assert.equal(gitBlob(D12_SRC),C1_PREVIOUS_WORKER_BLOB,"C1 reverse-applied file is the gh-pages Worker (e5a2f80e)");
  assert.equal(gitBlob(FUNIL_CLIQUE_SRC),D12_PREVIOUS_WORKER_BLOB,"D12 reverse-applied file is the gh-pages Worker");
  assert.equal(gitBlob(FUNIL_CLIQUE_SRC),FUNIL_CLIQUE_WORKER_BLOB,"funil-clique candidate blob hash pinned");
  assert.equal(FUNIL_CLIQUE_BASE_BLOB,HOTMART_MODE_WORKER_BLOB,"funil-clique hunks start from the Hotmart-mode Worker");
  assert.equal(gitBlob(HOTMART_MODE_SRC),HOTMART_MODE_WORKER_BLOB,"Hotmart-mode candidate blob hash pinned");
  assert.equal(HOTMART_MODE_BASE_BLOB,P03_INDEX_ALIAS_WORKER_BLOB,"Hotmart-mode hunks start from the P03 Worker");
  assert.equal(gitBlob(CANDIDATE_SRC),P03_INDEX_ALIAS_WORKER_BLOB,"P03 exact candidate blob hash pinned");
  assert.equal(CANDIDATE_SRC.split(P03_INDEX_ALIAS_HUNK).length,2,"exactly one P03 /index.html alias hunk");
  assert.equal(gitBlob(NEW_SRC),R124_CHAT_WORKER_BLOB,"R124 exact candidate blob hash pinned");
  let baseSrc=NEW_SRC;
  assert.equal(baseSrc.split(R124_CHAT_ONLY_CSP).length,2,"exactly one conditional chat CSP hunk");
  baseSrc=baseSrc.replace(R124_CHAT_ONLY_CSP,"");
  assert.equal(baseSrc.split(R124_CHAT_PAGES_CURRENT).length,2,"exactly one chat page-list hunk");
  baseSrc=baseSrc.replace(R124_CHAT_PAGES_CURRENT,R124_CHAT_PAGES_PREVIOUS);
  for (const [cur, prev] of NC017_SALES_WORKER_HUNKS) {
    assert.equal(baseSrc.split(cur).length, 2, "NC-017 hunk present exactly once: " + cur.slice(0, 60));
    baseSrc = baseSrc.replace(cur, () => prev);
  }
  assert.equal(gitBlob(baseSrc), NC017_BASE_BLOB, "NC-017 reverse-applied file is byte-identical to the Worker at 81d637e (no other change)");
  assert.equal(baseSrc.split(HUNK_HOTMART_NEW).length, 2, "Hotmart hunk present exactly once");
  assert.equal(baseSrc.split(HUNK_404).length, 2, "404 hunk present exactly once");
  const oldSrc = baseSrc.replace(HUNK_HOTMART_NEW, HUNK_HOTMART_OLD).replace(HUNK_404, "");
  assert.equal(gitBlob(oldSrc), GH_PAGES_BLOB, "reverse-applied file is byte-identical to the gh-pages Worker (no other change)");
  const tmp = join(ROOT, "worker", `.gh-pages-sales-worker-${process.pid}-${Date.now()}.mjs`);
  writeFileSync(tmp, oldSrc);
  try {
    const OLD = (await import(pathToFileURL(tmp).href)).default;
    const NEW = (await import(pathToFileURL(join(ROOT, "worker/sales-public-worker.mjs")).href)).default;
    return { OLD, NEW };
  } finally { rmSync(tmp, { force: true }); }
}

const TYPES = { html: "text/html; charset=utf-8", css: "text/css", js: "text/javascript", webp: "image/webp", avif: "image/avif", woff2: "font/woff2", txt: "text/plain", xml: "application/xml" };
const ASSETS = { fetch: async (req) => {
  const p = decodeURIComponent(new URL(req.url).pathname).slice(1), f = join(PUB, p);
  if (!p || !existsSync(f) || statSync(f).isDirectory()) return new Response("Not found", { status: 404 });
  return new Response(readFileSync(f), { status: 200, headers: { "content-type": TYPES[p.split(".").pop()] || "application/octet-stream" } });
} };
// D12: "aberto" nesta matriz = interruptor completo E canal Hotmart com os 5 kits (as rotas /hotmart passaram a ler só o canal).
const envFor = (open) => ({ ASSETS, CORE: { fetch: async (u) => { const p = String(u?.url || u);
  if (p.endsWith("/api/sales/status")) return new Response(JSON.stringify({ open }), { status: 200 });
  if (p.endsWith("/api/sales/hotmart-status")) return new Response(JSON.stringify(open ? { open: true, channel: "hotmart", products: ["combo-ia-vendas", "ia-na-pratica", "lucro-e-caixa", "negocio-completo", "vendas-na-pratica"] } : { open: false }), { status: 200 });
  return new Response("{}", { status: 200 }); } } });
const ctx = { waitUntil() {} };

function matrix() {
  const pages = readdirSync(PUB).filter((f) => f.endsWith(".html") && f !== "index.html" && f !== "404.html").map((f) => "/" + f.slice(0, -5));
  const css = readdirSync(join(PUB, "assets")).find((f) => /^product\.[0-9a-f]{10}\.css$/.test(f));
  const prev = readdirSync(join(PUB, "assets/previews")).find((f) => f.endsWith(".webp"));
  return [...new Set(["/", ...pages, ...pages.slice(0, 5).map((p) => p + "/"),
    "/pagina-que-nao-existe", "/nao/existe/", "/solucoes/extra", "/x",
    "/api/sales/status", "/api/qualquer", "/admin",
    "/comprar/ZEV-IA-011", "/comprar/ZEV-NGC-011", "/comprar/NAOEXISTE", "/comprar/", "/%63omprar/ZEV-IA-011",
    "/assinar/conteudo-pronto", "/hotmart/ia-na-pratica", "/hotmart/negocio-completo", "/reembolso/solicitar",
    `/assets/${css}`, `/assets/previews/${prev}`, "/assets/nao-existe.0123456789.css", "/product.css",
    "/robots.txt", "/sitemap.xml", "/whatsapp-contact.js", "/llms.txt", "/brand/favicon.svg", "/health", "/arbm-sist"])];
}

async function snap(worker, path, method, open) {
  const res = await worker.fetch(new Request("https://vendas.zevanory.api.br" + path, { method, headers: { "user-agent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/129.0" } }), envFor(open), ctx);
  const headers = {}; res.headers.forEach((v, k) => { headers[k] = v; });
  const body = method === "HEAD" ? "" : Buffer.from(await res.arrayBuffer()).toString("base64");
  return { status: res.status, headers, body };
}

const SEC = ["content-security-policy", "strict-transport-security", "x-content-type-options", "x-frame-options", "referrer-policy", "permissions-policy", "cross-origin-opener-policy", "cross-origin-resource-policy"];
// NC-017 DEC-02: the only change on open product pages is the JSON-LD Offer price (data/products.json).
const DEC02 = { "/ia-na-pratica": [197, 97], "/vendas-na-pratica": [197, 97], "/lucro-e-caixa": [247, 147], "/combo-ia-vendas": [297, 157], "/negocio-completo": [397, 247] };
const CP_ROUTES = new Set(["/conteudo-pronto", "/assinar/conteudo-pronto"]);
const BUY_ROUTES = /^\/(comprar|%63omprar)\/ZEV-[A-Z]+-011$/;
const html64 = (r) => Buffer.from(r.body, "base64").toString();
const C1_LEAD_ALT_RE = /<p class="lead-alt">[^<]*<a href="\/material-gratuito\?[^"]*" data-zev-lead="[a-z-]+">[^<]*<\/a>\.<\/p>/g;
// NC-017 intended differences (DEC-02, DEC-04, DEC-05). Returns a label when handled; asserts the guarantee.
function nc017Intended(path, method, open, a, b, key) {
  if (CP_ROUTES.has(path)) {
    // DEC-04: Conteúdo Pronto hidden: 404, noindex, no-store, no redirect to any checkout, same security headers.
    assert.equal(b.status, 404, key); assert.equal(b.headers.location, undefined, key);
    assert.match(b.headers["x-robots-tag"], /noindex/, key); assert.match(b.headers["cache-control"], /no-store/, key);
    for (const h of SEC) assert.equal(b.headers[h], a.headers[h], `${key}: ${h}`);
    if (method === "GET") assert.doesNotMatch(html64(b), /pay\.hotmart|\/assinar\/|R\$/, key);
    return "cp";
  }
  if (BUY_ROUTES.test(path)) {
    // DEC-05: the own buy route never creates a Mercado Pago checkout; open => only the gated Hotmart variant.
    for (const h of SEC) assert.equal(b.headers[h], a.headers[h], `${key}: ${h}`);
    assert.match(b.headers["x-robots-tag"], /noindex/, key); assert.match(b.headers["cache-control"], /no-store/, key);
    if (open) {
      assert.equal(b.status, 302, key); assert.match(b.headers.location, /^\/hotmart\/[a-z-]+$/, key);
    } else {
      assert.equal(b.status, a.status, key); assert.equal(b.headers.location, undefined, key);
      if (method === "GET") { const h = html64(b); assert.match(h, /Vendas abrem em breve/, key); assert.doesNotMatch(h, /href="[^"]*(\/comprar\/|pay\.|mercadopago)/, key); }
    }
    return "dec05";
  }
  if (open && method === "GET" && DEC02[path]) {
    assert.equal(b.status, a.status, key); assert.deepEqual(b.headers, a.headers, key + ": headers identical");
    const [was, now] = DEC02[path];
    assert.equal(html64(b).split(`"price":"${now}.00"`).join(`"price":"${was}.00"`), html64(a), key + ": only the DEC-02 Offer price differs");
    return "dec02";
  }
  return null;
}

const isUnknownPage = (p) => ["/pagina-que-nao-existe", "/nao/existe/", "/solucoes/extra", "/x"].includes(p);

test("differential: gh-pages Worker vs #914 Worker — only the intended differences", async () => {
  const { OLD, NEW } = await loadWorkers();
  const diffs = [];
  let compared = 0, c1Lead = 0;
  for (const open of [false, true]) for (const method of ["GET", "HEAD"]) for (const path of matrix()) {
    let [a, b] = [await snap(OLD, path, method, open), await snap(NEW, path, method, open)];
    compared++;
    // C1 (29/11/2026): a alternativa de cadastro (p.lead-alt, data-zev-lead) só existe com vendas fechadas; com vendas
    // abertas o Worker novo a remove e o antigo não. Única diferença tolerada aqui: o Worker novo não pode mantê-la.
    if (open && method === "GET") {
      const ah = html64(a), stripped = ah.replace(C1_LEAD_ALT_RE, "");
      if (stripped !== ah) { assert.doesNotMatch(html64(b), /data-zev-lead=/, `open GET ${path}: lead-alt removido`); a = { ...a, body: Buffer.from(stripped).toString("base64") }; c1Lead++; }
    }
    const same = a.status === b.status && JSON.stringify(a.headers) === JSON.stringify(b.headers) && a.body === b.body;
    if (same) continue;
    const key = `${open ? "open" : "closed"} ${method} ${path}`;
    if (isUnknownPage(path)) {
      assert.equal(a.status, 404, key + ": was 404"); assert.equal(b.status, 404, key + ": still 404");
      assert.equal(b.headers["cache-control"], "no-store", key); assert.match(b.headers["x-robots-tag"], /noindex/, key);
      assert.equal(b.headers["content-security-policy"], a.headers["content-security-policy"] || b.headers["content-security-policy"], key);
      if (method === "GET") assert.match(Buffer.from(b.body, "base64").toString(), /Esta página não existe\./, key);
      diffs.push("404:" + key); continue;
    }
    if (open && method === "GET" && path.startsWith("/hotmart/")) {
      assert.equal(a.status, b.status, key); assert.deepEqual(a.headers, b.headers, key + ": headers identical");
      const html = Buffer.from(b.body, "base64").toString();
      assert.match(html, /Pagamento processado pela Hotmart \(Pix à vista ou cartão\)/, key);
      assert.match(html, /<strong>Pagamento<\/strong><span>processado pela Hotmart/, key);
      assert.doesNotMatch(html.replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/g, ""), /Mercado Pago|pedir-reembolso|entrega\/reenviar/, key);
      assert.doesNotMatch(html, /boleto|peça em a Hotmart|72 horas/i, key + ": DEC-01 v3 (sem boleto) e nenhuma reescrita quebrada");
      diffs.push("hotmart:" + key); continue;
    }
    const nc = nc017Intended(path, method, open, a, b, key);
    if (nc) { diffs.push(nc + ":" + key); continue; }
    assert.fail(`unexpected difference at ${key}: status ${a.status}->${b.status}`);
  }
  assert.ok(compared > 300, "matrix size " + compared);
  assert.ok(c1Lead >= 5, "C1: as 5 páginas de kit têm a alternativa de cadastro que o modo aberto remove: " + c1Lead);
  assert.ok(diffs.some((d) => d.startsWith("404:")) && diffs.some((d) => d.startsWith("hotmart:")), "both intended differences observed");
  for (const k of ["cp:", "dec05:", "dec02:"]) assert.ok(diffs.some((d) => d.startsWith(k)), "NC-017 intended difference observed: " + k);
  console.log(`SALES_WORKER_DIFFERENTIAL compared=${compared} intended_differences=${diffs.length}`);
});

test("(a) 404 only for unknown page paths; known routes, /api, /comprar, assets, tombstone, robots/sitemap/legal unchanged", async () => {
  const { NEW } = await loadWorkers();
  for (const p of ["/pagina-que-nao-existe", "/x"]) {
    const r = await snap(NEW, p, "GET", false);
    assert.equal(r.status, 404); assert.equal(r.headers["cache-control"], "no-store"); assert.match(r.headers["x-robots-tag"], /noindex/);
  }
  for (const [p, status] of [["/termos", 200], ["/privacidade", 200], ["/reembolso", 200], ["/robots.txt", 200], ["/sitemap.xml", 200], ["/whatsapp-contact.js", 200], ["/api/qualquer", 404], ["/assets/nao-existe.0123456789.css", 404]]) {
    const r = await snap(NEW, p, "GET", false);
    assert.equal(r.status, status, p);
    if (status === 404) assert.notEqual(r.headers["x-robots-tag"], "noindex", p + ": not the designed 404");
  }
});

test("(c) sales closed: no buy CTA, /comprar link, checkout or InStock on any page served by the Worker", async () => {
  const { NEW } = await loadWorkers();
  for (const path of matrix().filter((p) => !/\.[a-z0-9]+$/.test(p) && !p.startsWith("/api") && !p.startsWith("/comprar") && !p.startsWith("/assinar") && !p.startsWith("/hotmart"))) {
    const r = await snap(NEW, path, "GET", false);
    const html = Buffer.from(r.body, "base64").toString();
    assert.doesNotMatch(html, /href="[^"]*\/(comprar|assinar|hotmart)\/|pay\.hotmart\.com|schema\.org\/InStock|>\s*Comprar agora/, path);
  }
});

test("(e) security headers and CSP byte-identical to gh-pages on pages, assets and checkout routes", async () => {
  const { OLD, NEW } = await loadWorkers();
  for (const p of ["/solucoes", "/ia-na-pratica", "/termos", "/comprar/ZEV-IA-011", "/assinar/conteudo-pronto", "/hotmart/ia-na-pratica", "/whatsapp-contact.js", "/robots.txt"]) {
    const [a, b] = [await snap(OLD, p, "GET", false), await snap(NEW, p, "GET", false)];
    for (const h of SEC) assert.equal(b.headers[h], a.headers[h], `${p}: ${h}`);
  }
});

test("(b) base page and Hotmart variant carry the same Hotmart payment and DEC-06 immediate-download delivery (DEC-05/DEC-06)", async () => {
  const { NEW } = await loadWorkers();
  const page = Buffer.from((await snap(NEW, "/ia-na-pratica", "GET", true)).body, "base64").toString();
  // NC-019: phase one sells only via Hotmart, so the base page states it. DEC-06: delivery is the immediate full
  // download in the Hotmart purchase area on the base page too, so HOTMART_TEXT rewrites nothing.
  const LDX = /<script type="application\/ld\+json">[\s\S]*?<\/script>/g;
  const DEC06 = /<li>Acesso imediato e integral para download na sua área de compras da Hotmart após a aprovação do pagamento<\/li>/;
  assert.match(page, /<li>Pagamento processado pela Hotmart \(Pix à vista ou cartão\)<\/li>/);
  assert.match(page, DEC06);
  assert.doesNotMatch(page.replace(LDX, ""), /Mercado Pago/);
  assert.doesNotMatch(page, /192 horas|cinco downloads|link (pessoal|individual)/);
  const hot = await snap(NEW, "/hotmart/ia-na-pratica", "GET", true);
  assert.equal(hot.status, 200, "Hotmart variant served while open (never vacuous)");
  {
    const h = Buffer.from(hot.body, "base64").toString();
    assert.match(h, /<li>Pagamento processado pela Hotmart \(Pix à vista ou cartão\)<\/li>/);
    assert.match(h, DEC06);
    assert.doesNotMatch(h, /192 horas|cinco downloads|link (pessoal|individual)|entrega\/reenviar/);
  }
});

test("(d) checkout and purchase routes return exactly what gh-pages returned (closed and open)", async () => {
  const { OLD, NEW } = await loadWorkers();
  for (const open of [false, true]) for (const p of ["/comprar/ZEV-IA-011", "/comprar/ZEV-NGC-011", "/comprar/NAOEXISTE", "/comprar/", "/%63omprar/ZEV-IA-011", "/assinar/conteudo-pronto", "/reembolso/solicitar", "/api/sales/status"]) {
    const [a, b] = [await snap(OLD, p, "GET", open), await snap(NEW, p, "GET", open)], key = `${open ? "open" : "closed"} GET ${p}`;
    if (nc017Intended(p, "GET", open, a, b, key)) continue;  // DEC-04/DEC-05, asserted fail-closed above
    assert.deepEqual(b, a, key);
  }
});
