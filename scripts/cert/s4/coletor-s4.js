// S4 v1: coletor para o editor SQL do console Neon (colado na própria aba, em etapas). Mesmo método do coletor S3 v2.3.2.
// Dados lidos do db-2 ficam SÓ nesta aba: em memória e, para sobreviver à troca de conta Neon na MESMA aba, no IndexedDB
// do console CIFRADOS (AES-256-GCM). v1.2: a chave é uma CryptoKey NÃO EXPORTÁVEL guardada no mesmo IndexedDB (sobrevive ao
// fechamento da aba e à troca de conta; nenhum script consegue ler os bytes da chave), com validade de 72 h: vencida, o
// lote e a chave são apagados no próximo uso. Antes (v1.1) a chave ficava no sessionStorage e se perdia ao fechar a aba
// (perda do lote de 02/12). Nada sai do navegador a não ser para o próprio prod-02
// (estágio colado no editor). A guarda de rede bloqueia o envio de texto de SQL/dados para fora (IA de nome de consulta,
// histórico, telemetria) e registra só tamanhos. Hashes dos arquivos, conferidos antes de qualquer uso:
const S4_SHA = {
  leitura: "b06d678f19bc05eb280cba74ad3a855bb94189f23b233245b76958ecf70f1b78",
  recompor: "32a608361cf3b6fd7d99fa57597cb6eaeb08137998fd8e76e41a0d0fada71fd8",
  estagio: "ecefa25424b0e2608998a30296e587ad4e41b57f0a32f8ad3de8ffad144530fa",
  ensaio: "82dcc1ea6afbf6a73987a88b6b2a7086d7958865215e3f0a0f5b86a30a3f85c3",
  efetivar: "2405a5ddaeecd31fb36bc285964ffa0884563e550ab2109e9d6a4d115898ca2d",
};
window.__S4 = (() => {
  const enc = new TextEncoder(), dec = new TextDecoder();
  const de64 = (b) => dec.decode(Uint8Array.from(atob(b), (c) => c.charCodeAt(0)));
  const hex = (u) => [...new Uint8Array(u)].map((x) => x.toString(16).padStart(2, "0")).join("");
  const sha = async (s) => hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));
  const carregaModulo = (src, nomes) => {
    // Sem import dinâmico (CSP do console): tira 'export' e o bloco CLI (import.meta) e avalia como função.
    const corpo = src.slice(0, src.indexOf("// CLI")).replace(/^export /gm, "");
    return new Function(corpo + `; return {${nomes.join(",")}};`)();
  };
  const st = { txt: {}, f: null, linhas: null, rede: { bloqueados: 0, bytes_bloqueados: 0, enviados: 0, bytes_enviados: 0 } };
  const IDB = "s4-lote", VALIDADE_MS = 72 * 3600 * 1000;
  const idb = () => new Promise((ok, no) => { const r = indexedDB.open(IDB, 1); r.onupgradeneeded = () => r.result.createObjectStore("l"); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
  const ler = async (k) => { const db = await idb(); try { return await new Promise((ok, no) => { const r = db.transaction("l").objectStore("l").get(k); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); }); } finally { db.close(); } };
  const gravar = async (k, v) => { const db = await idb(); try { await new Promise((ok, no) => { const t = db.transaction("l", "readwrite"); t.objectStore("l").put(v, k); t.oncomplete = ok; t.onerror = () => no(t.error); }); } finally { db.close(); } };
  const apagarBanco = () => new Promise((ok) => { const r = indexedDB.deleteDatabase(IDB); r.onsuccess = r.onerror = r.onblocked = () => ok(); });
  const MARCAS = ["s4_estagio", "s4_aplicar", "s4_reverter", "s4_partes", "S4-leitura", "zpc_records"];
  const bloquear = (url, corpo) => {
    const s = typeof corpo === "string" ? corpo : "", n = s.length || (corpo && (corpo.byteLength || corpo.size)) || 0;
    const b = /\/ai-api\//.test(String(url)) || MARCAS.some((m) => s.includes(m)) || n > 4096;
    if (b) { st.rede.bloqueados++; st.rede.bytes_bloqueados += n; } else { st.rede.enviados++; st.rede.bytes_enviados += n; }
    return b;
  };
  return {
    // 0) Guarda de rede (antes de colar qualquer SQL): WebSocket do banco passa; fetch/XHR/beacon com texto de SQL/dados,
    //    para a IA de nomes ou acima de 4 KB são BLOQUEADOS. Registra só contagens e tamanhos.
    guardarRede() {
      if (window.__s4rede) return { ja: true };
      const f0 = window.fetch.bind(window), x0 = XMLHttpRequest.prototype.send, b0 = navigator.sendBeacon?.bind(navigator);
      window.fetch = (u, o = {}) => bloquear(u?.url || u, o.body) ? Promise.resolve(new Response("{}", { status: 200, headers: { "content-type": "application/json" } })) : f0(u, o);
      XMLHttpRequest.prototype.send = function (c) { if (bloquear(this.__u, c)) return; return x0.call(this, c); };
      const op = XMLHttpRequest.prototype.open; XMLHttpRequest.prototype.open = function (m, u, ...r) { this.__u = u; return op.call(this, m, u, ...r); };
      if (b0) navigator.sendBeacon = (u, c) => (bloquear(u, c) ? true : b0(u, c));
      window.__s4rede = true; return { ok: true };
    },
    rede: () => ({ ...st.rede }),
    // 1) Confere os arquivos e prepara as funções.
    async preparar(b64) {
      const ok = {};
      for (const k of Object.keys(S4_SHA)) { st.txt[k] = de64(b64[k]); ok[k] = (await sha(st.txt[k])) === S4_SHA[k]; }
      if (Object.values(ok).some((v) => !v)) { st.txt = {}; return { erro: "HASH_DIVERGENTE", ok }; }
      // s4-estagio importa recomporS4 só no CLI; aqui as duas funções entram pelo mesmo carregador.
      st.f = { ...carregaModulo(st.txt.recompor, ["recomporS4", "resumoS4"]), ...carregaModulo(st.txt.estagio, ["gerarEstagio"]) };
      return { ok };
    },
    sql: (k) => st.txt[k],
    estagioExecucao: (i) => st.txt.estagio_execucoes?.[i],
    // 2) Depois do Run da leitura no db-2: lê guarda e abas FETCH da grade (textContent, sem aparar), só em memória.
    async coletar() {
      const abas = [...document.querySelectorAll("button")].filter((b) => /^\d+:\s/.test(b.innerText.trim()));
      const rot = abas.map((b) => b.innerText.trim());
      if (rot.some((t) => /ERROR/i.test(t)) || !rot.some((t) => /COMMIT$/.test(t))) return { erro: "EXECUCAO_INCOMPLETA", rot };
      const linhas = [];
      for (const b of abas) {
        if (!/SELECT 1$|FETCH \d+$/.test(b.innerText.trim())) continue;
        b.click(); await new Promise((r) => setTimeout(r, 900));
        for (const tr of document.querySelectorAll("tr")) {
          const c = [...tr.querySelectorAll("td")].map((td) => td.textContent);
          if (c.length >= 4 && /^\d+$/.test(c[0]) && ["G", "H", "T", "P"].includes(c[1])) linhas.push(c.slice(1).join("\t"));
        }
      }
      if ([...new Set(linhas)].length !== linhas.length) return { erro: "LINHA_REPETIDA_NA_TELA" };
      st.linhas = linhas.join("\n");
      return { linhas: linhas.length, abas: rot.length };
    },
    // 3) Recompõe e confere tudo; guarda as linhas cifradas no IndexedDB da aba; devolve SÓ o resumo (metadados e hashes).
    async processar() {
      if (!st.linhas || !st.f) return { erro: "SEM_COLETA" };
      const b = await st.f.recomporS4(st.linhas); st.linhas = null;
      await apagarBanco();
      const k = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, k, enc.encode(JSON.stringify(b.linhas_partes)));
      await gravar("lote", { iv, ct, k, criado: Date.now() });
      return st.f.resumoS4(b);
    },
    // 4) Já na conta do prod-02 (mesma aba): abre o lote e monta o SQL de estágio (fica só em memória, para colar no editor).
    async estagio() {
      const v = await ler("lote");
      if (!v) return { erro: "SEM_LOTE" };
      if (!(v.k instanceof CryptoKey) || v.k.extractable !== false) { await apagarBanco(); return { erro: "CHAVE_INVALIDA_APAGADO" }; }
      if (!(Date.now() - v.criado < VALIDADE_MS)) { await apagarBanco(); return { erro: "LOTE_VENCIDO_APAGADO" }; }
      const linhas = JSON.parse(dec.decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: v.iv }, v.k, v.ct)));
      const e = await st.f.gerarEstagio(linhas); st.txt.estagio_execucoes = e.execucoes;
      return { lote: e.lote, linhas: e.linhas, execucoes: e.execucoes.length, bytes: e.execucoes.map((x) => enc.encode(x).length) };
    },
    // 5) Ao final (ou em qualquer interrupção): apaga lote, chave e textos. Depois, recarregar a aba limpa a grade.
    async apagar() {
      st.linhas = null; st.txt = {}; st.f = null;
      await apagarBanco();
      return { idb: (await indexedDB.databases?.())?.map((d) => d.name) ?? "n/d" };
    },
  };
})();
