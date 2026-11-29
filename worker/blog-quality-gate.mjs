// Gate de qualidade do blog (Plano Mestre v1.2, seção 9, substituição da DEC-21; F1 item 3).
// Funções puras: decidem se um artigo do calendário editorial pode ser publicado sozinho.
// Rejeita (cada motivo é independente e todos são reportados):
//   fonte_ausente               dado factual (percentual, pesquisa, instituto, ano) sem fonte verificável (https externa)
//   duplicado                   mesmo título ou similaridade de trigramas >= 0,5 com artigo já publicado
//   promessa_ou_termo_proibido  filtro `forbidden` do creative-autonomy + promessas de ganho do motor de aquisição
//   sem_utilidade               menos de 400 palavras, menos de 4 seções ou sem roteiro/passos/exemplo
//   compliance_score            rubrica do creative-autonomy sem compliance 100 e score >= 85
//   cta_invalido                CTA fora de /hotmart/<kit do artigo> (só no modo Hotmart) ou material/calculadora gratuitos,
//                               sem UTM do blog, ou com checkout próprio
//   trava_de_vendas             texto com preço, link de checkout ou chamada de compra que a trava atual não permite
// Nada aqui grava, publica ou lê segredo.
import { CREATIVE_FORBIDDEN_RE } from "./creative-autonomy.mjs";
import { trigramSimilarity } from "./blog-editorial.mjs";
import { hotmartKit, hotmartLockViolations, salesLockViolations } from "./sales-lock-content.mjs";
import { DIRECT_SLUGS } from "./hotmart-direct.mjs";
// C1 (29/11/2026): modo "direct" (vitrine fechada, interruptor sales:direct:v1 aberto) usa o caminho rastreado
// /hotmart/<kit>/ir, só para os kits da autorização comercial canônica.
// Os parâmetros kitOf/directSlugs existem só para a prova com fixture sintética (sexto produto fora da autorização);
// a produção usa sempre hotmartKit e a lista validada DIRECT_SLUGS.
export const ctaKitFor = (article, mode, { kitOf = hotmartKit, directSlugs = DIRECT_SLUGS } = {}) => {
  if (mode?.full === true) return null;
  const kit = kitOf(article?.product);
  if (!kit) return null;
  if (mode?.hotmart === true) return { ...kit, path: "/hotmart/" + kit.slug };
  if (mode?.direct === true && directSlugs.includes(kit.slug)) return { ...kit, path: "/hotmart/" + kit.slug + "/ir" };
  return null;
};
const ctaKit = (article, mode) => ctaKitFor(article, mode);
import FONTES from "../data/fontes-permitidas.json" with { type: "json" };

export const BLOG_GATE_VERSION = "blog-gate/v1";
export const BLOG_WEEKLY_CAP = 3;
// Dias de publicação (getUTCDay do dia local): segunda, quarta e sexta.
export const BLOG_PUBLICATION_WEEKDAYS = Object.freeze([1, 3, 5]);
export const BLOG_MIN_WORDS = 400;
export const BLOG_MIN_SECTIONS = 4;
export const BLOG_DUPLICATE_THRESHOLD = 0.5;
export const BLOG_MIN_COMPLIANCE = 100;
export const BLOG_MIN_SCORE = 85;
export const BLOG_SALES_ORIGIN = "https://vendas.zevanory.api.br";
export const BLOG_GATE_REASONS = Object.freeze(["fonte_ausente", "duplicado", "promessa_ou_termo_proibido", "sem_utilidade", "compliance_score", "cta_invalido", "trava_de_vendas"]);

// Promessas de ganho e falsa prova social (mesma lista do validateDraft do motor de aquisição, com fronteiras Unicode).
const CLAIMS_RE = /(?<![\p{L}\p{N}])(?:lucro garantido|renda garantida|renda extra garantida|faturamento garantido|ganhe dinheiro|dinheiro f[aá]cil|fique rico|resultado garantido|retorno garantido|depoimento real|cliente comprovou)(?![\p{L}\p{N}])/iu;
// Dado factual que exige fonte: percentual (em algarismos ou por extenso), proporção ("metade dos", "a maioria das",
// "um terço", "três em cada quatro"), "segundo/de acordo com" + pesquisa/estudo/instituto, pesquisa/estudo citados,
// institutos e órgãos com estatística pública, ano explícito. LIMITAÇÃO (NC-F1-A3-02): a detecção por expressão
// regular é PARCIAL; ela reduz, não elimina, afirmação factual sem fonte. Por isso o gerador editorial não produz
// afirmação com número sobre clientes, empresas ou pessoas, e o gate só aceita fonte da lista curada.
const NUM_EXTENSO = "(?:um|uma|dois|duas|três|tres|quatro|cinco|seis|sete|oito|nove|dez|onze|doze|quinze|vinte|trinta|quarenta|cinquenta|sessenta|setenta|oitenta|noventa|cem)";
const FACTUAL_RE = new RegExp("(?<![\\p{L}\\p{N}])" + NUM_EXTENSO + "(?:\\s+e\\s+" + NUM_EXTENSO + ")?\\s+por\\s+cento(?![\\p{L}])|(?<![\\p{L}])(?:a\\s+)?(?:metade|maioria|minoria|maior\\s+parte|um\\s+terço|dois\\s+terços|um\\s+quarto|três\\s+quartos)\\s+(?:dos|das|de)\\s+(?:\\p{L}+\\s+){0,2}(?:clientes|empresas|pessoas|consumidores|negócios|brasileiros|brasileiras|lojas|empreendedores|usuários|compradores)(?![\\p{L}])|(?<![\\p{L}\\p{N}])(?:\\d+|" + NUM_EXTENSO + ")\\s+(?:em|de)\\s+cada\\s+(?:\\d+|" + NUM_EXTENSO + ")(?![\\p{L}])|" + /\d+(?:[.,]\d+)?\s*(?:%|por cento)|(?<![\p{L}])(?:segundo|de acordo com|conforme)\s+(?:(?:o|a|os|as|um|uma)\s+)?(?:pesquisa|estudo|levantamento|relat[oó]rio|censo|ibge|sebrae|ipea|fgv|serasa|banco central)(?![\p{L}])|(?<![\p{L}])(?:pesquisa|estudo|levantamento|censo)\s+(?:do|da|de|realizad[oa]|publicad[oa]|recente)(?![\p{L}])|(?<![\p{L}\p{N}])(?:ibge|sebrae|ipea|fgv|serasa|banco central|receita federal)(?![\p{L}\p{N}])|(?<![\p{N}])(?:19|20)\d{2}(?![\p{N}])/iu.source, "iu");
const PRACTICAL_RE = /(?<![\p{L}])(?:roteiro|passo a passo|passos|exemplo|caso pr[aá]tico|checklist)(?![\p{L}])/iu;
const FREE_PATH_RE = /^\/(?:material-gratuito|calculadora-[a-z-]{2,60}|ferramentas)$/;
const OWN_HOSTS = /(^|\.)zevanory\.api\.br$/;

const str = (v) => String(v ?? "");
export const articleText = (a = {}) => [a.title, a.description, a.body, ...(Array.isArray(a.faq) ? a.faq.flatMap((x) => [x?.q, x?.a]) : [])].map(str).join("\n");
export const hasFactualClaim = (text) => FACTUAL_RE.test(str(text));
export const hasForbiddenClaim = (text) => CREATIVE_FORBIDDEN_RE.test(str(text)) || CLAIMS_RE.test(str(text));
export const weekdayOf = (day) => new Date(str(day) + "T12:00:00Z").getUTCDay();
export const isPublicationDay = (day) => BLOG_PUBLICATION_WEEKDAYS.includes(weekdayOf(day));
export const isoWeekOf = (day) => {
  const d = new Date(str(day) + "T12:00:00Z");
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7));
  const y = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  return `${t.getUTCFullYear()}-W${String(Math.ceil(((t - y) / 86400000 + 1) / 7)).padStart(2, "0")}`;
};

// Fonte aceita (NC-F1-A3-02): URL https SINTATICAMENTE válida E de domínio da lista curada data/fontes-permitidas.json.
// Rejeita credencial, porta, IP literal (v4 ou v6, inclusive loopback, privado e link-local), localhost e domínios
// reservados (.invalid, .test, .example, .localhost, .local, example.com/net/org). Isso NÃO verifica que a página
// contém o dado nem que é pertinente à afirmação: é condição necessária, não prova; a revisão por amostragem continua.
export const FONTES_PERMITIDAS = Object.freeze([...FONTES.dominios]);
const RESERVED_TLD = /\.(?:invalid|test|example|localhost|local|internal|lan|home|arpa)$/;
const RESERVED_HOST = /^(?:localhost|(?:[^.]+\.)*example\.(?:com|net|org))$/;
export function verifiableSource(src, { dominios = FONTES_PERMITIDAS } = {}) {
  let u; try { u = new URL(str(src?.url ?? src)); } catch { return false; }
  // URL normaliza :443 para porta vazia: inspecionar também a autoridade original.
  const authority = str(src?.url ?? src).match(/^https:\/\/([^/?#]+)/i)?.[1] || "";
  if (u.protocol !== "https:" || u.username || u.password || u.port || authority.includes(":")) return false;
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  if (!host.includes(".") || host.startsWith("[") || /^[\d.]+$/.test(host)) return false;
  if (RESERVED_TLD.test(host) || RESERVED_HOST.test(host) || OWN_HOSTS.test(host)) return false;
  return dominios.some((d) => host === d || host.endsWith("." + d));
}

export function usefulness(article = {}) {
  const body = str(article.body);
  const words = body.trim() ? body.trim().split(/\s+/u).length : 0;
  const sections = (body.match(/^## \S/gmu) || []).length;
  const practical = PRACTICAL_RE.test(body);
  return { words, sections, practical, ok: words >= BLOG_MIN_WORDS && sections >= BLOG_MIN_SECTIONS && practical };
}

export const blogCampaignOf = (day) => "blog_" + str(day).replaceAll("-", "");

// CTA do artigo, decidido pela trava no momento da publicação: modo Hotmart (interruptor completo fechado) e o produto
// é um dos 5 kits -> /hotmart/<slug>; qualquer outro caso -> material gratuito. Nunca o checkout próprio.
export function blogCtaUrl(article = {}, mode = {}) {
  const kit = ctaKit(article, mode);
  const u = new URL(BLOG_SALES_ORIGIN + (kit ? kit.path : "/material-gratuito"));
  u.searchParams.set("utm_source", "blog"); u.searchParams.set("utm_medium", "organic"); u.searchParams.set("utm_campaign", blogCampaignOf(article.day));
  return u.toString();
}

export function validBlogCta(url, article = {}, mode = {}) {
  let u; try { u = new URL(str(url)); } catch { return false; }
  if (u.protocol !== "https:" || u.hostname !== "vendas.zevanory.api.br" || u.username || u.password || u.port) return false;
  if (u.searchParams.get("utm_source") !== "blog" || u.searchParams.get("utm_medium") !== "organic" || u.searchParams.get("utm_campaign") !== blogCampaignOf(article.day)) return false;
  if (FREE_PATH_RE.test(u.pathname)) return true;
  const kit = ctaKit(article, mode);
  return Boolean(kit) && u.pathname === kit.path;
}

export function salesLockReasons(article = {}, mode = {}) {
  if (mode?.full === true) return [];
  const text = articleText(article);
  const kit = ctaKit(article, mode);
  return kit ? hotmartLockViolations(text, kit.sku) : salesLockViolations(text);
}

export function blogQualityGate({ article = {}, priorArticles = [], rubric = null, ctaUrl = "", mode = {} } = {}) {
  const reasons = [];
  const text = articleText(article);
  const sources = Array.isArray(article.sources) ? article.sources : [];
  if (hasFactualClaim(text) && !sources.some(verifiableSource)) reasons.push("fonte_ausente");
  const norm = (s) => str(s).toLocaleLowerCase("pt-BR").replace(/\s+/g, " ").trim();
  const prior = (Array.isArray(priorArticles) ? priorArticles : []).filter((p) => p && p.slug !== article.slug);
  const sims = prior.filter((p) => p.body).map((p) => trigramSimilarity(article.body, p.body));
  const similarityMax = sims.length ? Math.max(...sims) : 0;
  if (prior.some((p) => p.title && norm(p.title) === norm(article.title)) || similarityMax >= BLOG_DUPLICATE_THRESHOLD) reasons.push("duplicado");
  if (hasForbiddenClaim(text)) reasons.push("promessa_ou_termo_proibido");
  const use = usefulness(article);
  if (!use.ok) reasons.push("sem_utilidade");
  if (!rubric || rubric.action !== "publish" || Number(rubric.compliance) !== BLOG_MIN_COMPLIANCE || !(Number(rubric.score) >= BLOG_MIN_SCORE)) reasons.push("compliance_score");
  if (!validBlogCta(ctaUrl, article, mode)) reasons.push("cta_invalido");
  if (salesLockReasons(article, mode).length) reasons.push("trava_de_vendas");
  return { ok: reasons.length === 0, version: BLOG_GATE_VERSION, reasons, similarityMax: Math.round(similarityMax * 1000) / 1000, words: use.words, sections: use.sections };
}
