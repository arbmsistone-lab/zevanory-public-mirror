#!/usr/bin/env python3
"""Asserções da certificação v2 (PG17 x PG18, dados sintéticos): equivalência com ordem física diferente,
detecção e classificação por ciclo de vida, privacidade (NC-01), hash integral (NC-02), validação e rejeição
de evidências (NC-03/NC-04), registro das coletas (NC-06). Os limites (NC-05) e a guarda da chave são provados
no workflow (execuções que precisam falhar)."""
import json, sys, re, hashlib
sys.path.insert(0, "scripts/cert/s3-linhas")
from compare import carregar, comparar, Rejeitada

d, chave_hex = sys.argv[1], sys.argv[2]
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
    check(c["equivalente"] and not c["resumo"], f"PG{v}: mesmos dados, ordem física e tsvector diferentes => sem diferenças")
    check(c["veredito"] == "EQUIVALENTE_EXCETO_COLUNAS_EXCLUIDAS" and c["colunas_excluidas"] == {"public.inbound": ["tv"]},
          f"PG{v}: com coluna excluída (tsvector) NÃO declara equivalência integral: {c['veredito']} {c['colunas_excluidas']}")
    check(all(t["metodo"] in ("CHAVE", "MULTICONJUNTO") for t in c["tabelas"].values()), f"PG{v}: todas as tabelas comparáveis por nome de coluna")
    check(A["cab"]["server_version_num"] // 10000 == int(v), f"PG{v}: cabeçalho registra a versão {A['cab']['server_version_num']}")
    check(all(A["cab"].get(k) for k in ("snapshot", "tx_inicio", "coleta_fim", "pid")), f"PG{v}: coleta registra snapshot {A['cab']['snapshot']} e horários (NC-06)")
    check(A["cab"]["limites"] == {"idle_in_transaction_session_timeout": "60000", "lock_timeout": "2000", "statement_timeout": "120000", "work_mem": "16384"},
          f"PG{v}: limites efetivos registrados {A['cab']['limites']} (NC-05)")
    check(A["cab"]["tx"] == {"read_only": "on", "isolamento": "repeatable read"}, f"PG{v}: transação READ ONLY / REPEATABLE READ")
check(T(txt("a17")) == T(txt("a18")) and T(txt("b17")) == T(txt("b18")), "registros T idênticos byte a byte entre PG17 e PG18 (mesma chave)")

todas = "".join(txt(n) for n in ("a17", "a18", "b17", "b18", "m17", "m18"))
check("exemplo.invalid" not in todas and "ana@" not in todas, "NC-01: nenhum valor de chave primária (e-mails fictícios) na evidência")
check(chave_hex not in todas, "NC-01: chave HMAC ausente da evidência")
sqltxt = open("scripts/cert/s3-linhas/S3-linhas-por-nome.sql", encoding="utf-8").read()
check("__K_" not in sqltxt and chave_hex not in sqltxt and "decode(%L,'hex')" not in sqltxt, "v2.2: o texto executado no banco não contém chave nem marcador (nada a reter no histórico)")
bruto = "".join(open(f"{d}/{n}.bruto", encoding="utf-8").read() for n in ("a17", "m17"))
k_bruto = hashlib.sha256(b'k:["ana@exemplo.invalid"]').hexdigest()
check(k_bruto in bruto and k_bruto not in todas, "v2.2: hash sem chave existe só na saída bruta em memória; a evidência persistida tem só HMAC")
check("falha \"x\"" not in todas and "a0eebc99" not in todas, "NC-01: nenhum conteúdo de linha na evidência")
A = carregar(txt("a17"), "A")
hs = [e[1] for t in A["tabs"].values() for e in t["r"]] + [e[0] for t in A["tabs"].values() for e in t["r"] if e[0]]
check(hs and all(re.fullmatch(r"[0-9a-f]{64}", h) for h in hs), f"NC-02: {len(hs)} hashes/chaves com SHA-256 integral (64 hex)")
inb = A["tabs"]["public.inbound"]
puro = hashlib.sha256(b'k:["ana@exemplo.invalid"]').hexdigest()
check(puro not in {e[0] for e in inb["r"]}, "NC-01: pseudônimo não é SHA-256 simples do valor (tentativa de valores previsíveis falha sem a chave)")

esperado = {
 ("public.inbound", "AUSENTE_EM_B", "INDICIO_EXPIRACAO_ANTES_DA_COLETA_B"): 1,
 ("public.inbound", "AUSENTE_EM_B", "SEM_INDICIO"): 1,
 ("public.inbound", "ADICIONAL_EM_B", "INDICIO_CRIACAO_APOS_CORTE_A"): 1,
 ("public.inbound", "ADICIONAL_EM_B", "INDICIO_CRIACAO_ANTES_DO_CORTE_A"): 1,
 ("public.inbound", "DIVERGENTE", "INDICIO_ATUALIZACAO_APOS_CORTE_A"): 1,
 ("public.inbound", "DIVERGENTE", "SEM_INDICIO"): 1,
 ("public.multi", "DIVERGENTE", "SEM_INDICIO"): 1,
 ("public.nopk", "AUSENTE_EM_B", "SEM_INDICIO"): 1,
 ("public.nopk", "ADICIONAL_EM_B", "SEM_INDICIO"): 1,
}
for v in ("17", "18"):
    c = comparar(carregar(txt(f"a{v}"), "A"), carregar(txt(f"m{v}"), "M"))
    obtido = {}
    for nome, t in c["tabelas"].items():
        for x in t.get("diferencas", []):
            obtido[(nome, x["tipo"], x["classe"])] = obtido.get((nome, x["tipo"], x["classe"]), 0) + 1
    check(obtido == esperado, f"PG{v}: cada contraprova detectada e classificada pela evidência do ciclo de vida, sem falso positivo {sorted(obtido.items())}")
    check(c["veredito"] == "DIFERENCAS_PENDENTES_DE_ANALISE" and c["diferencas_pendentes_de_analise"] == 9 and c["sem_indicio"] == 5,
          f"PG{v}: todas as 9 diferenças pendentes de análise (indícios temporais não provam legitimidade), 5 sem indício")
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
rejeita(lambda: carregar(base.replace("S3-linhas-v2.2", "S3-linhas-v1", 1), "X"), "versão", "versão do método diferente")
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


# Ajustes finais da contra-auditoria v2.
# (2) Identidade das colunas excluídas e dos demais metadados.
for campo, valor in (("excl", []), ("excl", ["tv", "outra"]), ("ts", ["created_at"]), ("cols", ["email"]), ("pk", ["state"])):
    A3, B3 = carregar(base, "A"), carregar(b2, "B")
    B3["tabs"]["public.inbound"][campo] = valor
    c3 = comparar(A3, B3)
    check(c3["tabelas"]["public.inbound"]["metodo"] == "NAO_COMPARAVEL" and c3["veredito"] == "DIFERENCAS_PENDENTES_DE_ANALISE",
          f"metadado {campo} diferente ({valor}) => NAO_COMPARAVEL, sem equivalência")
rejeita(lambda: carregar(troca_tabela(base, "public.inbound", lambda d: d.__setitem__("excl", ["tv", "email"])), "X"), "comparada e excluída", "coluna comparada e excluída ao mesmo tempo")
rejeita(lambda: carregar(troca_tabela(base, "public.inbound", lambda d: d.pop("excl")), "X"), "metadado excl", "metadado de colunas excluídas ausente")
# (3) Cabeçalho sem comprovação: rejeitar.
def cab_mut(f):
    linhas = base.splitlines(); h = json.loads(linhas[0].split("\t", 2)[2]); f(h)
    linhas[0] = "H\t\t" + json.dumps(h, ensure_ascii=False); return "\n".join(linhas)
for nome_c, f, motivo in (
    ("sem limites", lambda h: h.pop("limites"), "limites"),
    ("statement_timeout diferente", lambda h: h["limites"].__setitem__("statement_timeout", "0"), "limites"),
    ("sem transação", lambda h: h.pop("tx"), "READ ONLY"),
    ("read_only off", lambda h: h["tx"].__setitem__("read_only", "off"), "READ ONLY"),
    ("read committed", lambda h: h["tx"].__setitem__("isolamento", "read committed"), "READ ONLY"),
    ("sem banco", lambda h: h.pop("banco"), "banco"),
    ("sem versão", lambda h: h.pop("server_version_num"), "versão do servidor"),
    ("sem pid", lambda h: h.pop("pid"), "pid"),
    ("snapshot inválido", lambda h: h.__setitem__("snapshot", "x"), "snapshot"),
    ("sem horários", lambda h: h.pop("tx_inicio"), "horários"),
    ("fim antes do início", lambda h: h.__setitem__("coleta_fim", "2000-01-01T00:00:00+00:00"), "horários")):
    rejeita(lambda: carregar(cab_mut(f), "X"), motivo, f"cabeçalho {nome_c}")
rejeita(lambda: comparar(carregar(base, "A"), carregar(base, "B")), "mesma coleta", "a mesma coleta como A e B")

print("S3_LINHAS_V2_2_CERT=" + ("PASS" if ok else "FAIL"))
sys.exit(0 if ok else 1)
