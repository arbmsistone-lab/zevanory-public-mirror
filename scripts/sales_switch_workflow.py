#!/usr/bin/env python3
"""Owner-controlled KV sales switch. No Mercado Pago write calls."""
import argparse
import datetime as dt
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

REPO = "arbmsistone-lab/zevanory-public-mirror"
CF_ACCOUNT = "1b26415802588185a86c1d4d3ebf5bdb"
KEY = "sales:open:v1"
HOTMART_KEY = "sales:hotmart:v1"  # roteiro v5.0 Nível 1: abre só a compra pela Hotmart
# C1 (29/11/2026): links diretos autorizados da Hotmart com a vitrine e o checkout próprio FECHADOS. Registro lido por
# worker/hotmart-direct.mjs (directRecordOpen): open=true, at ISO, by, decision >= 10 caracteres. Frase própria.
DIRECT_KEY = "sales:direct:v1"
DIRECT_PHRASE = "ATIVAR LINKS DIRETOS"
DIRECT_AUTH = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "data", "p18-hotmart-direct-authorization.json"), encoding="utf-8"))
DIRECT_SLUGS = sorted(p["slug"] for p in DIRECT_AUTH.get("products", []))
# D12 (19/11/2026): o modo Hotmart abre POR PRODUTO. Fonte única dos 5 kits: data/p18-commercial-allowlist.json.
HOTMART_KIT_SLUGS = tuple(
    p["slug"] for p in json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "data", "p18-commercial-allowlist.json"), encoding="utf-8"))["products"]
    if p.get("kind") == "kit"
)


def hotmart_products(raw):
    """Lista de slugs liberados: não vazia, sem repetição, só kits da lista fechada; senão None (recusa)."""
    items = [x.strip() for x in str(raw or "").split(",")]
    if not items or any(not x for x in items) or len(items) > len(HOTMART_KIT_SLUGS):
        return None
    if len(set(items)) != len(items) or any(x not in HOTMART_KIT_SLUGS for x in items):
        return None
    return sorted(items)
EMERGENCY_CLOSE_NAMESPACE = "728a45738e4047f29bcb89934fd533c1"  # F7 verified production KV
PREFLIGHT = "zpc-sales-preflight:v1"
ROOT = "https://zevanory.api.br"
ISO = lambda: dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def annotate(label, value):
    clean = re.sub(r"[^A-Za-z0-9_.,:/#\[\]-]", "", str(value))[:300]
    print("::warning::" + label + "=" + clean, flush=True)


def request(url, method="GET", token=None, body=None, cf=False):
    headers = {"Accept": "application/json", "User-Agent": "zevanory-sales-owner-gate/1.0"}
    if token:
        headers["Authorization"] = "Bearer " + token
    if body is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=body, method=method, headers=headers)
    with urllib.request.urlopen(req, timeout=25) as resp:
        output = resp.read(4 * 1024 * 1024)
        status = resp.status
    if status < 200 or status >= 300:
        raise RuntimeError("HTTP_REQUEST_FAILED")
    if cf and method in ("PUT", "POST"):
        answer = json.loads(output)
        if answer.get("success") is not True:
            raise RuntimeError("CLOUDFLARE_WRITE_REJECTED")
    return output


def github_json(endpoint):
    t = os.environ.get("GH_TOKEN", "")
    if not t:
        raise RuntimeError("GITHUB_READ_TOKEN_UNAVAILABLE")
    return json.loads(request("https://api.github.com/repos/" + REPO + endpoint, token=t))


def production_sha_and_deploy():
    if os.environ.get("GITHUB_EVENT_NAME") != "workflow_dispatch" or os.environ.get("GITHUB_REF") != "refs/heads/gh-pages":
        raise RuntimeError("CANONICAL_DISPATCH_REQUIRED")
    actual = github_json("/branches/gh-pages")["commit"]["sha"]
    if actual != os.environ.get("GITHUB_SHA") or not re.fullmatch("[a-f0-9]{40}", actual):
        raise RuntimeError("CANONICAL_SHA_CHANGED")
    # Workflow-scoped query: small response (the repo-wide list exceeds the read cap).
    history = github_json("/actions/workflows/central-production-deploy.yml/runs?head_sha=" + actual + "&per_page=20")
    deployments = [w for w in history.get("workflow_runs", []) if w.get("name") == "ZEVANORY central production deploy"
                   and w.get("head_sha") == actual and w.get("conclusion") == "success"]
    if not deployments:
        raise RuntimeError("CENTRAL_DEPLOY_NOT_SUCCESS_ON_CANONICAL_SHA")
    return actual, deployments[0]["id"]


def cf_binding():
    token = os.environ.get("CLOUDFLARE_API_TOKEN", "").strip()
    if not token:
        raise RuntimeError("CLOUDFLARE_TOKEN_UNAVAILABLE")
    settings = json.loads(request(
        "https://api.cloudflare.com/client/v4/accounts/" + CF_ACCOUNT + "/workers/scripts/zevanory/settings",
        token=token))
    if settings.get("success") is not True:
        raise RuntimeError("CLOUDFLARE_SETTINGS_UNVERIFIED")
    matches = [b.get("namespace_id") for b in settings.get("result", {}).get("bindings", [])
               if b.get("name") == "ZEVANORY_PRIVATE_ARTIFACTS" and b.get("type") == "kv_namespace"]
    if len(matches) != 1 or not re.fullmatch("[a-f0-9]{32}", str(matches[0])):
        raise RuntimeError("SALES_KV_BINDING_NOT_UNIQUE")
    return token, matches[0]


def close_binding():
    """Resolve the canonical close target even when Worker settings cannot be read."""
    token = os.environ.get("CLOUDFLARE_API_TOKEN", "").strip()
    if not token:
        raise RuntimeError("CLOUDFLARE_TOKEN_UNAVAILABLE")
    try:
        _, namespace = cf_binding()
        if namespace != EMERGENCY_CLOSE_NAMESPACE:
            # Never let an unexpected dynamic binding redirect the emergency write.
            annotate("CLOSE_SALES_BINDING", "KNOWN_NAMESPACE_OVERRIDE")
            namespace = EMERGENCY_CLOSE_NAMESPACE
    except Exception:
        # Settings access must not prevent a known-namespace emergency close.
        namespace = EMERGENCY_CLOSE_NAMESPACE
        annotate("CLOSE_SALES_BINDING", "KNOWN_NAMESPACE_FALLBACK")
    return token, namespace


def kv_url(namespace, key):
    return ("https://api.cloudflare.com/client/v4/accounts/" + CF_ACCOUNT +
            "/storage/kv/namespaces/" + namespace + "/values/" +
            urllib.parse.quote(key, safe=""))


def kv_read(token, namespace, key):
    return json.loads(request(kv_url(namespace, key), token=token))


def kv_write(token, namespace, value, key=KEY):
    request(kv_url(namespace, key), method="PUT", token=token,
            body=json.dumps(value, separators=(",", ":"), ensure_ascii=True).encode(), cf=True)


def validate_ref(ref):
    if len(ref) < 20 or len(ref) > 200:
        return False
    parsed = urllib.parse.urlsplit(ref)
    if parsed.scheme != "https" or parsed.username or parsed.password or parsed.fragment or parsed.query:
        return False
    if parsed.hostname == "github.com":
        return bool(re.fullmatch(r"/arbmsistone-lab/zevanory-public-mirror/(?:issues|pull)/\d+", parsed.path))
    if parsed.hostname in ("chatgpt.com", "chat.openai.com"):
        return bool(re.fullmatch(r"/c/[a-zA-Z0-9-]{12,80}", parsed.path))
    return False


def preflight_guard(raw):
    if raw.get("ok") is not True:
        raise RuntimeError("SALES_PREFLIGHT_NOT_GREEN")
    timestamp = raw.get("at")
    try:
        t = dt.datetime.fromisoformat(str(timestamp).replace("Z", "+00:00"))
        if t.tzinfo is None:
            raise ValueError("no tz")
        age = (dt.datetime.now(dt.timezone.utc) - t).total_seconds()
    except Exception as exc:
        raise RuntimeError("SALES_PREFLIGHT_TIMESTAMP_INVALID") from exc
    if age < 0 or age >= 3 * 3600:
        raise RuntimeError("SALES_PREFLIGHT_STALE")
    checks = raw.get("checks")
    if isinstance(checks, dict):
        checks = [{"id": k, **(v if isinstance(v, dict) else {"ok": bool(v)})} for k, v in checks.items()]
    if not isinstance(checks, list) or len(checks) != 8 or not all(isinstance(x, dict) and x.get("ok") is True for x in checks):
        raise RuntimeError("SALES_PREFLIGHT_8_OF_8_NOT_VERIFIED")
    return age


def public_sales_open():
    return json.loads(request(ROOT + "/api/sales/status"))


def public_hotmart_open():
    return json.loads(request(ROOT + "/api/sales/hotmart-status"))


def public_direct_open():
    return json.loads(request(ROOT + "/api/sales/direct-status"))


def await_status(expected, reader=None, reads=11):
    # Padrão: 11 GET reads at 0..50 s; bound < 60 s, account for the 10 s worker cache.
    reader = reader or public_sales_open
    for n in range(reads):
        out = reader()
        if out.get("open") is expected:
            return True
        if n < reads - 1:
            time.sleep(5)
    return False


# C1 (29/11/2026): a chave sales:direct:v1 pode NÃO EXISTIR antes da primeira ativação, e o Cloudflare KV guarda em cache
# também a leitura de chave inexistente; a documentação diz que uma mudança pode levar "60 seconds or more" para ser vista
# em outros locais. A 1ª ativação em produção (run 46317155549) reverteu por OPEN_DIRECT_NOT_OBSERVED_WITHIN_60_SECONDS.
# Janela própria da C1: 31 leituras de 5 s = 150 s. A conferência e a reversão automática continuam iguais.
DIRECT_READS = 31


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["open", "open-hotmart", "open-direct", "close"])
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    if args.action == "open-direct":
        # C1: só a frase própria do proprietário e a referência escrita. Exige o deploy central bem-sucedido do SHA
        # canônico (que tem /api/sales/direct-status), o interruptor completo e o modo Hotmart do site FECHADOS antes e
        # depois, e a lista pública de kits = exatamente a autorização canônica; qualquer divergência reverte.
        confirm = os.environ.get("CONFIRM", "")
        ref = os.environ.get("ORDER_REF", "")
        if confirm != DIRECT_PHRASE or not validate_ref(ref):
            raise RuntimeError("OWNER_ORDER_CONFIRMATION_INVALID")
        if len(DIRECT_SLUGS) != 5:
            raise RuntimeError("DIRECT_AUTHORIZATION_NOT_5_KITS")
        if args.dry_run:
            annotate("OPEN_DIRECT_PRODUCTS", ",".join(DIRECT_SLUGS))
            annotate("OPEN_DIRECT_DRY_RUN", "PASS_NO_KV_WRITE_NO_NETWORK")
            return
        sha, deploy_run = production_sha_and_deploy()
        annotate("OPEN_DIRECT_DEPLOY_SHA", sha)
        annotate("OPEN_DIRECT_DEPLOY_RUN", deploy_run)
        if public_sales_open().get("open") is not False:
            raise RuntimeError("FULL_SWITCH_NOT_CONFIRMED_CLOSED_BEFORE_DIRECT")
        if public_hotmart_open().get("open") is not False:
            raise RuntimeError("HOTMART_SITE_NOT_CONFIRMED_CLOSED_BEFORE_DIRECT")
        if public_direct_open().get("open") is not False:
            raise RuntimeError("DIRECT_NOT_CONFIRMED_CLOSED_BEFORE_OPEN")
        token, ns = cf_binding()
        record = {"open": True, "at": ISO(), "by": "proprietario", "decision": DIRECT_PHRASE + " " + ref, "ref": ref}
        kv_write(token, ns, record, key=DIRECT_KEY)
        try:
            if not await_status(True, public_direct_open, reads=DIRECT_READS):
                raise RuntimeError("OPEN_DIRECT_NOT_OBSERVED_WITHIN_150_SECONDS")
            if sorted(public_direct_open().get("products") or []) != DIRECT_SLUGS:
                raise RuntimeError("OPEN_DIRECT_PRODUCTS_MISMATCH")
            if public_sales_open().get("open") is not False or public_hotmart_open().get("open") is not False:
                raise RuntimeError("SITE_SWITCH_OPEN_AFTER_DIRECT")
            annotate("OPEN_DIRECT", "PASS")
        except Exception:
            kv_write(token, ns, {"open": False, "at": ISO(), "by": "rollback"}, key=DIRECT_KEY)
            annotate("OPEN_DIRECT_ROLLBACK", "CLOSED_ON_VERIFICATION_ERROR")
            raise
        return
    if args.action == "open-hotmart":
        # Nível 1 Hotmart-only: só a frase do proprietário e a referência escrita. Não exige o preflight
        # nem as provas do Mercado Pago (checkout próprio continua fechado em sales:open:v1).
        confirm = os.environ.get("CONFIRM", "")
        ref = os.environ.get("ORDER_REF", "")
        if confirm != "LIBERAR VENDAS" or not validate_ref(ref):
            raise RuntimeError("OWNER_ORDER_CONFIRMATION_INVALID")
        products = hotmart_products(os.environ.get("HOTMART_PRODUCTS", ""))
        if products is None:
            raise RuntimeError("HOTMART_PRODUCTS_INVALID")
        annotate("OPEN_HOTMART_PRODUCTS", ",".join(products))
        if args.dry_run:
            annotate("OPEN_HOTMART_DRY_RUN", "PASS_NO_KV_WRITE_NO_NETWORK")
            return
        # NC-1003-02: SHA canônico atual e deploy central bem-sucedido desse SHA (mesma prova da ação open).
        sha, deploy_run = production_sha_and_deploy()
        annotate("OPEN_HOTMART_DEPLOY_SHA", sha)
        annotate("OPEN_HOTMART_DEPLOY_RUN", deploy_run)
        # NC-1003-01: o modo Hotmart só abre com o interruptor completo confirmadamente fechado; leitura
        # indisponível ou qualquer valor diferente de False interrompe antes de qualquer escrita.
        if public_sales_open().get("open") is not False:
            raise RuntimeError("FULL_SWITCH_NOT_CONFIRMED_CLOSED_BEFORE_HOTMART")
        if public_hotmart_open().get("open") is not False:
            raise RuntimeError("HOTMART_NOT_CONFIRMED_CLOSED_BEFORE_OPEN")
        token, ns = cf_binding()
        record = {"enabled": True, "authorization": "LIBERAR VENDAS", "channel": "hotmart",
                  "by": "owner", "at": ISO(), "ref": ref, "products": products}
        kv_write(token, ns, record, key=HOTMART_KEY)
        try:
            if not await_status(True, public_hotmart_open):
                raise RuntimeError("OPEN_HOTMART_NOT_OBSERVED_WITHIN_60_SECONDS")
            # D12: a lista pública tem de ser EXATAMENTE a liberada; senão, reverte.
            if sorted(public_hotmart_open().get("products") or []) != products:
                raise RuntimeError("OPEN_HOTMART_PRODUCTS_MISMATCH")
            # NC-1003-01: depois de abrir, o interruptor completo continua fechado; senão, reverte.
            if public_sales_open().get("open") is not False:
                raise RuntimeError("FULL_SWITCH_OPEN_AFTER_HOTMART")
            annotate("OPEN_HOTMART", "PASS")
        except Exception:
            kv_write(token, ns, {"enabled": False}, key=HOTMART_KEY)
            annotate("OPEN_HOTMART_ROLLBACK", "CLOSED_ON_VERIFICATION_ERROR")
            raise
        return
    if args.action == "open":
        confirm = os.environ.get("CONFIRM", "")
        ref = os.environ.get("ORDER_REF", "")
        if confirm != "LIBERAR VENDAS" or not validate_ref(ref):
            raise RuntimeError("OWNER_ORDER_CONFIRMATION_INVALID")
        if args.dry_run:
            annotate("OPEN_SALES_DRY_RUN", "PASS_NO_KV_WRITE_NO_NETWORK")
            return
        if os.environ.get("ZEVANORY_LAUNCH_AUTHORIZATION") != "AUTORIZO COMPRA REAL":
            raise RuntimeError("LAUNCH_AUTHORIZATION_NOT_PRESENT")
        if os.environ.get("MERCADOPAGO_PRODUCTION_WEBHOOK_VERIFIED") != "true":
            raise RuntimeError("PRODUCTION_WEBHOOK_NOT_ATTESTED")
        if not re.fullmatch(r"[a-f0-9]{16}", os.environ.get("MERCADOPAGO_PRODUCTION_ACCOUNT_HASH16", "")):
            raise RuntimeError("COLLECTOR_HASH_PROOF_NOT_SET")
        sha, deploy_run = production_sha_and_deploy()
        annotate("OPEN_DEPLOY_SHA", sha)
        annotate("OPEN_DEPLOY_RUN", deploy_run)
        token, ns = cf_binding()
        age = preflight_guard(kv_read(token, ns, PREFLIGHT))
        annotate("OPEN_PREFLIGHT_8_OF_8", "PASS")
        annotate("OPEN_PREFLIGHT_AGE_SECONDS", int(age))
        if public_sales_open().get("open") is not False:
            raise RuntimeError("SALES_NOT_CONFIRMED_CLOSED_BEFORE_OPEN")
        record = {"enabled": True, "authorization": "LIBERAR VENDAS",
                  "by": "owner", "at": ISO(), "ref": ref}
        kv_write(token, ns, record)
        try:
            if not await_status(True):
                raise RuntimeError("OPEN_SALES_NOT_OBSERVED_WITHIN_60_SECONDS")
            annotate("OPEN_SALES", "PASS")
        except Exception:
            # Emergency rollback never depends on preflight or deploy checks.
            kv_write(token, ns, {"enabled": False})
            annotate("OPEN_SALES_ROLLBACK", "CLOSED_ON_VERIFICATION_ERROR")
            raise
    else:
        if args.dry_run:
            annotate("CLOSE_SALES_DRY_RUN", "PASS_NO_KV_WRITE_NO_NETWORK")
            return
        if os.environ.get("GITHUB_EVENT_NAME") != "workflow_dispatch" or os.environ.get("GITHUB_REF") != "refs/heads/gh-pages":
            raise RuntimeError("CANONICAL_DISPATCH_REQUIRED")
        token, ns = close_binding()
        kv_write(token, ns, {"enabled": False, "at": ISO(), "by": "owner-close"})
        annotate("CLOSE_SALES_KV", "ENABLED_FALSE")
        # Fecha também o canal Hotmart; a escrita vem antes de qualquer leitura e nunca é condicionada.
        kv_write(token, ns, {"enabled": False, "at": ISO(), "by": "owner-close"}, key=HOTMART_KEY)
        annotate("CLOSE_HOTMART_KV", "ENABLED_FALSE")
        # C1: o fechamento de emergência desliga também os links diretos, incondicionalmente e antes de qualquer leitura.
        kv_write(token, ns, {"open": False, "at": ISO(), "by": "owner-close"}, key=DIRECT_KEY)
        annotate("CLOSE_DIRECT_KV", "OPEN_FALSE")
        if not await_status(False):
            raise RuntimeError("CLOSE_SALES_STATUS_NOT_OBSERVED_WITHIN_60_SECONDS")
        try:
            hotmart_closed = await_status(False, public_hotmart_open)
        except urllib.error.HTTPError as error:
            # Worker anterior ao modo Hotmart (rota inexistente) não tem canal Hotmart para abrir.
            hotmart_closed = error.code == 404
        if not hotmart_closed:
            raise RuntimeError("CLOSE_HOTMART_STATUS_NOT_OBSERVED_WITHIN_60_SECONDS")
        try:
            direct_closed = await_status(False, public_direct_open, reads=DIRECT_READS)
        except urllib.error.HTTPError as error:
            direct_closed = error.code == 404  # Worker anterior à C1: não há link direto para fechar
        if not direct_closed:
            raise RuntimeError("CLOSE_DIRECT_STATUS_NOT_OBSERVED_WITHIN_60_SECONDS")
        annotate("CLOSE_SALES", "PASS")


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        # Print only local error identifiers, never raw HTTP bodies, URLs or tokens.
        annotate("SALES_SWITCH_ERROR", type(error).__name__ + ":" + str(error)[:90])
        sys.exit(1)
