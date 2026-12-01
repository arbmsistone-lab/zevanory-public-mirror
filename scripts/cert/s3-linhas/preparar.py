#!/usr/bin/env python3
"""Prepara a execução do S3-linhas-por-nome.sql v2: troca __K_IPAD__/__K_OPAD__ pela chave HMAC derivada.
Uso: preparar.py MODELO.sql CHAVE_HEX(64) > execucao.sql   (a chave vem de variável de ambiente/segredo, nunca de log).
O modelo auditado é o arquivo com os marcadores; a execução difere dele só nesses dois marcadores (verificável:
trocar de volta os dois valores pelos marcadores reproduz o SHA-256 do modelo)."""
import sys, re

def derivar(chave_hex):
    if not re.fullmatch(r"[0-9a-f]{64}", chave_hex):
        raise SystemExit("CHAVE_INVALIDA: esperado 64 hex minúsculos (256 bits)")
    k = bytes.fromhex(chave_hex) + b"\x00" * 32
    return bytes(b ^ 0x36 for b in k).hex(), bytes(b ^ 0x5C for b in k).hex()

def preparar(modelo, chave_hex):
    ki, ko = derivar(chave_hex)
    if modelo.count("__K_IPAD__") != 2 or modelo.count("__K_OPAD__") != 2:
        raise SystemExit("MODELO_INESPERADO: marcadores ausentes ou repetidos")
    return modelo.replace("__K_IPAD__", ki).replace("__K_OPAD__", ko)

if __name__ == "__main__":
    sys.stdout.write(preparar(open(sys.argv[1], encoding="utf-8").read(), sys.argv[2]))
