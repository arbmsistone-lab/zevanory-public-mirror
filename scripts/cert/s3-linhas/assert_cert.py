#!/usr/bin/env python3
"""Asserções da certificação v2 (PG17 x PG18, dados sintéticos): equivalência com ordem física diferente,
detecção e classificação por ciclo de vida, privacidade (NC-01), hash integral (NC-02), validação e rejeição
de evidências (NC-03/NC-04), registro das coletas (NC-06). Os limites (NC-05) e a guarda da chave são provados
no workflow (execuções que precisam falhar)."""
import json, sys, re, hashlib
sys.path.insert(0, "scripts/cert/s3-linhas")
from compare import carregar, comparar, Rejeitada

d, segredo_ki, segredo_ko = sys.argv[1], sys.argv[2], sys.argv[3]
txt = lambda n: open(f"{d}/{n}.tsv", encoding="utf-8").read()
ok = True
def check(cond, msg):
    global ok
    print(("PASS " if cond else "FAIL ") + msg)
    ok = ok and bool(cond)
def rejeita(fn, motivo_esperado, msg):
    try:
        fn()
    except Rejeitada as e:
        check(re.search(motivo_esperado, str(e)), f"{msg} -> rejeitada: {e}")
        return
    check(False, f"{msg} -> NÃO rejeitada")
T = lambda s: [l for l in s.splitlines() if l.startswith("T\t")]

for v in ("17", "18"):
    A, B = carregar(txt(f"a{v}"), "A"), carregar(txt(f"b{v}"), "B")
    c = comparar(A, B)
    check(c["equivalente"] and not c["resumo"], f"PG{v}: mesmos dados, ordem física e tsvector diferentes => equivalentes")
    check(all(t["metodo"] in ("CHAVE", "MULTICONJUNTO") for t in c["tabelas"].values()), f"PG{v}: todas as tabelas comparáveis por nome de coluna")
    check(A["cab"]["server_version_num"] // 10000 == int(v), f"PG{v}: cabeçalho registra a versão {A['cab']['server_version_num']}")
    check(all(A["cab"].get(k) for k in ("snapshot", "tx_inicio", "coleta_fim", "pid")), f"PG{v}: coleta registra snapshot {A['cab']['snapshot']} e horários (NC-06)")
    check(A["cab"]["limites"] == {"idle_in_transaction_session_timeout": "60000", "lock_timeout": "2000", "statement_timeout": "120000", "work_mem": "16384"},
          f"PG{v}: limites efetivos registrados {A['cab']['limites']} (NC-05)")
    check(A["cab"]["tx"] == {"read_only": "on", "isolamento": "repeatable read"}, f"PG{v}: transação READ ONLY / REPEATABLE READ")
check(T(txt("a17")) == T(txt("a18")) and T(txt("b17")) == T(txt("b18")), "registros T idênticos byte a byte entre PG17 e PG18 (mesma chave)")

todas = "".join(txt(n) for n in ("a17", "a18", "b17", "b18", "m17", "m18"))
check("exemplo.invalid" not in todas and "ana@" not in todas, "NC-01: nenhum valor de chave primária (e-mails fictícios) na evidência")
check(segredo_ki not in todas and segredo_ko not in todas, "NC-01: material da chave HMAC ausente da evidência")
check("falha \"x\"" not in todas and "a0eebc99" not in todas, "NC-01: nenhum conteúdo de linha na evidência")
A = carregar(txt("a17"), "A")
hs = [e[1] for t in A["tabs"].values() for e in t["r"]] + [e[0] for t in A["tabs"].values() for e in t["r"] if e[0]]
check(hs and all(re.fullmatch(r"[0-9a-f]{64}", h) for h in hs), f"NC-02: {len(hs)} hashes/chaves com SHA-256 integral (64 hex)")
inb = A["tabs"]["public.inbound"]
puro = hashlib.sha256(b'k:["ana@exemplo.invalid"]').hexdigest()
check(puro not in {e[0] for e in inb["r"]}, "NC-01: pseudônimo não é SHA-256 simples do valor (tentativa de valores previsíveis falha sem a chave)")

esperado = {
 ("public.inbound", "AUSENTE_EM_B", "EXPIRADO_ANTES_DA_COLETA_B"): 1,
 ("public.inbound", "AUSENTE_EM_B", "INDETERMINADO"): 1,
 ("public.inbound", "ADICIONAL_EM_B", "CRIADO_APOS_CORTE_A"): 1,
 ("public.inbound", "ADICIONAL_EM_B", "CRIADO_ANTES_DO_CORTE_A_E_AUSENTE_EM_A"): 1,
 ("public.inbound", "DIVERGENTE", "ATUALIZADO_APOS_CORTE_A"): 1,
 ("public.inbound", "DIVERGENTE", "INDETERMINADO"): 1,
 ("public.multi", "DIVERGENTE", "INDETERMINADO"): 1,
 ("public.nopk", "AUSENTE_EM_B", "INDETERMINADO"): 1,
 ("public.nopk", "ADICIONAL_EM_B", "INDETERMINADO"): 1,
}
for v in ("17", "18"):
    c = comparar(carregar(txt(f"a{v}"), "A"), carregar(txt(f"m{v}"), "M"))
    obtido = {}
    for nome, t in c["tabelas"].items():
        for x in t.get("diferencas", []):
            obtido[(nome, x["tipo"], x["classe"])] = obtido.get((nome, x["tipo"], x["classe"]), 0) + 1
    check(obtido == esperado, f"PG{v}: cada contraprova detectada e classificada pela evidência do ciclo de vida, sem falso positivo {sorted(obtido.items())}")
    check(not c["equivalente"] and c["indeterminados"] == 6, f"PG{v}: indeterminados ({c['indeterminados']}) impedem o GO; nada vira 'perda' ou 'legítimo' sem evidência")
    check(c["tabelas"]["public.vazia"]["igual"], f"PG{v}: tabela vazia comparada")

# NC-03/NC-04: evidências adulteradas precisam ser REJEITADAS.
base, b2 = txt("a17"), txt("b17")
def troca_tabela(texto, nome, f):
    out = []
    for l in texto.splitlines():
        if l.startswith(f"T\t{nome}\t"):
            doc = json.loads(l.split("\t", 2)[2]); f(doc); l = f"T\t{nome}\t" + json.dumps(doc, ensure_ascii=False)
        out.append(l)
    return "\n".join(out)
def com_n(f):
    return lambda doc: (f(doc), doc.__setitem__("n", len(doc["r"])))
rejeita(lambda: carregar(troca_tabela(base, "public.inbound", lambda d: d["r"].pop()), "X"), "quantidade", "lista incompleta (n mantido)")
rejeita(lambda: carregar(troca_tabela(base, "public.inbound", com_n(lambda d: d["r"].pop())), "X"), "assinatura", "lista incompleta com n ajustado")
rejeita(lambda: carregar(troca_tabela(base, "public.inbound", com_n(lambda d: d["r"].append(d["r"][0]))), "X"), "duplicada|assinatura", "registro duplicado")
rejeita(lambda: carregar(troca_tabela(base, "public.inbound", lambda d: d["r"][0].__setitem__(1, "0" * 64)), "X"), "assinatura", "hash adulterado")
rejeita(lambda: carregar(troca_tabela(base, "public.inbound", lambda d: d["r"][0].__setitem__(1, d["r"][0][1][:12])), "X"), "não integral", "hash truncado em 12 caracteres")
rejeita(lambda: carregar(troca_tabela(base, "public.inbound", lambda d: d["r"][0].__setitem__(1, d["r"][0][1].upper())), "X"), "não integral", "hash com formato inválido")
rejeita(lambda: carregar(troca_tabela(base, "public.inbound", lambda d: d["r"][0].__setitem__(0, "ana@exemplo.invalid")), "X"), "pseudônima", "chave em claro no lugar do pseudônimo")
rejeita(lambda: carregar("\n".join(l for l in base.splitlines() if not l.startswith("T\tpublic.multi\t")), "X"), "inventário", "tabela omitida do inventário")
rejeita(lambda: carregar(base[: len(base) - 40], "X"), "JSON|3 campos", "saída truncada")
rejeita(lambda: carregar(base + "\n" + base.splitlines()[0], "X"), "duplicado", "cabeçalho duplicado")
rejeita(lambda: carregar(base.replace("S3-linhas-v2", "S3-linhas-v1", 1), "X"), "versão", "versão do método diferente")
outra = carregar(base, "A"); outra["cab"] = dict(outra["cab"], chave_fp="f" * 64)
rejeita(lambda: comparar(outra, carregar(b2, "B")), "chaves HMAC", "coletas com chaves diferentes")
# Cenário reproduzido pela contra-auditoria: duas listas incompletas com assinaturas gerais diferentes.
ia = troca_tabela(base, "public.inbound", lambda d: (d["r"].pop(), d["r"].pop()))
ib = troca_tabela(b2, "public.inbound", lambda d: d.__setitem__("sig", "1" * 64))
rejeita(lambda: comparar(carregar(ia, "A"), carregar(ib, "B")), "quantidade|assinatura", "cenário da contra-auditoria (listas incompletas, assinaturas diferentes)")
# Assinatura geral diferente sem diferença individual (sig forjada mas hashes iguais): o comparador recalcula e rejeita.
A1, B1 = carregar(base, "A"), carregar(b2, "B")
B1["tabs"]["public.inbound"]["sig"] = "2" * 64
rejeita(lambda: comparar(A1, B1), "assinaturas diferentes sem nenhuma diferença", "assinatura divergente sem diferença individual")
A2, B2 = carregar(base, "A"), carregar(b2, "B")
B2["tabs"]["public.inbound"]["r"][0][1] = "3" * 64
rejeita(lambda: comparar(A2, B2), "assinaturas iguais com diferenças", "assinatura igual com diferença individual")

print("S3_LINHAS_V2_CERT=" + ("PASS" if ok else "FAIL"))
sys.exit(0 if ok else 1)
