// S4 CI: o coletor do navegador, fora do navegador (Node com IndexedDB em memória): confere hashes, recusa arquivo
// alterado, recompõe, cifra o lote no IndexedDB, gera o MESMO estágio do CLI (mesmo lote), bloqueia envio de SQL/dados
// pela rede e apaga tudo no fim. Uso: node teste-coletor-s4.mjs partes.tsv lote_esperado
import "fake-indexeddb/auto";
import fs from "node:fs";
const [, , partes, loteEsperado] = process.argv;
const ss = new Map();
globalThis.sessionStorage = { getItem: (k) => ss.get(k) ?? null, setItem: (k, v) => ss.set(k, String(v)), removeItem: (k) => ss.delete(k) };
const enviados = [];
globalThis.window = globalThis;
globalThis.fetch = async (u, o = {}) => { enviados.push([String(u), o.body?.length || 0]); return new Response("{}"); };
globalThis.XMLHttpRequest = class { open() {} send() {} };
Object.defineProperty(globalThis, "navigator", { value: { sendBeacon: (u, c) => { enviados.push([String(u), c?.length || 0]); return true; } }, configurable: true });
globalThis.document = { querySelectorAll: () => [] };
new Function(fs.readFileSync(new URL("./coletor-s4.js", import.meta.url), "utf8"))();
const S4 = globalThis.__S4, b64 = (f) => Buffer.from(fs.readFileSync(new URL(f, import.meta.url))).toString("base64");
const arqs = { leitura: "S4-leitura-db2.sql", recompor: "s4-recompor.mjs", estagio: "s4-estagio.mjs", ensaio: "S4-aplicar-ensaio.sql", efetivar: "S4-aplicar-efetivar.sql" };
const falha = (m) => { console.log("FAIL " + m); process.exit(1); };
const b = Object.fromEntries(Object.entries(arqs).map(([k, f]) => [k, b64(f)]));
const alterado = { ...b, leitura: Buffer.from(Buffer.from(b.leitura, "base64").toString() + " ").toString("base64") };
if ((await S4.preparar(alterado)).erro !== "HASH_DIVERGENTE") falha("arquivo alterado aceito");
const SEG = "ab".repeat(32), SEG_ERRADO = "cd".repeat(32);
const p = await S4.preparar(b); if (p.erro) falha("hashes: " + JSON.stringify(p.ok));
console.log("PASS coletor: hashes dos 5 arquivos conferem; arquivo alterado recusado");
S4.guardarRede();
await fetch("https://console.neon.tech/ai-api/query_name_generate", { method: "POST", body: "select 1" });
await fetch("https://x/api/history", { method: "POST", body: "INSERT INTO zevanory_restore_preservado.s4_estagio ..." });
await fetch("https://track.neon.tech/x", { method: "POST", body: "x".repeat(5000) });
navigator.sendBeacon("https://track.neon.tech/b", "dados zpc_records");
await fetch("https://track.neon.tech/ok", { method: "POST", body: "{\"evento\":\"clique\"}" });
const r = S4.rede();
if (enviados.length !== 1 || enviados[0][0] !== "https://track.neon.tech/ok" || r.bloqueados !== 4) falha("guarda de rede " + JSON.stringify({ enviados, r }));
console.log("PASS guarda de rede: IA de nomes, histórico com SQL, envio > 4 KB e beacon com dados bloqueados; telemetria pequena passa");
// coletar() lê a grade da tela; aqui a grade é substituída pelas linhas do psql (mesmo conteúdo).
const linhas = fs.readFileSync(partes, "utf8").split("\n").filter(Boolean);
const td = (t) => ({ textContent: t });
let aba = 0; const grade = [linhas.filter((l) => l.startsWith("G\t")), linhas.filter((l) => !l.startsWith("G\t"))];
document.querySelectorAll = (sel) => sel === "button" ? [{ innerText: "1: SELECT 1", click() { aba = 0; } }, { innerText: "2: FETCH 10", click() { aba = 1; } }, { innerText: "3: COMMIT", click() {} }]
  : grade[aba].map((l, i) => ({ querySelectorAll: () => [td(String(i + 1)), ...l.split("\t").map(td)] }));
globalThis.setTimeout = (f) => f();
const c = await S4.coletar(); if (c.linhas !== linhas.length) falha("coletar " + JSON.stringify(c));
// v1.3: sem o segredo externo, nada é cifrado nem gravado.
if ((await S4.processar()).erro !== "SEM_SEGREDO_EXTERNO" || (await indexedDB.databases()).some((d) => d.name === "s4-lote")) falha("processar sem segredo");
await S4.preparar(b, SEG); await S4.coletar();
const res = await S4.processar().catch((e) => ({ erro: String(e?.stack || e) })); if (res.erro || /janela [12]|v24c|registro 1 /.test(JSON.stringify(res))) falha("processar/resumo " + JSON.stringify(res).slice(0, 600));
console.log("PASS coletor v1.3: sem segredo externo nada é gravado; com segredo, lote cifrado");
const lerLote = () => new Promise((ok) => { const r = indexedDB.open("s4-lote", 1); r.onsuccess = () => { const q = r.result.transaction("l").objectStore("l").get("lote"); q.onsuccess = () => { r.result.close(); ok(q.result); }; }; });
const guardado = await lerLote();
if (ss.size !== 0 || !(guardado.k instanceof CryptoKey) || guardado.k.extractable !== false || await crypto.subtle.exportKey("raw", guardado.k).then(() => true, () => false)) falha("chave exportável ou fora do IndexedDB");
// Em repouso, a origem sozinha não decifra: a camada externa (chave do IndexedDB) devolve só o 2º cifrado.
const camadaBytes = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: guardado.iv }, guardado.k, guardado.ct));
const camada = new TextDecoder().decode(camadaBytes);
// marcadores longos do conteúdo real (bytes aleatórios não os produzem); e a 2ª camada só abre com o segredo externo
if (/public\.agent_runs|public\.zevanory_funnel|zpc_records/.test(camada) || (() => { try { JSON.parse(camada); return true; } catch { return false; } })()) falha("a chave do IndexedDB sozinha revela dados");
const segChave = await crypto.subtle.importKey("raw", Uint8Array.from(SEG.match(/../g).map((x) => parseInt(x, 16))), "AES-GCM", false, ["decrypt"]);
const interno = new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: guardado.iv1 }, segChave, camadaBytes));
if (!/public\.agent_runs/.test(interno)) falha("estrutura de 2 camadas não confere");
console.log("PASS coletor v1.3: chave não exportável; com só o IndexedDB, o conteúdo continua cifrado (2ª camada)");
// Aba nova: sem segredo recusa; segredo errado = ilegível e nada apagado; segredo certo = mesmo lote do CLI.
ss.clear(); new Function(fs.readFileSync(new URL("./coletor-s4.js", import.meta.url), "utf8"))();
const S4n = globalThis.__S4; if ((await S4n.preparar(b)).erro) falha("preparar na aba nova");
if ((await S4n.estagio()).erro !== "SEM_SEGREDO_EXTERNO") falha("aba nova sem segredo");
await S4n.preparar(b, SEG_ERRADO);
if ((await S4n.estagio()).erro !== "LOTE_ILEGIVEL" || !(await indexedDB.databases()).some((d) => d.name === "s4-lote")) falha("segredo errado");
await S4n.preparar(b, SEG);
const e = await S4n.estagio(); if (e.lote !== loteEsperado) falha(`lote ${e.lote} != ${loteEsperado}`);
console.log(`PASS coletor: grade -> recomposição -> lote cifrado no IndexedDB -> aba nova -> estágio com o mesmo lote do CLI (${e.lote.slice(0, 16)}…)`);
// Corrupção: 1 byte alterado = ilegível (GCM), sem apagar sozinho.
const gravarLote = (v) => new Promise((ok) => { const r = indexedDB.open("s4-lote", 1); r.onsuccess = () => { const t = r.result.transaction("l", "readwrite"); t.objectStore("l").put(v, "lote"); t.oncomplete = () => { r.result.close(); ok(); }; }; });
const orig = await lerLote(); const ct2 = new Uint8Array(orig.ct); ct2[5] ^= 1; await gravarLote({ ...orig, ct: ct2.buffer });
if ((await S4n.estagio()).erro !== "LOTE_ILEGIVEL") falha("corrupção"); await gravarLote(orig);
console.log("PASS coletor v1.3: lote corrompido é recusado (LOTE_ILEGIVEL), nada apagado sozinho");
// Descarte com ERRO: nunca "apagado".
const delOrig = indexedDB.deleteDatabase.bind(indexedDB);
indexedDB.deleteDatabase = () => { const r = {}; queueMicrotask(() => r.onerror?.()); return r; };
const agora = Date.now; Date.now = () => agora() + 72 * 3600 * 1000 + 1;
const ve = await S4n.estagio(); Date.now = agora;
if (ve.erro !== "LOTE_VENCIDO_DESCARTE_FALHOU" || ve.falha !== "DESCARTE_ERRO") falha("vencido com erro de descarte " + JSON.stringify(ve));
const ae = await S4n.apagar(); if (ae.descartado !== false || ae.falha !== "DESCARTE_ERRO") falha("apagar com erro " + JSON.stringify(ae));
// Interrupção: deleteDatabase lança.
indexedDB.deleteDatabase = () => { throw new Error("interrompido"); };
const ai = await S4n.apagar(); if (ai.descartado !== false || ai.falha !== "DESCARTE_ERRO") falha("apagar interrompido " + JSON.stringify(ai));
// Exclusão "bem-sucedida" sem efeito real: o banco continua listado -> DESCARTE_NAO_CONFIRMADO.
indexedDB.deleteDatabase = () => { const r = {}; queueMicrotask(() => r.onsuccess?.()); return r; };
const an = await S4n.apagar(); if (an.descartado !== false || an.falha !== "DESCARTE_NAO_CONFIRMADO") falha("sucesso falso " + JSON.stringify(an));
indexedDB.deleteDatabase = delOrig;
console.log("PASS coletor v1.3: erro, interrupção e sucesso sem efeito NUNCA são declarados como descarte");
// Bloqueio: outra conexão aberta na origem impede a exclusão -> DESCARTE_BLOQUEADO.
const aberta = await new Promise((ok) => { const r = indexedDB.open("s4-lote", 1); r.onsuccess = () => ok(r.result); });
const ab = await S4n.apagar(); if (ab.descartado !== false || ab.falha !== "DESCARTE_BLOQUEADO") falha("bloqueio " + JSON.stringify(ab));
aberta.close(); await new Promise((r) => queueMicrotask(r));
console.log("PASS coletor v1.3: bloqueio por conexão aberta é falha explícita");
// Observação real do IndexedDB: um delete "bloqueado" fica pendente e conclui quando a outra conexão fecha. O coletor
// já devolveu falha (conservador); o estado final é conferido por databases(), nunca presumido.
await new Promise((r) => setTimeout(r, 0));
// Vencido com descarte efetivo (novo lote).
await S4n.preparar(b, SEG); await S4n.coletar(); if ((await S4n.processar()).erro) falha("reprocessar");
Date.now = () => agora() + 72 * 3600 * 1000 + 1; const v = await S4n.estagio(); Date.now = agora;
if (v.erro !== "LOTE_VENCIDO_APAGADO" || (await indexedDB.databases()).some((d) => d.name === "s4-lote")) falha("validade " + JSON.stringify(v));
console.log("PASS coletor v1.2/1.3: lote vencido (> 72 h) só é dado como apagado com descarte comprovado");
const a = await S4n.apagar(); if (a.descartado !== true || a.idb.includes("s4-lote")) falha("apagar " + JSON.stringify(a));
console.log("PASS coletor: apagar remove chave e lote (descarte comprovado)");
