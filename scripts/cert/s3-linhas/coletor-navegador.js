// S3-linhas v2.3.2: coletor para o editor SQL do console Neon (colado na própria aba, em etapas).
// Hashes brutos e chave ficam SÓ na memória desta aba; a única saída é a evidência HMAC.
// Hashes dos arquivos, conferidos aqui antes de qualquer uso:
const S3V23_SHA = {
  sql: "db62dae0c8bd79eb2a65d7d07e234e7bedc120206b95352df3a43a71b4e6c9cc",
  recompor: "199bc12564faaf5240876d6d979fb59bb2db425e0da06cad171030c650df92c3",
  transformar: "47b5e145d7823968805aa34275f5b47431f8bfe4f37948ac1eb40c021e5c0a48",
};
window.__S3V23 = (() => {
  const enc = new TextEncoder();
  const de64 = (b) => new TextDecoder().decode(Uint8Array.from(atob(b), (c) => c.charCodeAt(0)));
  const sha = async (s) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(s)))].map((x) => x.toString(16).padStart(2, "0")).join("");
  const carregaModulo = (src, nomes) => {
    // Sem import dinâmico (CSP do console): tira 'export' e o bloco CLI (import.meta) e avalia como função.
    const corpo = src.slice(0, src.indexOf("// CLI")).replace(/^export /gm, "");
    return new Function(corpo + `; return {${nomes.join(",")}};`)();
  };
  const st = { sql: null, f: null, partes: null };
  return {
    // 1) Confere os três arquivos e prepara as funções. Gera a chave só se ainda não existir nesta aba
    //    (a mesma chave nas duas coletas: sessionStorage da aba sobrevive à troca de conta na mesma aba).
    async preparar(b64sql, b64rec, b64tra) {
      const sql = de64(b64sql), rec = de64(b64rec), tra = de64(b64tra);
      const ok = { sql: (await sha(sql)) === S3V23_SHA.sql, recompor: (await sha(rec)) === S3V23_SHA.recompor, transformar: (await sha(tra)) === S3V23_SHA.transformar };
      if (!ok.sql || !ok.recompor || !ok.transformar) return { erro: "HASH_DIVERGENTE", ok };
      st.sql = sql;
      st.f = { ...carregaModulo(rec, ["recompor"]), ...carregaModulo(tra, ["transformar"]) };
      if (!sessionStorage.getItem("s3v23:k")) sessionStorage.setItem("s3v23:k", [...crypto.getRandomValues(new Uint8Array(32))].map((x) => x.toString(16).padStart(2, "0")).join(""));
      return { ok, chave: "presente_em_sessionStorage_da_aba" };
    },
    sql: () => st.sql,
    // 2) Depois do Run: lê a guarda e todas as abas FETCH da grade (texto da tela), só em memória.
    async coletar() {
      const abas = [...document.querySelectorAll("button")].filter((b) => /^\d+:\s/.test(b.innerText.trim()));
      const rot = abas.map((b) => b.innerText.trim());
      if (rot.some((t) => /ERROR/i.test(t)) || !rot.some((t) => /COMMIT$/.test(t))) return { erro: "EXECUCAO_INCOMPLETA", rot };
      const linhas = [];
      for (const b of abas) {
        const t = b.innerText.trim();
        if (!/SELECT 1$|FETCH \d+$/.test(t)) continue;
        b.click(); await new Promise((r) => setTimeout(r, 900));
        // v2.3.2: lê o textContent de cada célula (o innerText apara espaços nas pontas e cortava 1 caractere
        // de pedaços que começam com espaço; o recompor detectou: PARTES_TRUNCADA, falha fechada).
        for (const tr of document.querySelectorAll("tr")) {
          const c = [...tr.querySelectorAll("td")].map((td) => td.textContent);
          if (c.length >= 4 && /^\d+$/.test(c[0]) && ["G", "H", "T", "P"].includes(c[1])) linhas.push(c.slice(1).join("\t"));
        }
      }
      st.partes = [...new Set(linhas)].length === linhas.length ? linhas.join("\n") : null;
      return st.partes ? { linhas: linhas.length, abas: rot.length } : { erro: "LINHA_REPETIDA_NA_TELA" };
    },
    // 3) Recompõe, confere e aplica o HMAC; devolve SÓ a evidência e descarta o bruto.
    async processar() {
      const kh = sessionStorage.getItem("s3v23:k");
      if (!kh || !st.partes) return { erro: "SEM_CHAVE_OU_SEM_COLETA" };
      let bruto = await st.f.recompor(st.partes);
      st.partes = null;
      const ev = await st.f.transformar(bruto, Uint8Array.from(kh.match(/../g).map((x) => parseInt(x, 16))));
      bruto = null;
      return ev;
    },
    // 4) Ao final das DUAS coletas: apaga a chave. Depois, recarregar a aba limpa a grade.
    apagarChave() { sessionStorage.removeItem("s3v23:k"); st.f = null; st.sql = null; return { chave: sessionStorage.getItem("s3v23:k") }; },
  };
})();
