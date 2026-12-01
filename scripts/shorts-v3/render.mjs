// Shorts v3: roteiro com dor concreta, produto real calculando (planilha do kit), números com proveniência,
// oferta oficial. Reaproveita do v2 a voz (Achird), o alinhamento, o tempo do CTA e o áudio (mix + loudnorm em duas
// passagens). O visual são quadros desenhados por fala (quadros.py) com transições, e legendas em grupos de até
// 3 palavras na área segura. Antes de qualquer uso, o próprio Laboratório de Criativos avalia e decide.
import {readFile,writeFile,mkdir,copyFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {dirname,join,isAbsolute} from 'node:path';
import MANIFEST from '../../data/musica-licencas.json' with {type:'json'};
import {command,runAligner,tts,audioMetrics,rmsDb,mixGraph,normalizeTwoPass,MIX_TRUE_PEAK_ALVO} from '../shorts-v2/render.mjs';
import {STYLE} from '../shorts-v2/core.mjs';
import {writeFileSync,readFileSync} from 'node:fs';
import {alinharPorFrases,lerSilencios,SILENCIO_DB,SILENCIO_MIN_S} from './frases.mjs';
// Prévia real 43601408721: o pedido de voz "mais calma" piorou o alinhamento (7 palavras instantâneas e grupo final
// com 0 s). Volta ao estilo original; a velocidade é corrigida no áudio pronto (atempoVoz), antes do alinhamento.
export const ESTILO_V3=STYLE;
// Ensaio real 43625938908: com atempo FIXO 0,95 a voz saiu a 185,94 ppm (limite 185) — o TTS varia de ritmo a cada
// geração (outra prévia: 188,3 sem atempo). O fator agora é MEDIDO por geração: converte a voz bruta, mede a duração
// (ffprobe) e escolhe o atempo que leva o ritmo a PPM_ALVO sem passar de VOZ_DURACAO_MAX_S nem descer de ATEMPO_MIN.
// Só desacelera (≤ 1). O critério do quality() (140–185 ppm) não muda; o resultado continua medido no WAV final.
export const PPM_ALVO=176,VOZ_DURACAO_MAX_S=34.5,ATEMPO_MIN=0.85;
export function atempoVoz(palavras,duracaoBruta){
 if(!(palavras>0)||!(duracaoBruta>0))throw Error('v3_atempo_entrada_invalida');
 const ppm=palavras/duracaoBruta*60;let a=Math.min(1,PPM_ALVO/ppm);a=Math.max(a,duracaoBruta/VOZ_DURACAO_MAX_S,ATEMPO_MIN);
 return Math.round(Math.min(1,a)*10000)/10000;
}
export const filtroVozV3=a=>{if(!(a>=ATEMPO_MIN&&a<=1))throw Error('v3_atempo_fora_da_faixa');return `highpass=f=80,atempo=${a},deesser=i=0.15:m=0.3:f=0.5,acompressor=threshold=0.25:ratio=2:attack=10:release=100`;};
export function duracaoAudio(arquivo,run=command){const d=Number(JSON.parse(run('ffprobe',['-v','error','-show_entries','format=duration','-of','json',arquivo])).format?.duration);if(!(d>0))throw Error('v3_duracao_voz_invalida');return d;}
import {CTA,alignedWords,shortTiming,licensedTrack,assertVoice,quality} from '../shorts-v2/core.mjs';
import {avaliar,celulasExigidas,permitidosDaProveniencia,precosOficiais,registrarDecisao} from '../criativos/avaliador.mjs';
import {createHash} from 'node:crypto';
import {ofertaPublicada} from '../criativos/afirmacoes.mjs';
import {CRITERIOS,montarPadrao,validarPadrao} from '../criativos/padrao.mjs';
const ROOT=fileURLToPath(new URL('../../',import.meta.url));
// CTA do v3 (GPT-6, 15/11): links na descrição de Shorts não são clicáveis no YouTube -> "link do perfil". O v2 mantém o seu.
// A mesma frase vale na validação do roteiro, no tempo do cartão final e na checagem de qualidade (palavras FALADAS).
export const CTA_V3='Kit Lucro e Caixa no link do perfil';  // 8 palavras (~2,7 s): cabe no cartão de 3,5 s com cauda >= 0,5 s
const norm=t=>String(t).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^\p{L}\p{N}\s]/gu,'').replace(/\s+/g,' ').trim();
// CTA efetivamente falado: as últimas N palavras alinhadas, comparadas sem acento/pontuação com CTA_V3.
export function ctaFalado(words){const n=CTA_V3.split(/\s+/).length;return norm((words||[]).slice(-n).map(w=>w.word).join(' '))===norm(CTA_V3)?CTA_V3:'cta_falado_divergente';}
const AUDIO_REASONS=new Set(['voice_speed','voice_silence','clipping','voice_loudness','duration','music_absent','ducking','music_bed_loudness','voice_music_balance','mix_loudness','true_peak','cta','brand_voice']);
export async function carregarSpec(path){return validarSpecV3(JSON.parse(await readFile(join(ROOT,path),'utf8')));}
export function validarSpecV3(spec){
 if(spec?.schema!==1||!Array.isArray(spec.falas)||spec.falas.length<6||spec.falas.at(-1).texto!==CTA_V3+'.'||!Array.isArray(spec.provas)||!spec.provas.length)throw Error('v3_spec_invalida');
 return spec;
}
// Todo número mostrado precisa bater com a conta e com o que a planilha real calculou (proveniência versionada).
// NC-R05: integridade da prova — proveniência e capturas precisam bater com o manifesto de hashes.
const noRepo=f=>isAbsolute(f)?f:join(ROOT,f);
export async function conferirManifesto(spec){
 if(typeof spec.manifesto!=='string')throw Error('v3_manifesto_ausente');
 const M=JSON.parse(await readFile(noRepo(spec.manifesto),'utf8')),req=[spec.proveniencia_numeros,...spec.provas.map(p=>p.captura).filter(p=>p.startsWith('assets/shorts-v3/'))];
 for(const f of req){const h=M.arquivos?.[f];if(!h)throw Error('v3_manifesto_sem:'+f);const bruto=await readFile(noRepo(f)),real=createHash('sha256').update(/\.json$/.test(f)?Buffer.from(bruto.toString('utf8').replace(/\r\n/g,'\n')):bruto).digest('hex');if(real!==h)throw Error('v3_proveniencia_adulterada:'+f);}
 const P=JSON.parse(await readFile(noRepo(spec.proveniencia_numeros),'utf8'));conferirCelulas(spec,P);return P;
}
// v3.4 (cruzamento): cada prova com valor tem de ser uma célula registrada na proveniência (mesmo arquivo, mesma célula,
// mesmo valor exibido) e o valor exibido tem de ser o número da planilha, formatado em pt-BR, pelo cabeçalho da coluna.
export function formatarCelula(formato,v){if(!Number.isFinite(v)||!['pct','brl'].includes(formato))return null;return formato==='pct'?(Math.round(v*1000)/10).toFixed(1).replace('.',',')+'%':'R$ '+v.toFixed(2).replace('.',',');}
// v3.9 (GPT-6: cada célula uma vez, ampliada, com cabeçalho): a prova exibida pode ser o close-up (arquivo) ou a coluna
// real (coluna) da MESMA célula registrada; qualquer outra captura com "celula" é recusada.
export const celulaDaCaptura=(P,captura)=>Object.values(P?.celulas||{}).find(x=>x&&(x.arquivo===captura||x.coluna===captura));
export function conferirCelulas(spec,P){
 for(const p of spec.provas.filter(x=>x.celula!==undefined)){
  const c=celulaDaCaptura(P,p.captura),num=c&&({...P.entradas,...P.resultados_calculados_pela_planilha})[c.cabecalho];
  if(!c||c.celula!==p.celula||c.aba!==P.aba||typeof c.valor_exibido!=='string'||formatarCelula(c.formato,num)!==c.valor_exibido)throw Error('v3_celula_sem_proveniencia:'+p.captura);
 }
}
// Provas para a medição: o valor esperado de cada célula vem SÓ da proveniência conferida (o spec não guarda valor).
export function provasParaMedir(spec,P,raiz=ROOT){conferirCelulas(spec,P);return spec.provas.map(p=>{const c=p.celula!==undefined?celulaDaCaptura(P,p.captura):null;return {captura:join(raiz,p.captura),largura:p.largura,...(c?{valor:c.valor_exibido}:{})};});}
export async function conferirNumeros(spec){
 const N=spec.numeros,P=await conferirManifesto(spec),E=P.entradas,R=P.resultados_calculados_pela_planilha,motivos=[];
 if(E['Preço atual']!==N.preco_venda)motivos.push('preco_venda_divergente');
 if(E['Custo direto unit.']+E['Outros custos var. unit.']!==N.custo_produto_frete)motivos.push('custo_divergente');
 if(Math.round(E['Preço atual']*E['Taxa pagamento %']*100)/100!==N.taxa_cartao||Math.round(E['Taxa pagamento %']*100)!==N.taxa_cartao_pct)motivos.push('taxa_divergente');
 if(N.preco_venda-N.custo_produto_frete-N.taxa_cartao!==N.margem_antes_fixas||R['Contribuição/unit.']!==N.margem_antes_fixas)motivos.push('margem_divergente');
 const pct=v=>(Math.round(v*1000)/10).toFixed(1).replace('.',',')+'%';
 if(pct(R['Margem contribuição %'])!==N.margem_pct)motivos.push('margem_pct_divergente');
 if(R['Preço mínimo p/ margem alvo']!==N.preco_minimo)motivos.push('preco_minimo_divergente');
 if(pct(R['Desconto máx. p/ margem alvo'])!==N.desconto_maximo)motivos.push('desconto_divergente');
 if(R.Status!=='OK'||P.margem_alvo_config*100!==N.meta_margem_pct)motivos.push('planilha_status_ou_meta');
 return motivos;
}
// Grupos de até 3 palavras; a palavra falada fica amarela. Posição na área segura (centro x=470, y=1330; v3.7: conteúdo até 1240).
// Grupos da legenda v3 (mesma divisão de legendasV3) que ficariam menos de `min` segundos na tela.
// Ensaio 43662682124: com a divisão fixa de 3 em 3, a sobra do fim de uma frase (1–2 palavras ditas depressa) ficou
// 0,28 s na tela. Agora cada frase é dividida em grupos de 1 a 3 palavras pela divisão que MAXIMIZA o menor tempo de
// tela (início do grupo -> início do próximo; o último vai até o início da frase seguinte ou o fim da voz), com os
// tempos reais do alinhador; empate: menos grupos. Nenhum tempo é inventado e o mínimo de `min` não muda.
// Nome do produto indivisível (prova de fluxo completo, 15/11): com o CTA "Kit Lucro e Caixa no link do perfil" a divisão
// por tempo dava "Kit Lucro e | Caixa no link" e o avaliador reprovava (lucro_fora_do_nome_do_produto: "Lucro" na tela
// sem "& Caixa"). Nenhum corte cai dentro de "[Kit] Lucro e/& Caixa"; o grupo pode ter 4 palavras só se for exatamente
// "Kit Lucro e Caixa".
const chave=w=>String(w?.word??'').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g,'').replace(/[^\p{L}\p{N}&]/gu,'');
export function nomesProdutoV3(words){
 const s=[];for(let i=0;i+2<words.length;i++)if(chave(words[i])==='lucro'&&['e','&'].includes(chave(words[i+1]))&&chave(words[i+2])==='caixa')s.push([i>0&&chave(words[i-1])==='kit'?i-1:i,i+3]);
 return s;
}
// Sincronia quadro a quadro (GPT-6, 15/11): cada cena tinha "-t (fim-início)" e o ffmpeg arredondava PARA CIMA o número
// de quadros de cada uma; o erro acumulava (~0,5 quadro por cena) e o cartão do CTA entrava 3 quadros (0,1 s) depois da
// 1ª palavra (MP4 de 32,7 s: troca em 29,30 s; fala em 29,20 s). Agora as fronteiras são quantizadas no ABSOLUTO:
// a cena i vai do quadro round(início*30) ao round(fim*30) e o total é round(duração*30) — sem acúmulo.
export const FPS_V3=30;
export function quadrosPorCena(cenas,duration,fps=FPS_V3){
 const f=t=>Math.round(t*fps),n=cenas.map((c,i)=>(i+1<cenas.length?f(cenas[i+1].start):f(duration))-f(i===0?0:c.start));
 if(n.some(x=>!(x>0)))throw Error('v3_cena_sem_quadros');return n;
}
export function gruposV3(words,porFala,fim){
 const r=[];let ini=0;const nomes=nomesProdutoV3(words);
 const corteProibido=j=>nomes.some(([a,b])=>a<j&&j<b),grupoNome=(i,j)=>nomes.some(([a,b])=>a===i&&b===j);
 for(const n of porFala){
  const st=k=>k<ini+n?words[k].start:(words[ini+n]?words[ini+n].start:(Number.isFinite(fim)?fim:words[ini+n-1].end));
  const dp=new Map([[ini+n,{min:Infinity,cortes:[]}]]);
  for(let i=ini+n-1;i>=ini;i--){let best=null;
   if(corteProibido(i)){dp.set(i,null);continue;}
   for(let k=4;k>=1;k--){const j=i+k;if(j>ini+n||(k===4&&!grupoNome(i,j))||corteProibido(j))continue;const prox=dp.get(j);if(!prox)continue;const m=Math.min(st(j)-st(i),prox.min);
    if(!best||m>best.min+1e-9||(Math.abs(m-best.min)<=1e-9&&prox.cortes.length+1<best.cortes.length))best={min:m,cortes:[[i,j],...prox.cortes]};}
   dp.set(i,best);}
  if(!dp.get(ini))throw Error('v3_legenda_nome_produto_dividido');
  r.push(...dp.get(ini).cortes);ini+=n;}
 if(ini!==words.length)throw Error('v3_legenda_contagem');
 return r;
}
// Grupos (a mesma divisão de legendasV3) que ficariam menos de `min` segundos na tela.
export function gruposCurtosV3(words,porFala,fim,min=0.3){const g=gruposV3(words,porFala,fim);
 return g.map(([a],i)=>{const fimGrupo=i+1<g.length?words[g[i+1][0]].start:fim;return [a,fimGrupo-words[a].start];}).filter(([,d])=>!(d>=min)).map(([a,d])=>`${a}:${d.toFixed(2)}`);}
// Dependências reais do alinhamento por frase (ffmpeg/ffprobe e o mesmo align.py do áudio inteiro).
export function depsFrases(run=command){return {
 silenciosDe:(wav,dur)=>lerSilencios(run('ffmpeg',['-hide_banner','-nostats','-i',wav,'-af',`silencedetect=noise=${SILENCIO_DB}dB:d=${SILENCIO_MIN_S}`,'-f','null','-']),dur),
 pcmDe:wav=>{const sr=Number(JSON.parse(run('ffprobe',['-v','error','-select_streams','a:0','-show_entries','stream=sample_rate','-of','json',wav])).streams?.[0]?.sample_rate);if(!(sr>0))throw Error('v3_frases_sr');
  const buf=command('ffmpeg',['-v','error','-i',wav,'-f','s16le','-ac','1','-ar',String(sr),'pipe:1'],{buffer:true}),ab=new ArrayBuffer(buf.length-buf.length%2);new Uint8Array(ab).set(buf.subarray(0,ab.byteLength));return {amostras:new Int16Array(ab),sr};},
 gravarTrecho:(amostras,a,b,sr,arq)=>{const raw=Buffer.from(amostras.buffer,amostras.byteOffset+a*2,(b-a)*2);const tmp=arq+'.pcm';writeFileSync(tmp,raw);run('ffmpeg',['-y','-v','error','-f','s16le','-ar',String(sr),'-ac','1','-i',tmp,'-c:a','pcm_s16le',arq]);},
 alinharTrecho:async(arq,texto)=>{writeFileSync(arq+'.txt',texto);runAligner([arq,arq+'.txt',arq+'.json']);return JSON.parse(readFileSync(arq+'.json','utf8'));},
 // GPT-6 (ensaio 43785769084): todas as configurações reais do alinhador para UMA frase, na ordem; a frase escolhe a 1ª
 // que passa nas duas verificações (palavras/tempos e cobertura/cauda)
 alternativasTrecho:async(arq,texto)=>{writeFileSync(arq+'.txt',texto);runAligner([arq,arq+'.txt',arq+'.alt.json','todas']);return JSON.parse(readFileSync(arq+'.alt.json','utf8')).candidatos||[];}
};}
// v3.9/v3.10: a legenda fica logo abaixo do conteúdo (quadros.py CB=1250), sempre na mesma altura, acima da interface (1470)
export const LEGENDA_Y=1380;  // v3.11: logo abaixo do conteúdo (CB=1320); borda inferior medida no vídeo, acima de 1470
export const DESTAQUE_MIN_S=0.12;
export function legendasV3(words,porFala=[words.length],fim=undefined){
 const t=v=>{const cs=Math.round(v*100);return `${Math.floor(cs/360000)}:${String(Math.floor(cs/6000)%60).padStart(2,'0')}:${String(Math.floor(cs/100)%60).padStart(2,'0')}.${String(cs%100).padStart(2,'0')}`;};
 const clean=s=>String(s).trim().replace(/[{}\\\r\n]/g,'');
 const head=`[Script Info]\nPlayResX: 1080\nPlayResY: 1920\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: G,Inter ExtraBold,74,&H00FFFFFF,&H00FFFFFF,&H00140D09,&H99000000,-1,0,0,0,100,100,0,0,1,6,0,5,64,140,0,1\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n`;
 const ev=[],grupos=[];let ini=0;
 // Grupos nunca atravessam o fim de uma fala (frase); a divisão é a de gruposV3 (a mesma da verificação de tempo).
 grupos.push(...gruposV3(words,porFala,fim));
 for(const [a,b] of grupos){const grp=words.slice(a,b),fimGrupo=Math.max((words[b]||{start:grp.at(-1).end}).start,grp.at(-1).end);
  const fins=grp.map((w,k)=>Math.max((grp[k+1]||words[b]||{start:w.end}).start,w.end));
  // NC-1048-01: se o destaque de alguma palavra ficaria menos de DESTAQUE_MIN_S na tela (palavra instantânea do
  // alinhador), o grupo inteiro aparece destacado de forma estável do início ao fim do grupo — nenhum tempo é inventado.
  if(grp.some((w,k)=>fins[k]-w.start<DESTAQUE_MIN_S)){ev.push(`Dialogue: 0,${t(grp[0].start)},${t(fimGrupo)},G,,0,0,0,,{\\pos(470,${LEGENDA_Y})}{\\c&H000AD6FF&}`+grp.map(x=>clean(x.word)).join(' '));continue;}
  for(let k=0;k<grp.length;k++){const w=grp[k];
  ev.push(`Dialogue: 0,${t(w.start)},${t(fins[k])},G,,0,0,0,,{\\pos(470,${LEGENDA_Y})}`+grp.map((x,i)=>i===k?`{\\c&H000AD6FF&}${clean(x.word)}{\\c&H00FFFFFF&}`:clean(x.word)).join(' '));}}
 // Garantia no arquivo gerado: nenhum evento de legenda com menos de DESTAQUE_MIN_S na tela.
 const curto=ev.find(l=>{const c=l.split(','),x=v=>{const [h,m,q]=v.split(':');return +h*3600+ +m*60+ +q;};return x(c[2])-x(c[1])<DESTAQUE_MIN_S-0.015;});// folga de 1 centésimo do arredondamento do .ass
 if(curto)throw Error('v3_legenda_evento_curto');
 return head+ev.join('\n')+'\n';
}
function pcmOf(file){return command('ffmpeg',['-v','error','-i',file,'-f','f32le','-ac','1','-ar','24000','pipe:1'],{buffer:true});}
export async function renderV3(specPath,base,{geminiKey,config,preview=true,synthesize=tts,padrao=null,avaliarImpl=avaliar,align=null,oferta=ofertaPublicada,commit=process.env.GITHUB_SHA||null,note=m=>console.log(m)}={}){
 assertVoice(config,config?.voz_fixa,{preview});
 const spec=await carregarSpec(specPath),numeros=await conferirNumeros(spec);
 if(numeros.length)throw Error('v3_numeros_divergentes:'+numeros.join('+'));
 if(/[\[\]';:,\\]/.test(base))throw Error('unsafe_media_path');
 await mkdir(dirname(base),{recursive:true});
 const speech=spec.falas.map(f=>f.texto).join(' ');
 // Prévia real 43545028933: ppm=188,3 (limite 185) no roteiro v3, mais denso em números que o v2. Mesma voz e estilo,
 // com pedido explícito de ritmo mais calmo e pausa curta entre frases.
 const generated=await synthesize(speech,config.voz_fixa,geminiKey,{model:config.modelo,freeTierConfirmed:config.nivel_gratuito_confirmado,style:ESTILO_V3});
 assertVoice(config,generated.voice,{preview,model:generated.model});
 await writeFile(base+'.pcm',generated.pcm);await writeFile(base+'-roteiro.txt',speech);
 let clipping=false;for(let i=0;i+1<generated.pcm.length;i+=2)if(Math.abs(generated.pcm.readInt16LE(i))>=32760){clipping=true;break;}
 // Mesma cadeia do v2, mas o loudnorm da voz em DUAS passagens (prévia real: voice_loudness e ducking fora do alvo).
 command('ffmpeg',['-y','-f','s16le','-ar','24000','-ac','1','-i',base+'.pcm','-c:a','pcm_s16le',base+'-voz-bruta.wav']);
 const nPalavras=speech.split(/\s+/).filter(Boolean).length,duracaoBruta=duracaoAudio(base+'-voz-bruta.wav'),atempo=atempoVoz(nPalavras,duracaoBruta);
 note(`VOZ_V3 palavras=${nPalavras} duracaoBruta=${duracaoBruta.toFixed(2)} ppmBruto=${(nPalavras/duracaoBruta*60).toFixed(2)} atempo=${atempo}`);
 command('ffmpeg',['-y','-i',base+'-voz-bruta.wav','-af',filtroVozV3(atempo),'-c:a','pcm_s16le',base+'-voz-tratada.wav']);
 normalizeTwoPass(base+'-voz-tratada.wav',base+'-voz.wav',{I:-16,TP:-1.5,LRA:7});
 // NC-1052-01: a duração vem do WAV EFETIVAMENTE processado (o atempo muda a duração); usada no alinhamento, nas
 // cenas, nas legendas, na composição e nas métricas.
 const voiceDuration=duracaoAudio(base+'-voz.wav');
 // v3.4: alinhamento por frase (pausas medidas, cortes em amostras, eixo único); se não houver prova de que as pausas
 // separam as falas certas, volta ao alinhamento do áudio inteiro, que segue as validações de sempre.
 let alignment=null;
 if(align)alignment=await align(base+'-voz.wav',speech);
 else{
  // o alinhamento inteiro é feito no máximo UMA vez: serve de guia de fronteiras (quando faltam pausas) e de reserva
  const inteiro=async()=>{runAligner([base+'-voz.wav',base+'-roteiro.txt',base+'-alignment.json']);return JSON.parse(await readFile(base+'-alignment.json','utf8'));};
  const porFrase=await alinharPorFrases({wav:base+'-voz.wav',falas:spec.falas.map(f=>f.texto),duracao:voiceDuration,base,note,deps:depsFrases(),inteiro});
  if(porFrase.ok)alignment=porFrase.alignment;
  else alignment=porFrase.inteiro??await inteiro();
 }
 // Prévia real 43594272962 (voz mais calma): o modelo small deixou 5 palavras curtas instantâneas (início === fim).
 // A regra do v3 passa a ser pelo EFEITO VISÍVEL, não por contagem arbitrária: tempos exatamente do alinhador, no
 // máximo 10% das palavras instantâneas, e todo grupo de legenda (até 3 palavras, nunca atravessa frase) na tela por
 // pelo menos 0,30 s. Se algum grupo ficaria curto demais, reprova.
 const words=alignedWords(alignment,speech,voiceDuration,{toleraDuracaoZero:Math.floor(nPalavras*0.1)});
 const curtos=gruposCurtosV3(words,spec.falas.map(f=>f.texto.split(/\s+/).filter(Boolean).length),voiceDuration);
 if(curtos.length)throw Error('v3_legenda_grupo_curto:'+curtos.slice(0,3).join(','));
 const {duration,firstCta}=shortTiming(voiceDuration,words,CTA_V3);
 // Início de cada fala = início real da 1ª palavra dela.
 let cursor=0;const cenas=spec.falas.map((f,i)=>{const n=f.texto.split(/\s+/).filter(Boolean).length,start=i===0?0:words[cursor].start;cursor+=n;return {quadro:f.quadro,start};});
 cenas.forEach((c,i)=>{c.end=i+1<cenas.length?cenas[i+1].start:duration;});
 if(cursor!==words.length||cenas.some(c=>!(c.end-c.start>0.4)))throw Error('v3_cenas_invalidas');
 // Música licenciada (CC0) com hash conferido; mix com ducking; loudnorm em duas passagens.
 const track=await licensedTrack({theme:'financas',manifest:MANIFEST});
 const trackPath=join(ROOT,track.arquivo);
 command('ffmpeg',['-y','-i',base+'-voz.wav','-i',trackPath,'-filter_complex',mixGraph(duration),'-map','[mix]','-t',String(duration),base+'-mix-pass1.wav','-map','[reference]','-t',String(duration),base+'-musica-reference.wav','-map','[stem]','-t',String(duration),base+'-musica-ducked.wav']);
 normalizeTwoPass(base+'-mix-pass1.wav',base+'-mix.wav',{TP:MIX_TRUE_PEAK_ALVO});
 // Quadros desenhados (as medidas do desenho NÃO são usadas na avaliação; quem mede é medir.py no vídeo).
 const desenho=JSON.parse(command('python3',['-E','-P',join(ROOT,'scripts/shorts-v3/quadros.py'),ROOT,join(ROOT,specPath),base+'-quadros']));
 await writeFile(base+'-legendas.ass',legendasV3(words,spec.falas.map(f=>f.texto.split(/\s+/).filter(Boolean).length),voiceDuration));
 // Cortes secos entre quadros (sem transição deslizante/fundida): todo estado do vídeo é um quadro desenhado inteiro,
 // dentro da área segura — a varredura completa do MP4 (medir.py) não encontra texto cortado ou em movimento.
 const inputs=[],parts=[];
 const nq=quadrosPorCena(cenas,duration);
 cenas.forEach((c,i)=>{inputs.push('-loop','1','-framerate','30','-t',String((nq[i]+2)/30),'-i',desenho.quadros[c.quadro]);parts.push(`[${i}:v]scale=1080:1920,fps=30,format=yuv420p,setsar=1,trim=end_frame=${nq[i]}[s${i}]`);});
 parts.push(cenas.map((_,i)=>`[s${i}]`).join('')+`concat=n=${cenas.length}:v=1:a=0[vx]`);const last='vx';
 const fontsdir=dirname(join(ROOT,'assets/fonts/Inter-ExtraBold.ttf'));
 parts.push(`[${last}]ass=${base}-legendas.ass:fontsdir=${fontsdir},trim=duration=${duration}[v]`);
 await writeFile(base+'-filter.txt',parts.join(';\n'));
 command('ffmpeg',['-y','-filter_threads','1',...inputs,'-i',base+'-mix.wav','-filter_complex_script',base+'-filter.txt','-map','[v]','-map',`${cenas.length}:a`,'-t',String(duration),'-c:v','libx264','-threads','2','-preset','fast','-pix_fmt','yuv420p','-c:a','aac','-b:a','192k','-movflags','+faststart',base+'.mp4']);
 // Áudio: mesmos critérios do v2 (só os de áudio/CTA).
 const voice=audioMetrics(base+'-voz.wav'),mix=audioMetrics(base+'.mp4'),windows=words.map(w=>({start:w.start,end:w.end}));
 const musicDb=rmsDb(pcmOf(base+'-musica-ducked.wav'),windows),referenceDb=rmsDb(pcmOf(base+'-musica-reference.wav'),windows),voiceDb=rmsDb(pcmOf(base+'-voz.wav'),windows);
 let internalSilence=0;for(let i=0;i<voice.starts.length;i++)if(voice.starts[i]>.1&&voice.starts[i]<words.at(-1).end-.1)internalSilence=Math.max(internalSilence,(voice.ends[i]??voiceDuration)-voice.starts[i]);
 const probe=JSON.parse(command('ffprobe',['-v','error','-show_format','-show_streams','-of','json',base+'.mp4'])),videoDuration=Number(probe.format.duration);
 const metrics={musicBedLufs:audioMetrics(base+'-musica-reference.wav').lufs,ppm:words.length/voiceDuration*60,internalSilence,clipping:clipping||voice.peak>=0,voiceLufs:voice.lufs,duration,videoDuration,musicDetected:Number.isFinite(musicDb)&&musicDb>-70,duckingDb:referenceDb-musicDb,voiceMusicDb:voiceDb-musicDb,mixLufs:mix.lufs,truePeak:mix.peak,ctaSeconds:duration-firstCta,cta:ctaFalado(words),voiceFixed:generated.voice===config.voz_fixa,videoFrames:Math.round(videoDuration*30)};
 const audio=quality(metrics,{cta:CTA_V3}).reasons.filter(r=>AUDIO_REASONS.has(r));
 if(Math.abs(videoDuration-duration)>0.15)audio.push('video_incomplete');
 // Laboratório de Criativos: MEDE o vídeo renderizado INTEIRO (todo estado visual distinto do MP4, OCR + correlação
 // com as capturas reais); o júri de IA recebe um quadro por fala,
 // confere as afirmações e a oferta publicada, e o júri de IA dá as notas. Nada declarado pelo criativo vale como medida.
 const quadros=[],quadrosJuri=[];
 for(const c of cenas){const t=String(Math.min(c.end-0.05,c.start+Math.min(1.2,(c.end-c.start)*0.7))),p=`${base}-medir-${quadros.length}.png`,pj=`${base}-juri-${quadros.length}.png`;
  command('ffmpeg',['-y','-v','error','-ss',t,'-i',base+'.mp4','-frames:v','1',p]);command('ffmpeg',['-y','-v','error','-i',p,'-vf','scale=540:960',pj]);quadros.push(p);quadrosJuri.push(await readFile(pj));}
 const provasMedir=provasParaMedir(spec,await conferirManifesto(spec));
 await writeFile(base+'-medir.json',JSON.stringify({video:base+'.mp4',pasta_estados:base+'-estados',provas:provasMedir}));
 const medicao=JSON.parse(command('python3',['-E','-P',join(ROOT,'scripts/criativos/medir.py'),base+'-medir.json']));
 for(const [i,q] of (medicao.quadros||[]).entries())if(q.nao_lidos?.length||q.tinta_sem_leitura?.length||q.fora?.length)note(`TEXTO_V3 estado=${i} nao_lidos=${JSON.stringify(q.nao_lidos||[])} tinta=${JSON.stringify(q.tinta_sem_leitura||[])} fora=${JSON.stringify(q.fora||[])}`);
 note('PROVAS_V3 '+JSON.stringify((medicao.medidas?.provasLegiveis||[]).map(p=>({c:String(p.captura).split('/').pop(),v:p.valor,h:p.altura_px,t:p.tentativas})))+' correl='+JSON.stringify((medicao.medidas?.provas||[]).map(p=>[String(p.captura).split('/').pop(),p.correlacao,p.exclusiva])));
 const O=spec.oferta,cat=precosOficiais()[spec.sku];
 let oficial=null;try{oficial=await oferta(spec.slug);}catch(e){note('OFERTA_PUBLICADA indisponivel '+String(e.message||e).slice(0,60));}
 const criativo={sku:spec.sku,falas:spec.falas.map(f=>f.texto),oferta:{nome:O.nome,preco:O.preco},celulasExigidas:celulasExigidas(provasMedir)};
 const pad=validarPadrao(padrao||montarPadrao({evidencia:[],geradoEm:'base'}));
 const avaliacao=await avaliarImpl({criativo,padrao:pad,quadrosPng:quadrosJuri,medicao,permitidos:permitidosDaProveniencia(await conferirManifesto(spec),cat?.[1]),oficial,key:geminiKey});
 if(audio.length){avaliacao.aprovado=false;avaliacao.decisao='DESCARTADO';avaliacao.motivos=[...audio.map(r=>'audio:'+r),...avaliacao.motivos];}
 const qc={audio:{ok:audio.length===0,reasons:audio},metrics,medicao,avaliacao,padrao:pad.geradoEm,criterios:CRITERIOS.map(c=>c.id),track,mode:preview?'preview':'production'};
 await writeFile(base+'-qc.json',JSON.stringify(qc,null,2));
 const decisao=registrarDecisao({videoBytes:await readFile(base+'.mp4'),sku:spec.sku,avaliacao,padrao:pad,commit,oficial,chave:process.env.CRIATIVOS_DECISAO_KEY||null});await writeFile(base+'-decisao.json',JSON.stringify(decisao,null,2));await writeFile(base+'-cenas.json',JSON.stringify(cenas,null,2));
 note(`CRIATIVO_V3 ${spec.sku} decisao=${avaliacao.decisao} nota_geral=${avaliacao.nota_geral??'n/d'} notas=${avaliacao.juri?JSON.stringify(avaliacao.juri.notas):'n/d'} motivos=${avaliacao.motivos.join(',')||'-'}${avaliacao.erro?' erro='+avaliacao.erro:''}`);
 for(const p of avaliacao.juri?.problemas||[])note('PROBLEMA '+p);for(const p of avaliacao.juri?.melhorias||[])note('MELHORIA '+p);
 const n2=x=>Number.isFinite(x)?x.toFixed(2):'NaN';
 note(`AUDIO_V3 mixLufs=${n2(mix.lufs)} truePeak=${n2(mix.peak)} voiceLufs=${n2(metrics.voiceLufs)} duckingDb=${n2(metrics.duckingDb)} voiceMusicDb=${n2(metrics.voiceMusicDb)} musicBedLufs=${n2(metrics.musicBedLufs)} ppm=${n2(metrics.ppm)} silencio=${n2(metrics.internalSilence)} duracao=${n2(duration)} ${audio.length?'falhas='+audio.join('+'):'ok'}`);
 return {file:base+'.mp4',duration,qc,avaliacao,decisao};
}
