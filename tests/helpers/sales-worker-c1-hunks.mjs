// C1 (29/11/2026, "ORDEM MESTRE DE EXECUÇÃO — RODADA 2", item 4): links diretos autorizados com a vitrine fechada.
// Hunks exatos revertidos pelo teste diferencial para reconstruir o Worker anterior (blob pinado = gh-pages e5a2f80e).
// O comportamento novo (rota /hotmart/<kit>/ir com o interruptor sales:direct:v1) é provado em tests/hotmart-direct.test.mjs;
// com o interruptor fechado (como na matriz do diferencial) o Worker responde exatamente como antes.
export const C1_PREVIOUS_WORKER_BLOB = "915490671e0986cc3507e951e84a6242b25a7099";
export const C1_HUNKS = Object.freeze([
[
"import {cpSalesEnabled,isCpPublicRoute,cpClosedResponse,isMpPhase1CheckoutEnabled} from \"./nc015-sales-scope.mjs\";\n",
"import {cpSalesEnabled,isCpPublicRoute,cpClosedResponse,isMpPhase1CheckoutEnabled} from \"./nc015-sales-scope.mjs\";\nimport { DIRECT_SLUGS, directCheckoutUrl } from \"./hotmart-direct.mjs\";\n"
],
[
"export async function handleHotmartClick(request,env,slug,ctx){\n",
"// C1: leitura pública /api/sales/direct-status (sales:direct:v1 + travas do site fechadas; erro = fechado).\nasync function directOpenFor(env,slug){try{const st=await env.CORE.fetch(\"https://zevanory.api.br/api/sales/direct-status\");if(!st.ok)return false;const v=await st.json();return v?.open===true&&Array.isArray(v.products)&&v.products.includes(slug)}catch{return false}}\nexport async function handleHotmartClick(request,env,slug,ctx){\n"
],
[
"  if(!aberto)return infoPage(200,\"Vendas pausadas\",SALES_PAUSED_HTML(HOTMART_NAMES[slug]||\"produto\",slug));\n",
"  if(!aberto){\n    // C1 (29/11/2026): vitrine e checkout próprio FECHADOS, mas os kits da autorização comercial canônica vendem pelo\n    // link direto da Hotmart. Só este redirecionamento rastreado existe; a página /hotmart/<kit> continua pausada.\n    // Requer as duas travas do site fechadas (vendas completas e modo Hotmart) e o kit na autorização validada.\n    if(DIRECT_SLUGS.includes(slug)&&!(await salesOpen(env))&&(await directOpenFor(env,slug))){\n      const {src,camp}=attribution(request,new URL(request.url));\n      const target=directCheckoutUrl(slug,camp?(src+\"_\"+camp).slice(0,40):src);\n      if(target){\n        const ip=request.headers.get(\"cf-connecting-ip\")||\"\";\n        let limited=false;try{limited=await overLimit(env,\"ir:\"+ip)}catch{}\n        if(!limited){try{countView(request,env,ctx,slug,\"hotmart_click\",{via:\"direct\"})}catch{}}  // abuso: não conta, mas não barra quem compra\n        const h=applySecurityHeaders(new Headers({location:target,\"cache-control\":\"no-store\",\"x-robots-tag\":\"noindex, nofollow\"}));\n        h.set(\"referrer-policy\",\"no-referrer\"); // depois dos cabeçalhos padrão: a Hotmart não recebe caminho nem UTM do site\n        return new Response(null,{status:302,headers:h});\n      }\n    }\n    return infoPage(200,\"Vendas pausadas\",SALES_PAUSED_HTML(HOTMART_NAMES[slug]||\"produto\",slug));\n  }\n"
],
["async function handleLead(request,env,ctx){\n",
"// C1 (29/11/2026): o CTA \"lista de espera\" das páginas de kit leva a /material-gratuito?produto=<kit>. O kit de\n// interesse vira a página de origem do lead (que escolhe a sequência de e-mails), só para os 5 kits conhecidos.\nconst LEAD_KITS=new Set([\"ia-na-pratica\",\"vendas-na-pratica\",\"lucro-e-caixa\",\"combo-ia-vendas\",\"negocio-completo\"]);\nexport function leadPageFromReferer(ref){\n  const kit=ref.pathname===\"/material-gratuito\"?String(ref.searchParams.get(\"produto\")||\"\"):\"\";\n  return LEAD_KITS.has(kit)?\"/\"+kit:ref.pathname.slice(0,80);\n}\nasync function handleLead(request,env,ctx){\n"
],
["if(ref.hostname===new URL(request.url).hostname)page=ref.pathname.slice(0,80)}catch{}",
"if(ref.hostname===new URL(request.url).hostname)page=leadPageFromReferer(ref)}catch{}"
],
["  let out=String(html);\n  out=out.replace(/<a ([^>]*?)href=\"[^\"]*\" data-zev-sku=",
"  let out=String(html);\n  out=out.replace(/<p class=\"lead-alt\">[^<]*<a href=\"\\/material-gratuito\\?[^\"]*\" data-zev-lead=\"[a-z-]+\">[^<]*<\\/a>\\.<\\/p>/g,\"\"); // C1: só com vendas fechadas\n  out=out.replace(/<a ([^>]*?)href=\"[^\"]*\" data-zev-sku="
]
]);
export function reverseC1(src) {
  let out = src;
  for (const [before, after] of C1_HUNKS) {
    if (out.split(after).length !== 2) throw new Error("c1_hunk_not_unique");
    out = out.replace(after, () => before);
  }
  return out;
}
