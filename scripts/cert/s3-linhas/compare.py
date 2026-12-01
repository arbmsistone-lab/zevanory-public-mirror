#!/usr/bin/env python3
"""Compara duas saídas de S3-linhas-por-nome.sql (A = referência/origem, B = destino) por tabela.
Saída JSON: por tabela comum -> igual (sig), ausentes (chaves em A e não em B), adicionais (em B e não em A),
divergentes (mesma chave, hash diferente); sem PK -> diferença de multiconjunto de hashes."""
import json, sys
from collections import Counter

def load(p):
    raw = open(p, encoding="utf-8").read().strip()
    return json.loads(raw)

def compare(a, b):
    out = {"so_A": sorted(set(a) - set(b)), "so_B": sorted(set(b) - set(a)), "tabelas": {}}
    for t in sorted(set(a) & set(b)):
        x, y = a[t], b[t]
        r = {"nA": x["n"], "nB": y["n"], "igual": x["sig"] == y["sig"]}
        if not r["igual"]:
            if x["pk"] and y["pk"]:
                ka = {json.dumps(k): h for k, h in x["r"]}
                kb = {json.dumps(k): h for k, h in y["r"]}
                r["ausentes"] = sorted(set(ka) - set(kb))
                r["adicionais"] = sorted(set(kb) - set(ka))
                r["divergentes"] = sorted(k for k in set(ka) & set(kb) if ka[k] != kb[k])
            else:
                ca, cb = Counter(h for _, h in x["r"]), Counter(h for _, h in y["r"])
                r["so_A_hashes"] = sum((ca - cb).values())
                r["so_B_hashes"] = sum((cb - ca).values())
        out["tabelas"][t] = r
    return out

if __name__ == "__main__":
    print(json.dumps(compare(load(sys.argv[1]), load(sys.argv[2])), ensure_ascii=False, indent=1))
