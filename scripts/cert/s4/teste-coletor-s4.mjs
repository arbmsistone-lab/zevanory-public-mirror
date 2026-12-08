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
const res = await S4.processar().catch((e) => ({ erro: String(e?.stack || e) })); if (res.erro || /janela [12]|v24c|registro 1 /.test(JSON.stringify(res))) falha("processar/resumo " + JSON.stringify(res).slice(0, 600));
if (ss.size !== 0 || (await indexedDB.databases()).every((d) => d.name !== "s4-lote")) falha("lote cifrado ausente ou chave fora do IndexedDB");
// v1.2: a chave guardada é CryptoKey NÃO exportável (nenhum script lê os bytes).
const guardado = await new Promise((ok) => { const r = indexedDB.open("s4-lote", 1); r.onsuccess = () => { const q = r.result.transaction("l").objectStore("l").get("lote"); q.onsuccess = () => { r.result.close(); ok(q.result); }; }; });
if (!(guardado.k instanceof CryptoKey) || guardado.k.extractable !== false || await crypto.subtle.exportKey("raw", guardado.k).then(() => true, () => false)) falha("chave exportável");
console.log("PASS coletor v1.2: chave no IndexedDB é CryptoKey não exportável; nada no sessionStorage");
// v1.2: ABA NOVA (memória e sessionStorage zerados, mesmo IndexedDB): o lote continua legível e gera o mesmo estágio.
ss.clear(); new Function(fs.readFileSync(new URL("./coletor-s4.js", import.meta.url), "utf8"))();
const S4n = globalThis.__S4; if ((await S4n.preparar(b)).erro) falha("preparar na aba nova");
const e = await S4n.estagio(); if (e.lote !== loteEsperado) falha(`lote ${e.lote} != ${loteEsperado}`);
console.log(`PASS coletor: grade -> recomposição -> lote cifrado no IndexedDB -> aba nova -> estágio com o mesmo lote do CLI (${e.lote.slice(0, 16)}…)`);
// v1.2: validade de 72 h. Vencido, o próximo uso apaga lote e chave e recusa.
const agora = Date.now; Date.now = () => agora() + 72 * 3600 * 1000 + 1;
const v = await S4n.estagio(); Date.now = agora;
if (v.erro !== "LOTE_VENCIDO_APAGADO" || (await indexedDB.databases()).some((d) => d.name === "s4-lote")) falha("validade " + JSON.stringify(v));
console.log("PASS coletor v1.2: lote vencido (> 72 h) é apagado e recusado");
const a = await S4n.apagar(); if (a.idb.includes("s4-lote")) falha("apagar " + JSON.stringify(a));
console.log("PASS coletor: apagar remove chave e lote");
