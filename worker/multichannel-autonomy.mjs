import {withoutDirectIndexNow} from './indexnow-policy.mjs';
import { CLOSED_LABEL, CONTACT_HTML, LEGAL_IDENTITY, SHORT_RULE_LABEL } from "./politica-unica.mjs";
import { readSalesSwitch } from "./sales-control.mjs";
import { hotmartKitsOpen, hotmartKit, readPurchaseMode, directLinksOpen } from "./sales-lock-content.mjs";
import { DIRECT_SLUGS } from "./hotmart-direct.mjs";
import { BLOG_GATE_VERSION, BLOG_WEEKLY_CAP, blogCtaUrl, blogQualityGate, isPublicationDay, isoWeekOf } from "./blog-quality-gate.mjs";
import { blogShell } from "./blog-layout.mjs";
import { PRICE_BY_SKU } from "./product-prices.mjs";
// P13c: the blog product link follows the owner switch (closed => product page + closed notice, never /comprar/).
const BLOG_PRODUCT_PAGES=Object.freeze({"ZEV-IA-011":"ia-na-pratica","ZEV-VEN-011":"vendas-na-pratica","ZEV-LCX-011":"lucro-e-caixa","ZEV-CMB-011":"combo-ia-vendas","ZEV-NGC-011":"negocio-completo"});
import { resolveOwnerPublisherToken } from "./owner-oauth.mjs";
import { requireBrandedPublication } from "./brand-kit.mjs";
import { emitActivity } from "./activity-ledger.mjs";
import { dailyEditorialArticle, trigramSimilarity } from "./blog-editorial.mjs";
import { CREATIVE_AUTONOMY_FEED_KEY, assertBrandSafeCreative, brandSafeCreativeViolation, creativeAutopublishPaused, evaluateCreativeWithRewrites } from "./creative-autonomy.mjs";

export const CHANNEL_STATE_KEY="zpc:multichannel:state:v1";
export const BLOG_INDEX_KEY="zpc:blog:index:v1";
export const CHANNEL_PROOF_PREFIX="zpc:multichannel:proof:";
const DAY=86400;
const esc=v=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const clean=(v,n=4000)=>String(v??"").trim().slice(0,n);
const truth=v=>[true,"true","1","live","approved"].includes(typeof v==="string"?v.toLowerCase():v);
const baseUrl=env=>clean(env.PUBLIC_BASE_URL||"https://zevanory.api.br",500).replace(/\/$/,"");
const CHANNEL_SECRET_NAMES=Object.freeze(["TELEGRAM_BOT_TOKEN","TELEGRAM_CHANNEL_ID","YOUTUBE_CLIENT_ID","YOUTUBE_CLIENT_SECRET","YOUTUBE_REFRESH_TOKEN","PINTEREST_ACCESS_TOKEN","PINTEREST_BOARD_ID","BLUESKY_HANDLE","BLUESKY_APP_PASSWORD"]);
export const INDEXNOW_PUBLIC_KEY="4782b8291736ddb8fc6239a51c81d3004324faba12f20f625ddbf52ae0d8e922";

export function resolveChannelCredentials(env={}){
 let bundle={};
 try{const raw=env.CHANNEL_CREDENTIALS_JSON;if(raw&&typeof raw==="object")bundle=raw;else if(clean(raw))bundle=JSON.parse(String(raw));}catch{}
 const resolved={...env};
 for(const name of CHANNEL_SECRET_NAMES)if(clean(bundle?.[name]))resolved[name]=bundle[name];
 return resolved;
}

export const CHANNELS=Object.freeze([
 {id:"telegram",label:"Telegram",docs:"https://core.telegram.org/bots/tutorial",secrets:["TELEGRAM_BOT_TOKEN","TELEGRAM_CHANNEL_ID"],activation:"credential"},
 {id:"bluesky",label:"Bluesky",docs:"https://bsky.app/settings/app-passwords",secrets:["BLUESKY_HANDLE","BLUESKY_APP_PASSWORD"],activation:"credential"},
 {id:"pinterest",label:"Pinterest",docs:"https://developers.pinterest.com/apps/",secrets:["PINTEREST_ACCESS_TOKEN","PINTEREST_BOARD_ID"],scopes:["pins:write","boards:write"],activation:"credential"},
 {id:"blog",label:"Blog / SEO",docs:"https://www.indexnow.org/documentation",secrets:[],activation:"automatic"},
 {id:"youtube",label:"YouTube Shorts",docs:"https://developers.google.com/youtube/v3/guides/uploading_a_video",secrets:["YOUTUBE_CLIENT_ID","YOUTUBE_CLIENT_SECRET","YOUTUBE_REFRESH_TOKEN"],activation:"credential"},
 {id:"google_search",label:"Google Search Console + Blog",docs:"https://search.google.com/search-console/sitemaps",secrets:[],activation:"automatic"},
 {id:"instagram",label:"Instagram",docs:"https://developers.facebook.com/docs/instagram-platform/content-publishing/",secrets:["META_ACCESS_TOKEN","INSTAGRAM_BUSINESS_ACCOUNT_ID"],activation:"live",flag:"META_APP_LIVE"},
 {id:"facebook",label:"Facebook",docs:"https://developers.facebook.com/docs/pages-api/posts/",secrets:["META_ACCESS_TOKEN","META_PAGE_ID"],activation:"live",flag:"META_APP_LIVE"},
 {id:"tiktok",label:"TikTok",docs:"https://developers.tiktok.com/doc/content-posting-api-get-started/",secrets:["TIKTOK_CLIENT_KEY","TIKTOK_CLIENT_SECRET"],activation:"audit",flag:"TIKTOK_AUDIT_APPROVED"},
 {id:"newsletter",label:"Newsletter",docs:"https://resend.com/docs/dashboard/emails/introduction",secrets:["RESEND_API_KEY"],activation:"double_opt_in"}
]);

export function channelChecklist(env={}){
 env=resolveChannelCredentials(env);
 return CHANNELS.map(channel=>{const missing=channel.secrets.filter(name=>!clean(env[name]));const externallyApproved=!channel.flag||truth(env[channel.flag]);const configured=missing.length===0&&externallyApproved;return Object.freeze({...channel,configured,mode:configured?"active":channel.activation==="live"||channel.activation==="audit"?"dry_run":"pending",missing:Object.freeze(missing),external_verification_pending:missing.length===0&&!externallyApproved});});
}

async function brandMediaGate(env,channel,url,fetchImpl){
 // Same-zone subrequests cannot re-enter this Worker: read pinned brand bytes from ASSETS (SHA still enforced).
 const assetFetch=env?.ASSETS?.fetch?((u,init={})=>String(u).startsWith("https://zevanory.api.br/brand/export/")?env.ASSETS.fetch(new Request(String(u),{method:"GET"})):fetchImpl(u,init)):fetchImpl;
 try{return await requireBrandedPublication({url,channel,fetchImpl:assetFetch});}
 catch(error){
  await emitActivity(env,{type:"brand_blocked",channel,status:"blocked",ref:"brand:"+channel+":"+new Date().toISOString().slice(0,13)}).catch(()=>null);
  throw error;
 }
}
async function requestJson(fetchImpl,url,options,accepted=[200,201]){const response=await fetchImpl(url,{...options,signal:AbortSignal.timeout(15000)});const body=await response.json().catch(()=>({}));if(!accepted.includes(response.status))throw new Error(`provider_http_${response.status}`);return body;}

// Branded static pin is the approved raster for dynamic editorial copy.
 // Never forward an unverified F1 creative image to Pinterest.
export const PINTEREST_APPROVED_BRAND_PIN_URL="https://zevanory.api.br/brand/export/pin.png";
export function brandPinterestCreative(creative={}) {
  if(!creative.asset_url||!creative.creative_id)throw new Error("pinterest_creative_missing_source");
  return {...creative,media_url:PINTEREST_APPROVED_BRAND_PIN_URL,brand_asset_strategy:"approved_official_pin"};
}

export const TELEGRAM_CAPTION_MAX=1024;
export function telegramCaption(text=""){const value=String(text||"");if(value.length<=TELEGRAM_CAPTION_MAX)return value;const cut=value.slice(0,TELEGRAM_CAPTION_MAX-1),space=cut.lastIndexOf(" ");return (space>TELEGRAM_CAPTION_MAX-200?cut.slice(0,space):cut).trimEnd()+"…";}
export async function publishTelegram({env={},payload={},fetchImpl=fetch}={}){const token=clean(env.TELEGRAM_BOT_TOKEN),chat=clean(env.TELEGRAM_CHANNEL_ID,200),text=clean(payload.content||payload.text,3900),media=clean(payload.media_url);if(!token||!chat)throw new Error("telegram_credentials_missing");const send=(method,body)=>requestJson(fetchImpl,`https://api.telegram.org/bot${token}/${method}`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});let out;if(media){await brandMediaGate(env,"telegram",media,fetchImpl);/* Bot API: photo captions are capped at 1024 chars (longer => HTTP 400). Keep the full text by falling back to a message with the image link when the photo is refused. */try{out=await send("sendPhoto",{chat_id:chat,photo:media,caption:telegramCaption(text)});}catch(error){if(!/_400$/.test(String(error?.message||"")))throw error;out=await send("sendMessage",{chat_id:chat,text:clean(`${text}\n\n${media}`,4096)});}}else out=await send("sendMessage",{chat_id:chat,text});if(out?.ok!==true||!out?.result?.message_id)throw new Error("telegram_acceptance_missing");const username=chat.startsWith("@")?chat.slice(1):String(out.result?.chat?.username||"");return {provider:"telegram",provider_post_id:String(out.result.message_id),url:/^[A-Za-z0-9_]{5,32}$/.test(username)?`https://t.me/${username}/${out.result.message_id}`:null};}

export async function publishPinterest({env={},payload={},fetchImpl=fetch}={}){const connected=await resolveOwnerPublisherToken(env,"pinterest",fetchImpl);const token=clean(connected||env.PINTEREST_ACCESS_TOKEN),board=clean(env.PINTEREST_BOARD_ID,200),link=clean(payload.landing_url),media=clean(payload.media_url);if(!token||!board)throw new Error("pinterest_credentials_missing");await brandMediaGate(env,"pinterest",media,fetchImpl);const out=await requestJson(fetchImpl,"https://api.pinterest.com/v5/pins",{method:"POST",headers:{authorization:`Bearer ${token}`,"content-type":"application/json"},body:JSON.stringify({board_id:board,title:clean(payload.title,100),description:clean(payload.content,500),link,media_source:{source_type:"image_url",url:media}})});if(!out?.id)throw new Error("pinterest_acceptance_missing");return {provider:"pinterest",provider_post_id:String(out.id),url:`https://www.pinterest.com/pin/${out.id}/`};}

const topics=Object.freeze([
["ia-pratica-pequenos-negocios","IA prática para pequenos negócios","Como organizar tarefas repetitivas com IA sem perder controle"],
["automacao-atendimento-clareza","Automação de atendimento com clareza","Um roteiro seguro para responder melhor e medir resultados"],
["conteudo-organico-com-evidencia","Conteúdo orgânico com evidência","Como transformar dúvidas reais em conteúdo útil e mensurável"],
["vendas-lojas-fortaleza","Vendas para lojas de Fortaleza: rotina de atendimento","Guia digital para lojistas: registro de pedidos, reposição e seguimento ético sem listas frias","Para uma loja de Fortaleza, anote a pergunta do cliente, ofereça a informação solicitada e registre o próximo passo escolhido por ele. Não há necessidade de compras de listas nem disparos de mensagens."],
["caixa-comercio-juazeiro-do-norte","Caixa para pequenos comércios de Juazeiro do Norte","Uma rotina simples para acompanhar entradas, margem e saídas sem prometer resultados","Um pequeno comércio de Juazeiro do Norte pode separar diariamente entradas, custos de reposição e valores a receber. Use o material para organizar controles internos, sem tratar este guia digital como atendimento local presencial."],
["atendimento-servicos-varzea-alegre","Atendimento em serviços de Várzea Alegre","Como documentar dúvidas, orçamento e devolutiva em negócios de serviços","Para prestadores de serviços em Várzea Alegre, registre data, tipo de solicitação e consentimento para retorno. Responda apenas quem procurou o negócio ou autorizou o contato; revise os modelos antes de usar."]
]);
// Editorial copy is concise enough for the unchanged creative rubric (<=38 body words).
// Specific subjects remain in each article title, description and daily action.
const editorialLeads=Object.freeze({
 "ia-pratica-pequenos-negocios":"Escolha uma tarefa repetitiva e teste IA com revisão humana antes de automatizar.",
 "automacao-atendimento-clareza":"Documente as dúvidas e valide cada resposta antes de enviar ao cliente.",
 "conteudo-organico-com-evidencia":"Transforme perguntas reais em conteúdo útil, com consentimento e revisão.",
 "vendas-lojas-fortaleza":"Para lojas de Fortaleza, registre pedidos e responda somente quem procurou o negócio.",
 "caixa-comercio-juazeiro-do-norte":"No comércio de Juazeiro do Norte, separe entradas, despesas e valores a receber diariamente.",
 "atendimento-servicos-varzea-alegre":"Em serviços de Várzea Alegre, registre dúvidas, orçamentos e consentimento para retorno."
});
const isoWeek=date=>{const d=new Date(Date.UTC(date.getUTCFullYear(),date.getUTCMonth(),date.getUTCDate()));d.setUTCDate(d.getUTCDate()+4-(d.getUTCDay()||7));const y=new Date(Date.UTC(d.getUTCFullYear(),0,1));return `${d.getUTCFullYear()}-${String(Math.ceil((((d-y)/86400000)+1)/7)).padStart(2,"0")}`;};
// R117: legacy weekly entrypoint is irrevocably read-only; acquisition owns draft generation.
export async function ensureWeeklyBlog(env={}) {
  const kv=env.ZEVANORY_PRIVATE_ARTIFACTS;
  let state={articles:[]};try{state=JSON.parse(String(await kv?.get?.(BLOG_INDEX_KEY)||"null"))||state;}catch{}
  return {created:[],total:Array.isArray(state.articles)?state.articles.length:0,reason:"legacy_publisher_disabled"};
}

// Six independent editorial outlines. Topic-specific material is authored, not a reusable article disguised by title.
const dailyEditorialCases={"ia-pratica-pequenos-negocios":["Uma mercearia registra perguntas de clientes sobre horário, disponibilidade e formas de retirada. Antes de usar IA, a equipe separa respostas estáveis de informações que mudam todo dia. Preço e estoque nunca são inferidos pelo assistente; cada consulta depende de conferência.","Na abertura, o responsável reúne cinco perguntas realmente recebidas, sem copiar nomes ou telefones. Organiza essas perguntas por assunto e prepara um cartão de respostas com a origem da informação. Isso dá um ponto de comparação para o teste.","Um cliente pergunta se ainda há determinado refrigerante. O operador pede ao assistente uma resposta cordial que não afirme disponibilidade sem consultar estoque. Após conferir o sistema, completa a mensagem com a quantidade real e uma orientação de retirada.","Execute a atividade em três turnos curtos: selecione uma pergunta repetida, faça o rascunho e revise cada informação concreta. Peça a outra pessoa que identifique promessas não verificadas. Se o texto inventar prazo, descarte a versão e ajuste o exemplo.","Meça quantas respostas exigiram correção, quantas dúvidas voltaram e o tempo entre a consulta e a confirmação. Compare com atendimentos equivalentes da semana anterior. Um texto mais rápido que continua errado não representa melhoria para o cliente.","A IA recebe somente perguntas anônimas. A equipe impede que endereços, informações de pagamento e dados pessoais entrem no rascunho. Um responsável confere preço, política de trocas e disponibilidade na fonte antes de qualquer envio real.","Ao final, salve a resposta revisada com data, origem e pessoa responsável. Marque quais trechos precisam de verificação diária e quais continuam estáveis. O checklist gratuito pode ajudar a montar a rotina sem prometer aumento automático de faturamento."],"automacao-atendimento-clareza":["Um prestador de serviços atende pelo telefone e por mensagens, mas o cliente recebe orientações diferentes sobre agendamento. A prioridade não é automatizar o contato: é alinhar quais perguntas podem ser respondidas sem consultar a agenda e quais dependem de confirmação humana.","Mapeie o caminho desde a primeira pergunta até o agendamento confirmado. Separe dúvidas sobre localização, documentos necessários e horários ainda disponíveis. As respostas sobre disponibilidade devem consultar a agenda antes da confirmação, evitando compromissos que ninguém autorizou.","Uma pessoa pergunta por um horário na sexta-feira. A resposta automática informa que será necessário verificar a disponibilidade e oferece um canal de retorno. Somente depois de consultar a agenda o atendente confirma uma vaga real, sem inventar encaixes.","Teste primeiro um único roteiro com perguntas fictícias. Compare a resposta padrão com a orientação dada pelo responsável e corrija divergências. Registre o que acontece se a conexão cair ou o atendimento ultrapassar o prazo de resposta esperado.","Conte quantas conversas precisaram ser transferidas, quantos agendamentos foram confirmados sem erro e quantas pessoas receberam informação incompleta. O indicador principal é a precisão do compromisso, não o número de mensagens disparadas pelo sistema.","Evite guardar mensagens por mais tempo que o necessário. Telefone e nome só entram no cadastro com finalidade clara e acesso restrito. O atendimento automático deve indicar quando uma pessoa assumirá o caso e respeitar pedidos de encerramento.","Documente as frases aprovadas e o procedimento de conferência da agenda. Defina quem revê feriados, férias e exceções. O próximo passo é testar com poucos contatos que procuraram voluntariamente o serviço, não comprar listas de números."],"conteudo-organico-com-evidencia":["Uma loja publica anúncios vagos, sem ligação com as dúvidas frequentes dos compradores. O plano editorial começa pelas perguntas que já chegaram ao balcão ou ao atendimento, evitando inventar depoimentos e resultados. Cada pauta deve resolver uma dúvida identificável.","Organize perguntas reais em categorias, mas retire nomes e informações pessoais. Escolha uma única pauta por publicação: conservação de produto, instrução de uso ou diferença entre opções. Confirme os fatos com o responsável antes de montar o roteiro.","Se várias pessoas perguntam como armazenar um produto, produza um texto com a condição indicada pelo fabricante, o que deve ser evitado e onde conferir a instrução oficial. Não invente um tempo de conservação só para gerar engajamento.","Reserve um turno curto para separar pauta, fonte e formato. Depois escreva o título, uma explicação verificável e uma chamada para leitura adicional. Revise imagens, preços e autorizações de uso antes de colocar o conteúdo em uma rede social.","Observe acessos ao artigo, respostas úteis e perguntas geradas pela publicação. Separe cliques de compras confirmadas e não atribua toda venda ao último post. Compare pautas semelhantes por algumas semanas antes de decidir repetir uma abordagem.","Não apresente imagens de clientes nem conversas privadas como prova pública sem autorização específica. Identifique publicidade quando for o caso e evite títulos que prometam lucro certo. Qualquer informação retirada de fonte externa precisa de checagem de contexto.","Guarde um calendário com tema, fonte revisada, data e endereço da publicação. Quando a mesma dúvida voltar, atualize a orientação anterior em vez de trocar palavras para publicar uma cópia. A chamada final deve levar ao material correto com UTM."],"vendas-lojas-fortaleza":["Uma pequena loja de Fortaleza alterna entre atendimento presencial e mensagens sobre entrega. Sem procedimento, cada vendedor responde de um jeito, e pedidos acabam com informações incompletas. O primeiro ajuste é registrar a solicitação recebida antes de falar em automação.","Liste os dados operacionais necessários para responder: produto solicitado, bairro atendido, faixa de horário e modalidade de retirada. Preço e taxa precisam ser conferidos na tabela vigente. Não use listas de contatos obtidas de terceiros para gerar ofertas.","Uma pessoa procura a loja e pede orçamento de dois itens. O vendedor confirma as especificações, consulta preço e disponibilidade e só então envia a proposta. Caso falte um item, informa a ausência e pergunta se o cliente quer alternativa.","Teste um formulário simples de atendimento com solicitações fictícias. Verifique se o registro identifica quem precisa conferir o estoque e qual canal receberá o retorno. Uma mensagem automática não pode confirmar pedido nem cobrança sem autorização específica.","Conte pedidos atendidos com informações completas, retrabalho causado por preços divergentes e atrasos de resposta. Diferencie intenção de compra, início de checkout e pagamento efetivo. Essa separação evita que interesse seja apresentado como receita realizada.","O contato comercial depende da iniciativa ou do consentimento da pessoa. Oriente a equipe a encerrar mensagens quando solicitado e a nunca reproduzir telefone em relatórios públicos. Revise políticas de entrega e desistência antes de qualquer promessa.","Finalize o roteiro com uma conferência de estoque, valor e expectativa do cliente. Documente dúvidas que ainda exigem operador e atualize a tabela de respostas quando a logística mudar. Divulgue conteúdo útil com links identificados, sem disparos em massa."],"caixa-comercio-juazeiro-do-norte":["Um comércio de Juazeiro do Norte vende durante o dia, compra reposição e paga despesas em datas diferentes. O saldo visto na conta não mostra sozinho quanto está disponível. Comece separando recebimentos confirmados, contas futuras e movimentos que ainda exigem conciliação.","Abra três grupos no controle: entradas recebidas, despesas efetivamente pagas e valores a receber. Guarde os comprovantes em local restrito e registre a data correta de cada movimento. Não classifique como dinheiro disponível uma venda apenas iniciada.","Uma loja vende no cartão hoje, mas o valor será recebido em outra data. O registro deve distinguir data da venda, previsão de recebimento e confirmação do crédito. Sem essa distinção, a compra de reposição pode usar dinheiro que ainda não entrou.","Faça uma conferência ao encerrar o expediente: compare dinheiro contado, movimentações registradas e operações pendentes. Quando uma diferença surgir, registre a ocorrência e investigue a origem, sem criar lançamento fictício para forçar o fechamento.","Use indicadores separados para vendas registradas, recebimentos confirmados e despesas pagas. Compare períodos equivalentes e identifique diferenças sem atribuir causas sem evidência. Nenhuma planilha consegue garantir margem ou lucro se os dados de entrada estiverem errados.","Evite copiar comprovantes com dados pessoais para ferramentas externas. Mantenha permissões por função e crie um procedimento de correção com histórico auditável. Uma análise automatizada deve indicar lacunas e pedir revisão, nunca produzir lançamentos financeiros por conta própria.","Registre a rotina em uma folha simples com horário, responsável e pendências para o dia seguinte. Avalie se o procedimento ajuda a encontrar divergências mais cedo. O material gratuito é apoio para organizar o processo, não consultoria financeira personalizada."],"atendimento-servicos-varzea-alegre":["Um profissional de serviços em Várzea Alegre recebe pedidos de orçamento, dúvidas sobre etapas e solicitações de retorno. A dificuldade aparece quando a conversa termina sem responsável definido. Um registro curto evita que o cliente precise explicar tudo novamente.","Separe pedidos novos, orçamentos em elaboração, propostas enviadas e serviços agendados. Cada etapa precisa de data e próximo responsável. Não considere uma proposta aceita apenas porque a mensagem foi visualizada ou recebeu uma reação.","Uma pessoa solicita uma visita técnica e pergunta quanto custará o atendimento. O profissional explica quais informações faltam para elaborar o orçamento, verifica deslocamento e agenda apenas o horário confirmado. Não inventa preço fixo para serviços que precisam de avaliação.","Faça um teste com casos hipotéticos de orçamento, alteração de horário e cancelamento. Confira se o roteiro preserva as condições acordadas e conduz dúvidas excepcionais para quem decide. Uma resposta automática precisa saber quando não pode responder.","Conte retornos efetuados no prazo, propostas que aguardam confirmação e retrabalhos por falta de informação. Registre somente estados verificáveis. A proposta enviada não deve aparecer como venda concluída, nem o contato inicial como cliente pagante.","Peça autorização para guardar informações de contato e especifique quando o retorno será feito. Evite expor endereços, detalhes de serviços ou documentos em relatórios compartilhados. Quando a pessoa não quiser mensagens adicionais, interrompa a nutrição imediatamente.","Deixe uma lista de conferência com pedido recebido, informações faltantes, responsável e próxima data. Atualize o procedimento conforme os tipos de serviço mudarem. O passo seguinte é acompanhar uma semana de casos voluntários, sem enviar publicidade não solicitada."]};
const dailyEditorialConclusions={"ia-pratica-pequenos-negocios":"O aprendizado da semana não é quantas frases a inteligência artificial produziu, mas quantas respostas passaram pela conferência correta. Para continuar, selecione outro tipo de dúvida sem reaproveitar integralmente o texto anterior. Atualize o modelo conforme o catálogo ou a rotina da loja mudar. Guarde somente exemplos anônimos, com data de revisão e responsável pelo conteúdo. O checklist pode ser usado como base para a próxima tarefa.","automacao-atendimento-clareza":"Uma conversa pode parecer resolvida e ainda terminar sem horário confirmado. Por isso, o encerramento do teste precisa separar a resposta enviada da confirmação feita na agenda. Para a próxima semana, escolha uma exceção diferente, como reagendamento ou falta de documentação, e escreva um novo procedimento específico. Confira se o atendente sabe assumir a conversa quando o sistema não consegue responder com segurança.","conteudo-organico-com-evidencia":"A melhor pauta seguinte nasce de outra dúvida real, não de uma versão do mesmo texto com título trocado. Salve a fonte conferida, a pergunta que motivou o artigo e a data em que a informação pode mudar. Se não houver assunto novo, atualize a página existente em vez de criar duplicata. Revise o resultado pelos acessos qualificados e pela clareza das respostas, sem atribuir compras que não foram comprovadas.","vendas-lojas-fortaleza":"O histórico do teste deve mostrar quais orçamentos foram enviados e quais permaneceram aguardando resposta, sem confundir um pedido de informação com faturamento. Na semana seguinte, escolha outro desafio da operação, como reposição de estoque ou retirada agendada. Documente a regra nova e compare somente situações semelhantes. O objetivo é uma comunicação mais confiável para a loja e para a pessoa que a procurou voluntariamente.","caixa-comercio-juazeiro-do-norte":"Ao revisar o caixa, não basta encontrar um número que parece fechar. Cada diferença precisa ter causa identificada ou continuar registrada como pendência. Na semana seguinte, avalie uma situação diferente, como reembolso, custo de reposição ou recebimento dividido, sem modificar lançamentos reais durante um teste. Conserve as evidências necessárias de forma restrita e peça revisão humana sempre que a classificação depender de informação incompleta.","atendimento-servicos-varzea-alegre":"Uma organização útil distingue o serviço solicitado do serviço aceito e do trabalho efetivamente concluído. Para o próximo teste, escolha uma etapa ainda problemática, como alteração de prazo, envio de documentos ou devolutiva de orçamento. Anote o que a pessoa autorizou e quem ficou responsável pelo retorno. Não transforme a confirmação de leitura em aceite contratual. A revisão periódica do roteiro vale mais do que respostas automáticas em excesso."};
const dailyEditorialExtensions={"ia-pratica-pequenos-negocios":["Um bom registro mostra também quando a resposta automática deve ser interrompida. Se a pergunta depender de entrega, lote ou validade, marque a consulta como pendente e encaminhe para quem pode verificar o dado. A clareza dessa passagem evita promessas indevidas.","Na ficha de preparação, indique as palavras que o cliente realmente usa e evite descrições técnicas difíceis. Uma pergunta sobre tamanho de embalagem pode ser diferente de uma pergunta sobre preço. Cada resposta-base precisa conter a sua própria condição de uso.","Simule uma segunda pergunta, desta vez sobre troca ou conservação. O assistente deve orientar a busca da política escrita ou do rótulo, e não criar uma condição nova. Registre qual fonte resolveu a dúvida e quando essa fonte foi atualizada.","Quando uma resposta fica longa, corte instruções que não ajudam a tomar a próxima decisão. O teste deve produzir uma mensagem compreensível no celular, com um único encaminhamento. Se houver múltiplas opções, deixe a decisão com o comprador.","Uma planilha de avaliação pode ter colunas para assunto, revisão necessária e resposta correta. Não é preciso registrar a identidade dos participantes. Ao analisar os testes, observe se as falhas se concentram nas informações que mudam com frequência.","Revise as permissões de quem consegue editar o modelo de respostas. Uma alteração indevida no texto sobre retirada ou pagamento pode confundir muitos clientes. Mantenha uma versão anterior disponível e uma regra simples para desfazer mudanças.","A próxima pauta pode abordar organização de pedidos ou identificação de dúvidas de pós-venda, desde que traga um caso diferente. Reaproveite o método de conferência, mas escreva novas instruções sobre o processo escolhido, não cópias do mesmo artigo."],"automacao-atendimento-clareza":["Quando uma pessoa escreve fora do horário, a resposta pode reconhecer o pedido e explicar quando haverá retorno. Isso é diferente de reservar uma vaga inexistente. Escreva uma regra específica para indisponibilidade e mantenha a opção de atendimento por pessoa.","O roteiro deve separar confirmação de recebimento, verificação da agenda e aceite do compromisso. Esses estados possuem significados distintos e precisam de mensagens distintas. Uma lista de verificação ajuda a identificar em qual etapa o atendimento realmente está.","Em outra simulação, alguém pede para mudar o horário de uma consulta já existente. Antes de sugerir nova data, confira o compromisso anterior e as regras de reagendamento. Uma alteração automática sem essa consulta poderia deixar dois horários ocupados.","Se o cliente não entender o roteiro, verifique quais palavras causaram dúvida. Não acrescente mais mensagens automáticas para compensar uma primeira resposta confusa. Corrija a frase inicial e teste novamente com outra pessoa que não participou da preparação.","Compare pedidos de transferência antes e depois da mudança usando o mesmo tipo de atendimento. Anote especialmente os casos em que a agenda estava indisponível. O resultado esperado é uma comunicação confiável, não uma queda artificial no número de transferências.","Mensagens antigas podem conter informações pessoais que já não são necessárias. Defina retenção proporcional e não copie a conversa inteira para treinamento. Um exemplo anonimizado costuma bastar para explicar a regra de atendimento sem expor a pessoa.","Uma rotina semanal deve conferir alterações no expediente, serviços novos e pontos de dúvida. Ao detectar informação desatualizada, pause só a resposta relacionada. O restante do atendimento pode continuar seguindo regras já verificadas e com supervisão humana."],"conteudo-organico-com-evidencia":["Uma pergunta curta pode gerar um guia útil quando existe uma fonte confiável. A equipe precisa distinguir o que observou diretamente daquilo que apenas ouviu. Se faltarem informações, essa incerteza deve aparecer no planejamento da publicação, não ser escondida.","Registre o público que procura o conteúdo e a decisão que ele precisa tomar. Uma explicação para quem compra pela primeira vez é diferente de uma orientação para quem já usa o produto. Evite juntar dúvidas incompatíveis numa página genérica.","Outro exemplo seria explicar como comparar características de duas opções do catálogo. Use especificações verificadas, em vez de afirmar qual é a melhor para todo mundo. O leitor deve conseguir identificar as diferenças sem depender de testemunhos inventados.","Antes de programar a postagem, confira se o link abre e se a página contém a informação prometida pelo título. Também revise o texto alternativo da imagem. Um post que promete instruções e leva apenas ao checkout prejudica a confiança.","Analise quais dúvidas foram respondidas e quais continuaram aparecendo após a publicação. Esse retorno ajuda a decidir se a página precisa de um parágrafo novo. Evite mudar o conteúdo só para produzir uma contagem maior de posts.","A autorização para publicar uma foto não implica autorização para divulgar detalhes de uma compra. Remova informações identificáveis dos relatos e confira direitos de uso das imagens. Uma ilustração própria é preferível a uma fotografia sem licença comprovada.","Se uma fonte mudar, anote a correção na página existente com a data de revisão. Uma publicação nova faz sentido apenas quando acrescenta uma pergunta ou um procedimento diferente. Esse cuidado evita a multiplicação de textos redundantes."],"vendas-lojas-fortaleza":["A entrega em diferentes bairros pode ter condições distintas. Não padronize um prazo sem consultar quem conhece a operação local. Na documentação, identifique a diferença entre informação pública, orçamento individual e promessa que depende de disponibilidade.","Um cadastro mínimo de solicitações deve identificar produto, quantidade pretendida e status da resposta, sem transformar visitantes em contatos publicitários. Campos adicionais precisam ter finalidade clara. A qualidade do registro importa mais que seu tamanho.","Se o comprador solicita entrega para outra pessoa, confira as condições e o consentimento necessário antes de registrar dados. Evite encaminhar endereço por canais públicos. Uma proposta deve informar o que ainda depende de confirmação da loja.","Crie exemplos com itens fictícios para verificar como o funcionário corrige um preço alterado no meio da conversa. A resposta segura reconhece a revisão e informa a condição atual. Nunca edite silenciosamente um compromisso já aceito pelo cliente.","Separe a contagem de orçamentos da de compras concluídas. Um formulário preenchido pode indicar interesse, mas não confirma pagamento. Ao discutir resultados, apresente o denominador e o período usado para evitar conclusões artificiais.","Em campanhas locais, respeite a escolha de não receber mensagens. Não utilize grupos de bairro como listas de prospecção sem autorização. Priorize perguntas respondidas em canais onde o cliente procurou o negócio ou consentiu com o contato.","Defina um horário para revisar as informações de entrega, especialmente quando houver mudança de estoque ou equipe. O próximo experimento pode analisar a clareza de retirada presencial, criando um exemplo próprio em vez de copiar o roteiro de orçamento."],"caixa-comercio-juazeiro-do-norte":["Uma diferença de poucos reais merece tratamento documental, não uma suposição automática. Antes de classificar o valor, procure o comprovante e confirme se a operação ocorreu no período correto. A trilha de revisão deve permitir reconstruir a decisão.","A previsão de entrada deve ter identificação separada do recebimento efetivo. Esse cuidado evita confundir expectativa com dinheiro disponível para pagar fornecedores. Revise especialmente vendas parceladas e transferências cuja confirmação ainda não chegou.","Se uma despesa foi lançada duas vezes, não apague o histórico sem explicação. Registre a correção por procedimento autorizado e mantenha a referência ao documento original. O modelo de controle serve para encontrar diferenças, não para escondê-las.","Faça o teste com dados inventados: uma venda a prazo, uma compra à vista e uma despesa prevista. Veja em qual coluna cada valor aparece. Se alguém confundir previsão com saldo, revise os rótulos antes de utilizar o controle.","Uma medida útil é o número de pendências justificadas ao fim do dia. Outra é o tempo necessário para localizar um comprovante. Não apresente economia de tempo estimada como resultado certo antes de registrar observações comparáveis.","Restrinja o acesso a relatórios com valores identificáveis e evite publicar telas do caixa. Ao compartilhar aprendizado, use quantidades fictícias e explique a lógica de conferência. Nunca envie credenciais bancárias nem comprovantes de clientes ao editor do texto.","Ao ampliar a rotina, escolha uma nova categoria de movimentação com regras próprias. Uma conciliação de recebíveis exige verificações diferentes do controle de estoque. Preserve esse contexto para não produzir um segundo artigo apenas com palavras trocadas."],"atendimento-servicos-varzea-alegre":["Uma solicitação pode depender de material, deslocamento ou análise do local. O registro deve indicar o que ainda não foi confirmado. Responder com um prazo definitivo antes dessa avaliação cria uma expectativa que o profissional talvez não consiga cumprir.","Crie estados que reflitam o trabalho real: aguardando informação, avaliação marcada, orçamento enviado e proposta aceita. Não use um único rótulo para etapas diferentes. Assim, a equipe consegue localizar a próxima ação sem perguntar tudo outra vez.","Em um atendimento sobre reparo, o cliente pode descrever sintomas sem saber a causa do problema. O profissional deve evitar diagnósticos definitivos por mensagem e explicar quais verificações são necessárias para chegar a um orçamento confiável.","Teste o procedimento com mudança de disponibilidade do prestador e pedido urgente de cliente. Verifique se o texto reconhece limites de atendimento e encaminha a decisão a uma pessoa autorizada. Urgência não justifica prometer horários impossíveis.","Use como indicador o percentual de solicitações com próximo passo registrado, não a quantidade bruta de respostas automáticas. Confira se cada retorno corresponde ao compromisso assumido e se os cancelamentos foram respeitados pela rotina.","Não inclua fotos de imóveis, documentos ou localização do cliente em material público. Se precisar desses dados para a execução do serviço, explique a finalidade e limite o acesso. O modelo de resposta deve funcionar mesmo com exemplos anônimos.","Organize um fechamento semanal por pendências e responsáveis. A próxima pauta pode tratar da confirmação de conclusão do serviço ou de cuidados pós-atendimento, usando situações novas que representem a rotina de quem trabalha com serviços."]};
const dailyEditorialHeadings=["Situação observada no negócio","Diagnóstico e preparação","Exemplo prático de atendimento","Execução controlada","Medição do resultado","Privacidade e limites","Checklist e próximo passo"];
const dailyEditorialConnective=["Antes de procurar um aplicativo, defina o que seria uma informação correta nesse cenário e quem possui autoridade para confirmá-la. Registre uma situação concreta, não uma meta abstrata. O objetivo da rotina é reduzir erros verificáveis, mantendo a decisão final com quem conhece a operação.","Faça o planejamento em linguagem simples e com um responsável identificado. Anote de onde cada dado foi retirado, quando deverá ser revisado e qual seria a resposta segura caso a fonte não estivesse acessível. Esse cuidado evita automatizar suposições.","Reproduza o caso com dados fictícios e peça uma segunda revisão. Compare o texto produzido com a fonte correta, observe o que está incompleto e retire afirmações que a equipe não consegue sustentar. Só use a resposta real depois dessa conferência.","Comece com uma tarefa pequena e um prazo curto, não com dezenas de mudanças simultâneas. Ao concluir, anote o que funcionou, qual exceção apareceu e como voltar ao procedimento anterior. A possibilidade de interromper o teste faz parte da segurança.","Não confunda velocidade com qualidade. Defina uma medida que possa ser conferida em um registro da empresa e acompanhe também correções e exceções. Uma melhora aparente sem dados comparáveis não justifica prometer crescimento de faturamento ou economia.","Proteja o cliente e a empresa durante o teste. Não entregue dados pessoais à ferramenta sem necessidade e não autorize mensagens comerciais não solicitadas. Se uma decisão depender de preço, contrato ou pagamento, encaminhe para a pessoa responsável validar.","Reserve espaço para uma revisão na semana seguinte e explique o procedimento a quem realmente executa a tarefa. Use o material gratuito como referência de organização e os links oficiais da ZEVANORY com rastreamento UTM para continuar a leitura sem promessas financeiras."];
export function longFormDailyArticle(article,day){
 const slug=String(article.slug||"").replace(/-\d{4}-\d{2}-\d{2}$/u,"");
 const sections=dailyEditorialCases[slug];
 if(!sections||sections.length!==7)throw new Error("blog_editorial_unknown_topic");
 const body=sections.map((detail,i)=>"## "+dailyEditorialHeadings[i]+"\n\n"+detail+" "+dailyEditorialExtensions[slug][i]+" "+dailyEditorialConnective[i].split(". ").slice(0,1).join(". ")+".").join("\n\n")+"\n\n## Revisão específica\n\n"+dailyEditorialConclusions[slug];
 const wordCount=body.trim().split(/\s+/u).length;
 if(wordCount<600||wordCount>900)throw new Error("blog_editorial_word_count_out_of_range:"+wordCount);
 return {...article,body,word_count:wordCount,editorial_rubric:{has_title:Boolean(article.title),h2:sections.length,practical_example:true,utm_cta:true,unsupported_promises:false}};
}

// Daily local calendar: Fortaleza has UTC-03 throughout 2026. No timers, no paid scheduler.
export const localContentDay = now => new Date(now.getTime() - 3 * 3600_000).toISOString().slice(0,10);
export const BLOG_DAILY_KEY_PREFIX = "zpc:blog:daily:";

// One new article per local day. KV marker is written only after the article and
// rolling index are persisted; retrying the hourly cron never publishes twice.
export const BLOG_TABLE_C_PRICES=PRICE_BY_SKU; // tabela C = data/products.json (worker/product-prices.mjs)
export const BLOG_DRAFT_KEY_PREFIX="zpc:blog:draft:v1:";
export const BLOG_OWNER_APPROVAL_PREFIX="zpc:blog:owner-approval:v1:";
export const BLOG_PUBLICATION_STAGE_PREFIX="zpc:blog:publication-stage:v1:";
export async function blogDraftDigest(article) {
  const payload=JSON.stringify({slug:article.slug,day:article.day,product:article.product,title:article.title,body:article.body,price:article.tableCPrice});
  const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(payload));
  return Array.from(new Uint8Array(digest),x=>x.toString(16).padStart(2,"0")).join("");
}
// Plano Mestre v1.2, seção 9 (aprovado pelo proprietário em 10/11/2026, PASS do GPT-6): a DEC-21 ("blog só rascunho",
// R123/R124) foi SUBSTITUÍDA por publicação automática com gate de qualidade (worker/blog-quality-gate.mjs):
//   - no máximo 3 artigos por semana ISO (segunda, quarta e sexta), contador idempotente por semana;
//   - gate obrigatório: fonte verificável para dado factual, sem duplicata, sem promessa de ganho nem termo proibido,
//     utilidade mínima, compliance 100 e score >= 85, CTA válido para a trava de vendas e o modo Hotmart;
//   - registro do resultado (ok com URL, ou rejeitado com motivos) em UMA chave de status por dia local
//     (zpc:blog:status:v1:<dia>), gravada no máximo 1 vez por dia; sem D1, sem binding DIARIO;
//   - a pausa criativa (zpc:creative-autonomy:paused:v1) continua parando a publicação;
//   - revisão por amostragem (auditoria do #1020, MÉDIA): 1 de cada 3 publicações (a primeira de cada semana ISO, com a
//     agenda seg/qua/sex) sai com amostra_revisao:true no artigo e no status, para o relatório diário listar.
export const BLOG_STATUS_PREFIX="zpc:blog:status:v1:";
export const BLOG_WEEK_PREFIX="zpc:blog:week:v1:";
// NC-F1-A3-01 (contra-auditoria GPT-6): leitura ESTRITA das chaves que alimentam gates e gravações. Chave ausente vale
// vazio ({ok:true,v:null}); erro de leitura, JSON inválido ou estrutura inválida NUNCA viram vazio ({ok:false}).
const isObj=v=>v!==null&&typeof v==="object"&&!Array.isArray(v);
const DAY_RE=/^\d{4}-\d{2}-\d{2}$/;
export const BLOG_KV_SHAPES=Object.freeze({
  status:v=>isObj(v)&&(v.resultado==="ok"?typeof v.slug==="string"&&typeof v.url==="string"&&typeof v.at==="string":v.resultado==="rejeitado"&&Array.isArray(v.motivos)&&v.motivos.every(x=>typeof x==="string")),
  legado:v=>isObj(v)&&typeof v.slug==="string"&&v.slug.length>0,
  semana:v=>isObj(v)&&Array.isArray(v.days)&&v.days.every(d=>typeof d==="string"&&DAY_RE.test(d)),
  indice:v=>isObj(v)&&Array.isArray(v.articles),
});
export async function readKvStrict(kv,key,valid=()=>true){
  let raw;try{raw=await kv.get(key);}catch{return {ok:false,erro:"leitura"};}
  if(raw===null)return {ok:true,v:null};
  let v;try{v=JSON.parse(String(raw));}catch{return {ok:false,erro:"json"};}
  if(!valid(v))return {ok:false,erro:"estrutura"};
  return {ok:true,v};
}
export const validBlogIndexArticle=a=>isObj(a)&&typeof a.slug==="string"&&typeof a.title==="string"&&typeof a.body==="string";
// Decisão do proprietário nesta rodada: legado reconhecível sem body é tolerado, preservado e não é corrupção.
const knownLegacyArticle=a=>isObj(a)&&typeof a.slug==="string"&&typeof a.title==="string"&&!Object.hasOwn(a,"body");
export async function rebuildBlogIndex(kv,day){
 const articles=[];
 for(let i=104;i>=0;i--){
  const d=new Date(Date.parse(day+"T12:00:00Z")-i*86400000).toISOString().slice(0,10);
  const status=await readKvStrict(kv,BLOG_STATUS_PREFIX+d,v=>isObj(v)&&["ok","rejeitado"].includes(v.resultado)&&(v.resultado!=="ok"||typeof v.slug==="string"));
  if(!status.ok)return {ok:false};
  if(status.v?.resultado!=="ok")continue;
  const article=await readKvStrict(kv,"zpc:blog:article:"+status.v.slug,v=>validBlogIndexArticle(v)&&v.slug===status.v.slug);
  if(!article.ok||!article.v)return {ok:false};
  if(!articles.some(a=>a.slug===article.v.slug))articles.push(article.v);
 }
 return {ok:true,articles};
}
export async function ensureDailyBlog(env={},now=new Date(),fetchImpl=fetch) {
  fetchImpl=withoutDirectIndexNow(fetchImpl);
  const kv=env.ZEVANORY_PRIVATE_ARTIFACTS,day=localContentDay(now),statusKey=BLOG_STATUS_PREFIX+day;
  if(!kv?.get||!kv?.put)return {created:[],latest:null,reason:"kv_unavailable"};
  // NC-F1-A3-01: status, marcador legado, contador semanal e índice são lidos ANTES de qualquer gravação, em modo
  // estrito. Qualquer falha interrompe a publicação sem gravar artigo, índice, contador nem status (a próxima execução
  // do cron tenta de novo); o motivo volta para o motor de aquisição, que o reporta como erro.
  const week=isoWeekOf(day),weekKey=BLOG_WEEK_PREFIX+week;
  const leituras=[["status",statusKey,BLOG_KV_SHAPES.status],["legado",BLOG_DAILY_KEY_PREFIX+day,BLOG_KV_SHAPES.legado],["semana",weekKey,BLOG_KV_SHAPES.semana],["indice",BLOG_INDEX_KEY,BLOG_KV_SHAPES.indice]];
  const lido={};let indexError=null;
  for(const [nome,chave,forma] of leituras){
    const r=await readKvStrict(kv,chave,forma);
    if(!r.ok&&nome!=="indice")return {created:[],latest:null,day,reason:"kv_leitura_invalida:"+nome+":"+r.erro};
    if(!r.ok)indexError=r.erro;
    lido[nome]=r.v;
  }
  // Idempotência diária: o resultado do dia (ok ou rejeitado) é definitivo; reexecuções do cron não regravam nada.
  const prior=lido.status;
  if(prior?.resultado==="ok"){
    const existing=await readKvStrict(kv,"zpc:blog:article:"+prior.slug,v=>isObj(v)&&v.slug===prior.slug&&typeof v.body==="string");
    if(!existing.ok||!existing.v)return {created:[],latest:null,day,reason:"kv_leitura_invalida:artigo:"+(!existing.ok?existing.erro:"ausente")};
    return {created:[],latest:existing.v,day,reason:"already_published",status:prior};
  }
  if(prior?.resultado==="rejeitado")return {created:[],latest:null,day,reason:"rejected:"+(prior.motivos||[]).join(","),status:prior};
  // Marcador do publicador anterior à DEC-21: um dia já publicado nunca publica de novo.
  const legacy=lido.legado;
  if(legacy?.slug){
    const existing=await readKvStrict(kv,"zpc:blog:article:"+legacy.slug,v=>isObj(v)&&v.slug===legacy.slug&&typeof v.body==="string");
    if(!existing.ok||!existing.v)return {created:[],latest:null,day,reason:"kv_leitura_invalida:artigo:"+(!existing.ok?existing.erro:"ausente")};
    return {created:[],latest:existing.v,day,reason:"already_published"};
  }
  if(!isPublicationDay(day))return {created:[],latest:null,day,reason:"not_publication_day"};
  let pause;try{pause=await kv.get("zpc:creative-autonomy:paused:v1");}catch{return {created:[],latest:null,day,reason:"kv_leitura_invalida:pausa:leitura"};}
  if(pause!==null&&pause!=="0"&&pause!=="1")return {created:[],latest:null,day,reason:"kv_leitura_invalida:pausa:estrutura"};
  if(pause==="1")return {created:[],latest:null,day,reason:"creative_autopublish_paused"};
  let index=lido.indice||{articles:[]};
  const preserved=index.articles.filter(a=>!validBlogIndexArticle(a));
  const corrupt=index.articles.filter(a=>!validBlogIndexArticle(a)&&!knownLegacyArticle(a));
  if(corrupt.length>index.articles.length/2)indexError="maioria";
  let indexRebuilt=false;
  if(indexError){
    const rebuilt=await rebuildBlogIndex(kv,day);
    if(!rebuilt.ok||(indexError==="maioria"&&!rebuilt.articles.length))return {created:[],latest:null,day,reason:"kv_leitura_invalida:indice:"+indexError};
    index={articles:[...preserved,...rebuilt.articles]};indexRebuilt=true;
  }
  const ignored=index.articles.filter(a=>!validBlogIndexArticle(a)).length;
  const at=now.toISOString();
  const reject=async(motivos,extra={})=>{
    const status={schema:"zpc.blog.status.v1",day,resultado:"rejeitado",motivos,gate:BLOG_GATE_VERSION,at,indice_entradas_ignoradas:ignored,...extra};
    await kv.put(statusKey,JSON.stringify(status),{expirationTtl:120*DAY});
    return {created:[],latest:null,day,reason:"rejected:"+motivos.join(","),status};
  };
  const counter=lido.semana;
  const weekDays=counter?[...new Set(counter.days)]:[];
  if(!weekDays.includes(day)&&weekDays.length>=BLOG_WEEKLY_CAP)return reject(["teto_semanal"],{week});
  let source,price;
  try{source=dailyEditorialArticle(day,{baseUrl:baseUrl(env),now});price=BLOG_TABLE_C_PRICES[source.product];if(!Number.isInteger(price))throw new Error("blog_unknown_table_c_sku");}
  catch(error){return reject(["geracao_falhou"],{erro:String(error?.message||"").replace(/[^a-z0-9_:]/gi,"_").slice(0,80)});}
  const rubric=evaluateCreativeWithRewrites({brand:"ZEVANORY",site:"zevanory.api.br",width:1080,height:1080,hook:source.title.slice(0,90),body:source.description+" Guia digital por R$ "+price+",00. "+SHORT_RULE_LABEL+".",cta:"Conheça a ZEVANORY",price_brl:price},{serverPrice:price,visualScore:1});
  const mode=await readPurchaseMode(env).catch(()=>({full:false,hotmart:false,direct:false}));
  const ctaUrl=blogCtaUrl(source,mode);
  const gate=blogQualityGate({article:source,priorArticles:index.articles.filter(validBlogIndexArticle),rubric,ctaUrl,mode});
  if(indexRebuilt)await kv.put(BLOG_INDEX_KEY,JSON.stringify({schema:"zevanory.blog-daily/v1",articles:index.articles,updatedAt:at}),{expirationTtl:370*DAY});
  if(!gate.ok)return reject(gate.reasons,{slug:source.slug,similarity_max:gate.similarityMax});
  // Amostra de revisão: determinística pelo contador da semana (o mesmo dia sempre recebe a mesma marca na nova tentativa).
  const amostraRevisao=weekDays.filter(d=>d!==day).length%3===0;
  const article={...source,amostra_revisao:amostraRevisao,publishedAt:at,cta_url:ctaUrl,cta_kind:/\/hotmart\//.test(ctaUrl)?"hotmart":"material_gratuito",status:"published",tableCPrice:price,score:rubric.score,compliance:rubric.compliance,gate:{version:gate.version,similarity_max:gate.similarityMax,words:gate.words,sections:gate.sections}};
  index={schema:"zevanory.blog-daily/v1",updatedAt:at,articles:[...index.articles.filter(x=>!validBlogIndexArticle(x)),...[...index.articles.filter(validBlogIndexArticle).filter(x=>x.slug!==article.slug),article].slice(-45)]};
  // Ordem segura para nova tentativa: artigo -> índice -> contador da semana -> status do dia (o status fecha o dia).
  await kv.put("zpc:blog:article:"+article.slug,JSON.stringify(article),{expirationTtl:370*DAY});
  await kv.put(BLOG_INDEX_KEY,JSON.stringify(index),{expirationTtl:370*DAY});
  if(!weekDays.includes(day))await kv.put(weekKey,JSON.stringify({schema:"zpc.blog.week.v1",week,days:[...weekDays,day].sort(),cap:BLOG_WEEKLY_CAP}),{expirationTtl:21*DAY});
  const status={schema:"zpc.blog.status.v1",day,resultado:"ok",indice_entradas_ignoradas:ignored,indice_reconstruido:indexRebuilt,slug:article.slug,url:article.url,amostra_revisao:amostraRevisao,cta:article.cta_kind,gate:gate.version,score:rubric.score,compliance:rubric.compliance,week,at};
  await kv.put(statusKey,JSON.stringify(status),{expirationTtl:120*DAY});
  if(clean(env.INDEXNOW_KEY))await fetchImpl("https://api.indexnow.org/indexnow",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({host:new URL(baseUrl(env)).host,key:clean(env.INDEXNOW_KEY,200),urlList:[article.url]}),signal:AbortSignal.timeout(15000)}).catch(()=>null);
  return {created:[{id:article.slug,url:article.url}],latest:article,total:index.articles.length,day,reason:"published",status};
}

export async function recordChannelProof(env={},proof={}){const id=clean(proof.channel,40);if(!["telegram","youtube"].includes(id)||!clean(proof.provider_post_id,200))throw new Error("channel_proof_invalid");const row={channel:id,provider_post_id:clean(proof.provider_post_id,200),url:clean(proof.url,1000)||null,publishedAt:clean(proof.publishedAt,80)||new Date().toISOString()};await env.ZEVANORY_PRIVATE_ARTIFACTS?.put?.(`${CHANNEL_PROOF_PREFIX}${id}`,JSON.stringify(row),{expirationTtl:370*DAY});return row;}

export async function runMultichannelAutonomy(env={},now=new Date(),fetchImpl=fetch){
  env=resolveChannelCredentials(env);
  // Single publishing engine: the daily blog article and the daily Telegram post are
  // produced only by the acquisition engine (isolated "25,55" cron, 09:00 and 12:00
  // America/Sao_Paulo). This legacy hourly path used to publish both at the first
  // tick of the local day (00:00 = 03:00Z), pre-empting the planned 12:00 slot.
  // It now only reads the latest article and surfaces receipts for public evidence.
  const channels=channelChecklist(env),kv=env.ZEVANORY_PRIVATE_ARTIFACTS,evidence=[];
  const day=localContentDay(now);
  let index={articles:[]};try{index=JSON.parse(String(await kv?.get?.(BLOG_INDEX_KEY)||"null"))||index;}catch{}
  const latest=(index.articles||[]).filter(x=>x?.url&&x?.publishedAt).sort((a,b)=>Date.parse(b.publishedAt)-Date.parse(a.publishedAt))[0]||null;
  const blog={created:[],latest,day,reason:"acquisition_engine_owned"};
  const paused=await creativeAutopublishPaused(env);
  // Pinterest retains the existing approved F1 score/compliance path; no new DM.
  let feed=[];try{feed=JSON.parse(String(await kv?.get?.(CREATIVE_AUTONOMY_FEED_KEY)||"[]"));}catch{}
  // Commercial containment: only official ZEVANORY catalog offers may reach Pinterest (OFFER-0001/ARBM is rejected).
  const creative=(Array.isArray(feed)?feed:[]).find(x=>x?.status==="approved_for_autopublish"&&Number(x?.compliance)===100&&Number(x?.score)>=85&&brandSafeCreativeViolation(x)===null);
  let pinterestConnected=false;
  try{
    const oauth=JSON.parse(String(await kv?.get?.("zpc:owner:oauth:connection:pinterest:v1")||"null"));
    pinterestConnected=oauth?.schema==="zpc.owner.oauth.v1"&&oauth?.channel==="pinterest"&&Boolean(oauth?.encryptedRefresh);
  }catch{}
  const pinterestReady=Boolean(env.PINTEREST_BOARD_ID)&&(channels.find(x=>x.id==="pinterest")?.configured||pinterestConnected);
  if(creative&&!paused&&pinterestReady&&creative.asset_url&&kv?.get&&kv?.put){
    const key="zpc:multichannel:evidence:pinterest:"+creative.creative_id;
    if(!await kv.get(key)){
      try{
        // Dynamic editorial fields remain unique; the raster comes from the signed brand kit.
        assertBrandSafeCreative(creative);
        const branded=brandPinterestCreative(creative);
        const result=await publishPinterest({env,payload:branded,fetchImpl});
        const row={channel:"pinterest",creative_id:creative.creative_id,provider_post_id:result.provider_post_id,url:result.url,brand_asset_url:branded.media_url,brand_asset_strategy:branded.brand_asset_strategy,publishedAt:now.toISOString()};
        await kv.put(key,JSON.stringify(row),{expirationTtl:370*DAY});evidence.push(row);
      }catch(error){evidence.push({channel:"pinterest",error:String(error?.message||"provider_failed").slice(0,90)});}
    }
  }
  // The public evidence endpoint reads CHANNEL_STATE_KEY. Keep successful
  // Telegram receipts visible after subsequent cron ticks instead of
  // overwriting them with an empty array on the next hour.
  const recentDays=[day,localContentDay(new Date(now.getTime()-DAY*1000))];
  const seen=new Set(evidence.filter(x=>x.provider_post_id).map(x=>String(x.provider_post_id)));
  for(const proofDay of recentDays){
    let proof=null;
    try{proof=JSON.parse(String(await kv?.get?.("zpc:multichannel:evidence:telegram:daily:"+proofDay)||"null"));}catch{}
    if(!proof){
      // Engine receipt (acquisition) for days after the legacy cutover.
      try{
        const engine=JSON.parse(String(await kv?.get?.("zpc:acquisition:daily:"+proofDay+":telegram")||"null"));
        if(engine?.status==="publicado"&&engine.provenance!=="legacy")proof={channel:"telegram",creative_id:"daily:"+proofDay,provider_post_id:String(engine.provider_post_id||""),url:engine.url,publishedAt:engine.at};
      }catch{}
    }
    if(proof?.channel==="telegram"&&/^\d{1,20}$/.test(String(proof.provider_post_id||""))&&
       /^https:\/\/t\.me\/[A-Za-z0-9_]+\/\d{1,20}$/.test(String(proof.url||""))&&
       Number.isFinite(Date.parse(String(proof.publishedAt||"")))&&!seen.has(String(proof.provider_post_id))){
      evidence.push(proof);
      seen.add(String(proof.provider_post_id));
    }
  }
  const state={generatedAt:now.toISOString(),channels:channels.map(({id,configured,mode,missing,external_verification_pending})=>({id,configured,mode,missing,external_verification_pending})),blog,evidence};
  await kv?.put?.(CHANNEL_STATE_KEY,JSON.stringify(state),{expirationTtl:8*DAY});
  return state;
}

export async function renderChannelsPage(env={}){const proofs={};for(const id of ["telegram","youtube"]){try{proofs[id]=JSON.parse(String(await env.ZEVANORY_PRIVATE_ARTIFACTS?.get?.(`${CHANNEL_PROOF_PREFIX}${id}`)||"null"));}catch{}}const status=x=>x.configured&&["telegram","youtube"].includes(x.id)&&!proofs[x.id]?"Configurado; aguardando prova":x.configured?"Ativo":(["instagram","facebook"].includes(x.id)&&x.external_verification_pending)?"Aguardando verificação da empresa (em análise)":x.id==="tiktok"&&x.external_verification_pending?"Aguardando auditoria do aplicativo":x.id==="pinterest"&&x.missing.length?"Pendente credencial":x.mode==="dry_run"?"Dry run / aguardando verificação":"Pendente";const rows=channelChecklist(env).map(x=>`<tr><td>${esc(x.label)}</td><td>${esc(status(x))}</td><td>${esc([...x.secrets,...(x.scopes||[]).map(scope=>`scope:${scope}`),...(x.flag?[x.flag]:[])].join(", ")||"nenhum")}</td><td><a href="${esc(x.docs)}" rel="noreferrer">Configurar</a></td></tr>`).join("");return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="robots" content="noindex"><title>Sistema · Canais · ZEVANORY</title><link rel="stylesheet" href="/admin.css"></head><body><main><p><a href="/central">Sistema</a> → Canais</p><h1>Canais</h1><p>Credenciais ausentes deixam somente o canal pendente. Telegram e YouTube só ficam ativos após prova real. Meta e TikTok permanecem em dry run até a verificação externa. Google usa Search Console e blog; Perfil da Empresa não faz parte do plano.</p><table><thead><tr><th>Canal</th><th>Estado</th><th>Campo do CHANNEL_CREDENTIALS_JSON / validação</th><th>Link oficial</th></tr></thead><tbody>${rows}</tbody></table></main></body></html>`;}

const blogDate=iso=>{const t=Date.parse(String(iso||""));return Number.isFinite(t)?new Intl.DateTimeFormat("pt-BR",{timeZone:"America/Sao_Paulo",day:"2-digit",month:"2-digit",year:"numeric"}).format(new Date(t)):"";};
// C-03 (site audit): the blog wears the site identity (worker/blog-layout.mjs: shared header, footer, nav,
// stylesheet). The index lists only what is really published in KV; with nothing published it says so,
// is noindex and stays out of the sitemap (appendBlogSitemap adds /blog only together with its articles).
async function readBlogIndex(env){let state={articles:[]};try{state=JSON.parse(String(await env.ZEVANORY_PRIVATE_ARTIFACTS?.get?.(BLOG_INDEX_KEY)||"{}"));}catch{}return [...(Array.isArray(state?.articles)?state.articles:[])].filter(x=>x?.slug);}
export async function renderBlogIndex(env={}){const ordered=(await readBlogIndex(env)).sort((a,b)=>(Date.parse(b.publishedAt)||0)-(Date.parse(a.publishedAt)||0));const cards=ordered.map(x=>`<li><article><h2><a href="/blog/${esc(x.slug)}">${esc(x.title)}</a></h2><p>${esc(x.description)}</p><time datetime="${esc(x.publishedAt)}">${esc(blogDate(x.publishedAt))}</time></article></li>`).join("");const guides=`${SALES_ORIGIN}/ia-por-ramo?utm_source=blog&utm_medium=organic&utm_campaign=index`;const body=cards?`<ul class="post-list">${cards}</ul>`:`<div class="empty"><p><strong>Ainda não há artigos publicados.</strong> Quando o primeiro sair, ele aparece aqui.</p><p>Enquanto isso, o que já está no ar:</p><ul><li><a href="${guides}">Guias de IA por ramo de negócio</a></li><li><a href="${SALES_ORIGIN}/material-gratuito?utm_source=blog&utm_medium=organic&utm_campaign=index">Material gratuito</a></li></ul></div>`;const main=`<h1>Blog ZEVANORY</h1><p class="lead">Guias práticos de IA, atendimento e organização para pequenos negócios.</p>${cards?`<p><a href="${guides}">Guias de IA por ramo de negócio</a></p>`:""}${body}`;return blogShell({title:"Blog ZEVANORY",description:"Guias práticos de IA, automação e operação.",canonical:cards?`${baseUrl(env)}/blog`:"",robots:cards?"":"noindex",main,current:"/blog"});}
// The free material lives only on the sales host (the apex answers 404 for /material-gratuito), and the
// funnel keeps a campaign only if it matches ^[a-z0-9_-]{1,48}$ (article slugs reach ~100 chars).
// Campaign = "blog_<YYYYMMDD>" from the article day; legacy articles fall back to a bounded slug.
const SALES_ORIGIN="https://vendas.zevanory.api.br";
export function blogCampaign(a){
  const d=/^(\d{4})-(\d{2})-(\d{2})$/.exec(String(a?.day||""));
  if(d)return "blog_"+d[1]+d[2]+d[3];
  const s=String(a?.slug||"").toLowerCase().replace(/[^a-z0-9_-]+/g,"-").replace(/^-+/,"");
  return ("blog_"+s).slice(0,48).replace(/[-_]+$/,"")||"blog";
}
// Modo Hotmart (interruptor completo fechado, sales:hotmart:v1 aberto; erro = fechado): o CTA vai à página do kit no
// site de vendas com o preço da tabela; o checkout próprio /comprar/ continua só com o interruptor completo.
export async function renderBlogArticle(env={},slug="",{salesOpen,hotmartOpen,directOpen}={}){const open=typeof salesOpen==="boolean"?salesOpen:(await readSalesSwitch(env).catch(()=>null))?.enabled===true;const hmSite=!open&&(typeof hotmartOpen==="boolean"?hotmartOpen:await hotmartKitsOpen(env));const dir=!open&&!hmSite&&(typeof directOpen==="boolean"?directOpen:await directLinksOpen(env));const hm=hmSite||dir;let a=null;try{a=JSON.parse(String(await env.ZEVANORY_PRIVATE_ARTIFACTS?.get?.(`zpc:blog:article:${slug}`)||"null"));}catch{}if(!a)return null;const camp=blogCampaign(a);const schema={"@context":"https://schema.org","@type":"Article",headline:a.title,datePublished:a.publishedAt,mainEntityOfPage:a.url,publisher:{"@type":"Organization",name:"ZEVANORY"}};const faq={"@context":"https://schema.org","@type":"FAQPage",mainEntity:(a.faq||[]).map(x=>({"@type":"Question",name:x.q,acceptedAnswer:{"@type":"Answer",text:x.a}}))};const head=`<meta property="og:type" content="article"><meta property="og:title" content="${esc(a.title)} · ZEVANORY"><meta property="og:description" content="${esc(a.description)}"><meta property="og:image" content="https://zevanory.api.br/brand/export/blog-card.png"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:image" content="https://zevanory.api.br/brand/export/blog-card.png"><script type="application/ld+json">${JSON.stringify(schema)}</script><script type="application/ld+json">${JSON.stringify(faq)}</script>`;const q=`utm_source=blog&utm_medium=organic&utm_campaign=${camp}`;const main=`<p class="breadcrumb"><a href="/blog">Blog</a></p><article><h1>${esc(a.title)}</h1><p class="byline">Por ZEVANORY · Criada por Renan Bitu, Várzea Alegre/CE${a.publishedAt?` · <time datetime="${esc(a.publishedAt)}">${esc(blogDate(a.publishedAt))}</time>`:""}</p><img class="post-hero" src="/brand/export/blog-card.png" alt="ZEVANORY · Menos improviso. Mais execução." width="1200" height="630" loading="eager">${String(a.body||"").split("\n\n").map(p=>p.startsWith("## ")?`<h2>${esc(p.slice(3))}</h2>`:`<p>${esc(p)}</p>`).join("")}<h2>Perguntas frequentes</h2>${(a.faq||[]).map(x=>`<h3>${esc(x.q)}</h3><p>${esc(x.a)}</p>`).join("")}<section class="next-steps" aria-labelledby="proximos"><h2 id="proximos">Próximos passos</h2><ul><li><a href="${SALES_ORIGIN}/material-gratuito?${q}">Acessar material gratuito</a></li><li><a href="https://vendas.zevanory.api.br/ia-por-ramo?${q}">Guias de IA por ramo de negócio</a></li><li><a href="https://vendas.zevanory.api.br/vendas-na-pratica?${q}">Vendas na Prática: roteiros e follow-up</a></li></ul>${(()=>{const sku=Object.prototype.hasOwnProperty.call(BLOG_PRODUCT_PAGES,String(a.product||""))?String(a.product):"ZEV-IA-011";const kit0=hm?hotmartKit(sku):null;const kit=kit0&&(hmSite||DIRECT_SLUGS.includes(kit0.slug))?kit0:null;if(kit)return `<p><a href="https://vendas.zevanory.api.br/${BLOG_PRODUCT_PAGES[sku]}?${q}">Conhecer o produto</a></p><p><a href="https://vendas.zevanory.api.br/hotmart/${esc(kit.slug)}${hmSite?"":"/ir"}?${q}">Comprar pela Hotmart</a></p><p class="sales-open">${esc(kit.name)}: R$ ${kit.price},00 · pagamento pela Hotmart.</p>`;return open?`<p><a href="https://vendas.zevanory.api.br/comprar/${esc(sku)}?${q}">Conhecer o produto</a></p>`:`<p><a href="https://vendas.zevanory.api.br/${BLOG_PRODUCT_PAGES[sku]}?${q}">Conhecer o produto</a></p><p class="sales-closed">Preço informativo: ${esc(CLOSED_LABEL)}.</p>`;})()}</section></article>`;return blogShell({title:`${a.title} · ZEVANORY`,description:a.description,canonical:a.url,head,main});}
export async function appendBlogSitemap(env={},xml=""){const articles=await readBlogIndex(env);const entries=articles.length?`<url><loc>${esc(baseUrl(env))}/blog</loc></url>`+articles.map(x=>`<url><loc>${esc(x.url)}</loc><lastmod>${esc(x.publishedAt)}</lastmod></url>`).join(""):"";return String(xml).replace("</urlset>",`${entries}</urlset>`);}
