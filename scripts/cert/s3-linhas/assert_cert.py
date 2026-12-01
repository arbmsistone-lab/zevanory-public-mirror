#!/usr/bin/env python3
"""Asserções da certificação local do S3-linhas-por-nome.sql (PG17 x PG18, dados sintéticos)."""
import json, sys
sys.path.insert(0, "scripts/cert/s3-linhas")
from compare import compare, load

d = sys.argv[1]
L = lambda n: load(f"{d}/{n}.json")
ok = True
def check(cond, msg):
    global ok
    print(("PASS " if cond else "FAIL ") + msg)
    ok = ok and cond

for v in ("17", "18"):
    c = compare(L(f"a{v}"), L(f"b{v}"))
    check(not c["so_A"] and not c["so_B"] and all(t["igual"] for t in c["tabelas"].values()),
          f"PG{v}: mesmos dados com ordem fisica diferente (e tsvector diferente) => equivalentes {json.dumps(c['tabelas'])}")
check(open(f"{d}/a17.json").read() == open(f"{d}/a18.json").read(), "A: saida identica byte a byte entre PG17 e PG18")
check(open(f"{d}/b17.json").read() == open(f"{d}/b18.json").read(), "B: saida identica byte a byte entre PG17 e PG18")
for v in ("17", "18"):
    c = compare(L(f"a{v}"), L(f"m{v}"))["tabelas"]
    i, m, n = c["public.inbound"], c["public.multi"], c["public.nopk"]
    check(i.get("ausentes") == ['["e2"]'], f"PG{v}: registro ausente detectado {i.get('ausentes')}")
    check(i.get("adicionais") == ['["e9"]'], f"PG{v}: registro adicional detectado {i.get('adicionais')}")
    check(i.get("divergentes") == ['["e1"]'], f"PG{v}: NULL -> '' detectado como divergente {i.get('divergentes')}")
    check(m.get("divergentes") == ['["x", 1]'], f"PG{v}: PK composta, valor alterado detectado {m.get('divergentes')}")
    check(n.get("so_A_hashes") == 1 and n.get("so_B_hashes") == 1, f"PG{v}: sem PK, multiconjunto (duplicata removida + nova linha) {n}")
    check(not m.get("ausentes") and not m.get("adicionais") and not i.get("divergentes", [None])[1:], f"PG{v}: sem falsos positivos")
print("S3_LINHAS_CERT=" + ("PASS" if ok else "FAIL"))
sys.exit(0 if ok else 1)
