#!/usr/bin/env python3
"""Comparador v2 das saídas do S3-linhas-por-nome.sql (A = origem/referência, B = destino).

Entrada: a saída tabulada da coleta (linhas "rec<TAB>nome<TAB>json"; H = cabeçalho, T = tabela).
1) Valida cada evidência (NC-03) e REJEITA a coleta inconsistente: cabeçalho único, versão, inventário completo
   (n_tabelas e tabelas_sha recalculados), n = quantidade exportada, hashes SHA-256 integrais (64 hex), chave
   pseudônima 64 hex e sem duplicata quando há PK, nula quando não há, assinatura da tabela recalculada a partir
   dos hashes exportados (pega lista incompleta, duplicada, adulterada ou truncada), JSON válido.
2) Valida o par: mesma chave HMAC (chave_fp) e mesma versão do método.
3) Compara (NC-04): por chave quando as duas têm a mesma PK e as mesmas colunas; senão multiconjunto ou
   NAO_COMPARAVEL. Assinatura diferente sem nenhuma diferença individual = INCONSISTENTE (rejeita); assinatura
   igual com diferença individual também.
4) Anota em cada diferença os indícios temporais (carimbos de criação, atualização e expiração). São indícios,
   não prova: nenhuma diferença é classificada como perda nem como alteração legítima; todas ficam pendentes de
   análise fundamentada (SEM_INDICIO quando não há carimbo).
5) Veredito: EQUIVALENTE_INTEGRAL só sem nenhuma coluna excluída; com colunas excluídas (tsvector),
   EQUIVALENTE_EXCETO_COLUNAS_EXCLUIDAS, listando-as; senão DIFERENCAS_PENDENTES_DE_ANALISE.
Saída: JSON. Código: 0 equivalente integral, 3 equivalente exceto colunas excluídas, 1 há diferenças, 2 evidência rejeitada."""
import json, re, sys, hashlib, argparse
from collections import Counter
from datetime import datetime, timezone

HEX64 = re.compile(r"[0-9a-f]{64}")
VERSAO = "S3-linhas-v2.2"
CRIACAO = re.compile(r"(creat|insert|inser|receb|received|criad)", re.I)
ATUALIZ = re.compile(r"(updat|modif|atualiz|changed)", re.I)
EXPIRA = re.compile(r"(expir|valid_until|vence|ttl)", re.I)

class Rejeitada(Exception):
    pass

LIMITES = {"idle_in_transaction_session_timeout": "60000", "lock_timeout": "2000", "statement_timeout": "120000", "work_mem": "16384"}
TX = {"read_only": "on", "isolamento": "repeatable read"}
SNAPSHOT = re.compile(r"[0-9]+:[0-9]+:[0-9,]*")

def validar_cabecalho(cab, falha):
    """Metadados obrigatórios da coleta: sem prova de limites, READ ONLY, REPEATABLE READ e identificação do banco,
    a evidência é rejeitada (a contra-auditoria v2 mostrou que um cabeçalho sem esses campos era aceito)."""
    if cab.get("limites") != LIMITES:
        falha(f"limites operacionais não comprovados: {cab.get('limites')}")
    if cab.get("tx") != TX:
        falha(f"transação não comprovada como READ ONLY / REPEATABLE READ: {cab.get('tx')}")
    if not (isinstance(cab.get("banco"), str) and cab["banco"]):
        falha("banco não identificado")
    v = cab.get("server_version_num")
    if not (isinstance(v, int) and 170000 <= v < 190000):
        falha(f"versão do servidor ausente ou fora do escopo: {v}")
    if not (isinstance(cab.get("pid"), int) and cab["pid"] > 0):
        falha("pid da sessão ausente")
    if not (isinstance(cab.get("snapshot"), str) and SNAPSHOT.fullmatch(cab["snapshot"])):
        falha(f"snapshot ausente ou inválido: {cab.get('snapshot')}")
    try:
        ini, fim = ts(cab.get("tx_inicio")), ts(cab.get("coleta_fim"))
    except (TypeError, ValueError):
        falha("horários da coleta inválidos")
    if ini is None or fim is None or fim < ini:
        falha("horários da coleta ausentes ou incoerentes")
    for c in ("n_tabelas",):
        if not isinstance(cab.get(c), int):
            falha(f"{c} ausente")

def ts(v):
    if v is None:
        return None
    return datetime.fromisoformat(str(v).replace("Z", "+00:00")).astimezone(timezone.utc)

def carregar(texto, rotulo):
    """Lê e valida uma evidência; levanta Rejeitada com o motivo."""
    def falha(m):
        raise Rejeitada(f"{rotulo}: {m}")
    cab, tabs = None, {}
    for i, linha in enumerate(texto.splitlines(), 1):
        if not linha.strip():
            continue
        partes = linha.split("\t")
        if len(partes) != 3:
            falha(f"linha {i}: esperado 3 campos")
        rec, nome, doc = partes
        try:
            d = json.loads(doc)
        except ValueError:
            falha(f"linha {i}: JSON inválido ou truncado")
        if rec == "H":
            if cab is not None:
                falha("cabeçalho duplicado")
            cab = d
        elif rec == "T":
            if nome in tabs:
                falha(f"tabela duplicada {nome}")
            tabs[nome] = d
        else:
            falha(f"linha {i}: registro desconhecido {rec!r}")
    if cab is None:
        falha("sem cabeçalho")
    if cab.get("versao") != VERSAO:
        falha("versão do método diferente")
    validar_cabecalho(cab, falha)
    if not HEX64.fullmatch(str(cab.get("chave_fp", ""))):
        falha("chave_fp inválida")
    if cab.get("n_tabelas") != len(tabs):
        falha(f"inventário incompleto: n_tabelas={cab.get('n_tabelas')} exportadas={len(tabs)}")
    lista = "\n".join(sorted(tabs, key=lambda s: s.encode("utf-8")))
    if hashlib.sha256(lista.encode("utf-8")).hexdigest() != cab.get("tabelas_sha"):
        falha("inventário divergente do tabelas_sha")
    for nome, t in tabs.items():
        r, n, pk = t.get("r"), t.get("n"), t.get("pk")
        for m in ("cols", "excl", "ts"):
            if not (isinstance(t.get(m), list) and all(isinstance(c, str) for c in t[m])):
                falha(f"{nome}: metadado {m} ausente ou inválido")
        if pk is not None and not (isinstance(pk, list) and pk and all(isinstance(c, str) for c in pk)):
            falha(f"{nome}: metadado pk inválido")
        if set(t["cols"]) & set(t["excl"]):
            falha(f"{nome}: coluna ao mesmo tempo comparada e excluída")
        if not isinstance(r, list) or not isinstance(n, int) or len(r) != n:
            falha(f"{nome}: quantidade declarada {n} != exportada {len(r) if isinstance(r, list) else 'n/d'}")
        hs = []
        for e in r:
            if not (isinstance(e, list) and len(e) == 3 and isinstance(e[1], str) and HEX64.fullmatch(e[1]) and isinstance(e[2], dict)):
                falha(f"{nome}: registro malformado ou hash não integral")
            if pk is None:
                if e[0] is not None:
                    falha(f"{nome}: chave presente em tabela sem PK")
            elif not (isinstance(e[0], str) and HEX64.fullmatch(e[0])):
                falha(f"{nome}: chave pseudônima inválida")
            hs.append(e[1])
        if pk is not None and len({e[0] for e in r}) != n:
            falha(f"{nome}: chave duplicada")
        if hashlib.sha256("".join(sorted(hs)).encode("utf-8")).hexdigest() != t.get("sig"):
            falha(f"{nome}: assinatura não confere com os hashes exportados (lista incompleta, duplicada ou adulterada)")
    return {"cab": cab, "tabs": tabs}

def _evid(ts_map, padrao):
    return {c: v for c, v in (ts_map or {}).items() if padrao.search(c) and v is not None}

def classificar_ausente(row, coleta_b):
    exp = {c: v for c, v in _evid(row[2], EXPIRA).items() if ts(v) <= coleta_b}
    if exp:
        return {"classe": "INDICIO_EXPIRACAO_ANTES_DA_COLETA_B", "evidencia": exp}
    return {"classe": "SEM_INDICIO", "evidencia": row[2]}

def classificar_adicional(row, corte_a):
    cri = _evid(row[2], CRIACAO)
    if cri and all(ts(v) > corte_a for v in cri.values()):
        return {"classe": "INDICIO_CRIACAO_APOS_CORTE_A", "evidencia": cri}
    if cri:
        return {"classe": "INDICIO_CRIACAO_ANTES_DO_CORTE_A", "evidencia": cri}
    return {"classe": "SEM_INDICIO", "evidencia": row[2]}

def classificar_divergente(ra, rb, corte_a):
    atu = _evid(rb[2], ATUALIZ)
    if atu and any(ts(v) > corte_a for v in atu.values()) and atu != _evid(ra[2], ATUALIZ):
        return {"classe": "INDICIO_ATUALIZACAO_APOS_CORTE_A", "evidencia": {"A": _evid(ra[2], ATUALIZ), "B": atu}}
    return {"classe": "SEM_INDICIO", "evidencia": {"A": ra[2], "B": rb[2]}}

def comparar(A, B, corte_a=None):
    if all(A["cab"].get(c) == B["cab"].get(c) for c in ("banco", "pid", "snapshot", "tx_inicio")):
        raise Rejeitada("par: a mesma coleta foi apresentada como A e como B")
    if A["cab"]["chave_fp"] != B["cab"]["chave_fp"]:
        raise Rejeitada("par: chaves HMAC diferentes nas duas coletas (pseudônimos não comparáveis)")
    coleta_a, coleta_b = ts(A["cab"]["tx_inicio"]), ts(B["cab"]["tx_inicio"])
    corte = ts(corte_a) if corte_a else coleta_a
    ta, tb = A["tabs"], B["tabs"]
    out = {"coletas": {k: {c: X["cab"].get(c) for c in ("banco", "server_version_num", "snapshot", "tx_inicio", "coleta_fim", "limites")}
                       for k, X in (("A", A), ("B", B))},
           "corte_a": corte.isoformat(), "so_A": sorted(set(ta) - set(tb)), "so_B": sorted(set(tb) - set(ta)), "tabelas": {}}
    resumo = Counter()
    for nome in sorted(set(ta) & set(tb)):
        x, y = ta[nome], tb[nome]
        r = {"nA": x["n"], "nB": y["n"], "igual": x["sig"] == y["sig"]}
        r["excluidas"] = x["excl"]
        if any(x.get(m) != y.get(m) for m in ("cols", "pk", "excl", "ts")):
            r["metodo"] = "NAO_COMPARAVEL"
            r["motivo"] = {m: {"A": x.get(m), "B": y.get(m)} for m in ("cols", "pk", "excl", "ts") if x.get(m) != y.get(m)}
            resumo["NAO_COMPARAVEL"] += 1
            out["tabelas"][nome] = r
            continue
        difs = []
        if x["pk"] is not None:
            r["metodo"] = "CHAVE"
            ka, kb = {e[0]: e for e in x["r"]}, {e[0]: e for e in y["r"]}
            for k in sorted(set(ka) - set(kb)):
                difs.append({"tipo": "AUSENTE_EM_B", "chave": k, **classificar_ausente(ka[k], coleta_b)})
            for k in sorted(set(kb) - set(ka)):
                difs.append({"tipo": "ADICIONAL_EM_B", "chave": k, **classificar_adicional(kb[k], corte)})
            for k in sorted(set(ka) & set(kb)):
                if ka[k][1] != kb[k][1]:
                    difs.append({"tipo": "DIVERGENTE", "chave": k, **classificar_divergente(ka[k], kb[k], corte)})
        else:
            r["metodo"] = "MULTICONJUNTO"
            ca, cb = Counter(e[1] for e in x["r"]), Counter(e[1] for e in y["r"])
            for h, q in sorted((ca - cb).items()):
                difs += [{"tipo": "AUSENTE_EM_B", "hash": h, "classe": "SEM_INDICIO", "evidencia": "tabela sem PK"}] * q
            for h, q in sorted((cb - ca).items()):
                difs += [{"tipo": "ADICIONAL_EM_B", "hash": h, "classe": "SEM_INDICIO", "evidencia": "tabela sem PK"}] * q
        if r["igual"] and difs:
            raise Rejeitada(f"{nome}: assinaturas iguais com diferenças individuais (evidência inconsistente)")
        if not r["igual"] and not difs:
            raise Rejeitada(f"{nome}: assinaturas diferentes sem nenhuma diferença individual (evidência inconsistente)")
        if difs:
            r["diferencas"] = difs
            for d in difs:
                resumo[d["tipo"] + ":" + d["classe"]] += 1
        out["tabelas"][nome] = r
    out["resumo"] = dict(sorted(resumo.items()))
    # Indícios temporais orientam a análise; não provam legitimidade. Toda diferença fica pendente de análise
    # fundamentada no laudo, com ou sem indício.
    out["natureza_dos_indicios"] = "carimbos de tempo são indícios temporais, não prova de legitimidade de alteração ou exclusão"
    out["diferencas_pendentes_de_analise"] = sum(v for k, v in resumo.items() if k != "NAO_COMPARAVEL")
    out["sem_indicio"] = sum(v for k, v in resumo.items() if k.endswith(":SEM_INDICIO"))
    out["nao_comparaveis"] = resumo.get("NAO_COMPARAVEL", 0)
    excl = {n: t["excluidas"] for n, t in out["tabelas"].items() if t.get("excluidas")}
    out["colunas_excluidas"] = excl
    sem_dif = not out["so_A"] and not out["so_B"] and not resumo
    out["equivalente"] = sem_dif
    out["veredito"] = ("EQUIVALENTE_INTEGRAL" if sem_dif and not excl else
                       "EQUIVALENTE_EXCETO_COLUNAS_EXCLUIDAS" if sem_dif else "DIFERENCAS_PENDENTES_DE_ANALISE")
    return out

if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("A"); ap.add_argument("B"); ap.add_argument("--corte-a")
    a = ap.parse_args()
    try:
        res = comparar(carregar(open(a.A, encoding="utf-8").read(), "A"), carregar(open(a.B, encoding="utf-8").read(), "B"), a.corte_a)
    except Rejeitada as e:
        print(json.dumps({"veredito": "EVIDENCIA_REJEITADA", "motivo": str(e)}, ensure_ascii=False))
        sys.exit(2)
    print(json.dumps(res, ensure_ascii=False, indent=1))
    sys.exit({"EQUIVALENTE_INTEGRAL": 0, "EQUIVALENTE_EXCETO_COLUNAS_EXCLUIDAS": 3}.get(res["veredito"], 1))
