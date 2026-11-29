#!/usr/bin/env python3
import datetime as dt
import contextlib
import io
import importlib.util
import json
import os
import pathlib
import subprocess
import sys
import unittest
from unittest.mock import patch

ROOT = pathlib.Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts/sales_switch_workflow.py"
spec = importlib.util.spec_from_file_location("sales_switch_workflow", SCRIPT)
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)


class SalesSwitchWorkflowTests(unittest.TestCase):
    def test_exact_owner_phrase_and_order_reference(self):
        self.assertTrue(mod.validate_ref("https://github.com/arbmsistone-lab/zevanory-public-mirror/issues/123"))
        self.assertFalse(mod.validate_ref("http://github.com/arbmsistone-lab/zevanory-public-mirror/issues/123"))
        self.assertFalse(mod.validate_ref("https://evil.example/arbmsistone-lab/zevanory-public-mirror/issues/123"))
    def test_owner_open_dry_run_never_contacts_network_or_writes_kv(self):
        env = {**os.environ, "CONFIRM":"LIBERAR VENDAS",
               "ORDER_REF":"https://github.com/arbmsistone-lab/zevanory-public-mirror/issues/123",
               "CLOUDFLARE_API_TOKEN":""}
        out = subprocess.run([sys.executable, str(SCRIPT), "open", "--dry-run"], env=env, text=True, capture_output=True)
        self.assertEqual(out.returncode, 0, out.stdout+out.stderr)
        self.assertIn("PASS_NO_KV_WRITE_NO_NETWORK", out.stdout)
    def test_open_hotmart_dry_run_needs_only_owner_phrase_and_reference(self):
        env = {k: v for k, v in os.environ.items() if not k.startswith(("MERCADOPAGO_", "ZEVANORY_LAUNCH"))}
        env.update({"CONFIRM":"LIBERAR VENDAS", "ORDER_REF":"https://github.com/arbmsistone-lab/zevanory-public-mirror/issues/123", "CLOUDFLARE_API_TOKEN":"", "HOTMART_PRODUCTS":"ia-na-pratica"})
        out = subprocess.run([sys.executable, str(SCRIPT), "open-hotmart", "--dry-run"], env=env, text=True, capture_output=True)
        self.assertEqual(out.returncode, 0, out.stdout+out.stderr)
        self.assertIn("OPEN_HOTMART_DRY_RUN=PASS_NO_KV_WRITE_NO_NETWORK", out.stdout)
    def test_open_hotmart_wrong_phrase_or_reference_is_blocked(self):
        for confirm, ref in (("SIM", "https://github.com/arbmsistone-lab/zevanory-public-mirror/issues/123"), ("LIBERAR VENDAS", "https://evil.example/x/issues/1")):
            env = {**os.environ, "CONFIRM": confirm, "ORDER_REF": ref}
            out = subprocess.run([sys.executable, str(SCRIPT), "open-hotmart", "--dry-run"], env=env, text=True, capture_output=True)
            self.assertNotEqual(out.returncode, 0)
            self.assertIn("OWNER_ORDER_CONFIRMATION_INVALID", out.stdout)
    def test_open_hotmart_writes_only_the_hotmart_key_with_channel(self):
        writes = []
        env = {"CONFIRM":"LIBERAR VENDAS", "ORDER_REF":"https://github.com/arbmsistone-lab/zevanory-public-mirror/issues/123",
               "GITHUB_EVENT_NAME":"workflow_dispatch", "GITHUB_REF":"refs/heads/gh-pages", "HOTMART_PRODUCTS":"ia-na-pratica"}
        states = iter([{"open": False}, {"open": True, "products": ["ia-na-pratica"]}, {"open": True, "products": ["ia-na-pratica"]}])
        with patch.dict(os.environ, env), patch.object(sys, "argv", ["x", "open-hotmart"]), \
             patch.object(mod, "cf_binding", return_value=("t", "n")), \
             patch.object(mod, "production_sha_and_deploy", return_value=("a" * 40, 1)) as canon, \
             patch.object(mod, "public_sales_open", return_value={"open": False}) as full, \
             patch.object(mod, "public_hotmart_open", side_effect=lambda: next(states)), \
             patch.object(mod, "kv_write", side_effect=lambda t, n, v, key=mod.KEY: writes.append((key, v))), \
             patch.object(mod, "preflight_guard", side_effect=AssertionError("preflight must not be read")), \
             contextlib.redirect_stdout(io.StringIO()):
            mod.main()
        self.assertEqual([k for k, _ in writes], ["sales:hotmart:v1"])
        canon.assert_called_once()
        self.assertEqual(full.call_count, 2)  # fechado antes e depois da abertura
        self.assertEqual(writes[0][1]["channel"], "hotmart")
        self.assertEqual(writes[0][1]["authorization"], "LIBERAR VENDAS")
        self.assertEqual(writes[0][1]["products"], ["ia-na-pratica"])  # D12: só o kit liberado
    def _open_hotmart(self, canon, full_states, hotmart_states=({"open": False}, {"open": True, "products": ["ia-na-pratica"]}, {"open": True, "products": ["ia-na-pratica"]}), products="ia-na-pratica"):
        writes = []
        env = {"CONFIRM":"LIBERAR VENDAS", "ORDER_REF":"https://github.com/arbmsistone-lab/zevanory-public-mirror/issues/123",
               "GITHUB_EVENT_NAME":"workflow_dispatch", "GITHUB_REF":"refs/heads/gh-pages", "HOTMART_PRODUCTS":"ia-na-pratica"}
        env["HOTMART_PRODUCTS"] = products
        full = iter(full_states); hot = iter(hotmart_states)
        with patch.dict(os.environ, env), patch.object(sys, "argv", ["x", "open-hotmart"]), \
             patch.object(mod, "cf_binding", return_value=("t", "n")), \
             patch.object(mod, "production_sha_and_deploy", side_effect=canon), \
             patch.object(mod, "public_sales_open", side_effect=lambda: next(full)), \
             patch.object(mod, "public_hotmart_open", side_effect=lambda: next(hot)), \
             patch.object(mod, "await_status", side_effect=lambda expected, reader=None, reads=11: (reader or mod.public_sales_open)().get("open") is expected), \
             patch.object(mod, "kv_write", side_effect=lambda t, n, v, key=mod.KEY: writes.append((key, v))), \
             contextlib.redirect_stdout(io.StringIO()):
            try:
                mod.main(); err = None
            except Exception as e:
                err = e
        return err, writes
    def test_open_hotmart_refuses_while_full_switch_is_open_or_unreadable(self):
        ok = lambda: ("a" * 40, 1)
        for states in ([{"open": True}], [{"open": None}], [{}]):
            err, writes = self._open_hotmart(ok, states)
            self.assertRegex(str(err), "FULL_SWITCH_NOT_CONFIRMED_CLOSED_BEFORE_HOTMART")
            self.assertEqual(writes, [])
        err, writes = self._open_hotmart(ok, [])  # StopIteration simula leitura indisponível
        self.assertIsNotNone(err); self.assertEqual(writes, [])
    def test_d12_open_hotmart_refuses_invalid_product_list_before_any_write(self):
        ok = lambda: ("a" * 40, 1)
        for products in ("", "conteudo-pronto", "ia-na-pratica,ia-na-pratica", "ia-na-pratica,,lucro-e-caixa", "nao-existe"):
            err, writes = self._open_hotmart(ok, [{"open": False}], products=products)
            self.assertRegex(str(err), "HOTMART_PRODUCTS_INVALID", products)
            self.assertEqual(writes, [], products)
    def test_d12_open_hotmart_rolls_back_if_public_list_differs(self):
        err, writes = self._open_hotmart(lambda: ("a" * 40, 1), [{"open": False}, {"open": False}],
                                         hotmart_states=({"open": False}, {"open": True, "products": ["ia-na-pratica"]}, {"open": True, "products": ["combo-ia-vendas", "ia-na-pratica"]}))
        self.assertRegex(str(err), "OPEN_HOTMART_PRODUCTS_MISMATCH")
        self.assertIs(writes[-1][1]["enabled"], False)
    def test_d12_dry_run_without_products_is_refused(self):
        env = {k: v for k, v in os.environ.items() if not k.startswith(("MERCADOPAGO_", "ZEVANORY_LAUNCH", "HOTMART_PRODUCTS"))}
        env.update({"CONFIRM":"LIBERAR VENDAS", "ORDER_REF":"https://github.com/arbmsistone-lab/zevanory-public-mirror/issues/123"})
        out = subprocess.run([sys.executable, str(SCRIPT), "open-hotmart", "--dry-run"], env=env, text=True, capture_output=True)
        self.assertNotEqual(out.returncode, 0)
        self.assertIn("HOTMART_PRODUCTS_INVALID", out.stdout)
    def test_open_hotmart_requires_canonical_sha_and_central_deploy(self):
        def no_deploy():
            raise RuntimeError("CENTRAL_DEPLOY_NOT_SUCCESS_ON_CANONICAL_SHA")
        err, writes = self._open_hotmart(no_deploy, [{"open": False}])
        self.assertRegex(str(err), "CENTRAL_DEPLOY_NOT_SUCCESS_ON_CANONICAL_SHA")
        self.assertEqual(writes, [])
    def test_open_hotmart_rolls_back_if_full_switch_appears_open_after(self):
        err, writes = self._open_hotmart(lambda: ("a" * 40, 1), [{"open": False}, {"open": True}])
        self.assertRegex(str(err), "FULL_SWITCH_OPEN_AFTER_HOTMART")
        self.assertEqual([k for k, _ in writes], ["sales:hotmart:v1", "sales:hotmart:v1"])
        self.assertIs(writes[1][1]["enabled"], False)
    def test_close_dry_run_never_contacts_network_or_writes_kv(self):
        out = subprocess.run([sys.executable, str(SCRIPT), "close", "--dry-run"], text=True, capture_output=True)
        self.assertEqual(out.returncode, 0, out.stdout+out.stderr)
        self.assertIn("PASS_NO_KV_WRITE_NO_NETWORK", out.stdout)
    def test_incorrect_owner_phrase_is_blocked_even_in_dry_run(self):
        env={**os.environ,"CONFIRM":"SIM", "ORDER_REF":"https://github.com/arbmsistone-lab/zevanory-public-mirror/issues/123"}
        out=subprocess.run([sys.executable,str(SCRIPT),"open","--dry-run"],env=env,text=True,capture_output=True)
        self.assertNotEqual(out.returncode,0)
        self.assertIn("OWNER_ORDER_CONFIRMATION_INVALID",out.stdout)
    def test_preflight_eight_of_eight_and_fresh(self):
        checks=[{"id":"C"+str(i),"ok":True} for i in range(8)]
        raw={"ok":True, "at":dt.datetime.now(dt.timezone.utc).isoformat(), "checks":checks}
        self.assertLess(mod.preflight_guard(raw), 60)
        raw["checks"][0]["ok"]=False
        with self.assertRaisesRegex(RuntimeError,"8_OF_8"):
            mod.preflight_guard(raw)
        raw["checks"][0]["ok"]=True
        raw["at"]=(dt.datetime.now(dt.timezone.utc)-dt.timedelta(hours=4)).isoformat()
        with self.assertRaisesRegex(RuntimeError,"STALE"):
            mod.preflight_guard(raw)
    def test_deploy_fail_closed_without_official_success(self):
        with patch.dict(os.environ,{"GITHUB_EVENT_NAME":"workflow_dispatch","GITHUB_REF":"refs/heads/gh-pages","GITHUB_SHA":"a"*40,"GH_TOKEN":"dummy"}):
            with patch.object(mod,"github_json",side_effect=[
                {"commit":{"sha":"a"*40}},{"workflow_runs":[{"name":"ZEVANORY central production deploy","head_sha":"a"*40,"conclusion":"failure"}]}]):
                with self.assertRaisesRegex(RuntimeError,"CENTRAL_DEPLOY_NOT_SUCCESS"):
                    mod.production_sha_and_deploy()
    def test_close_has_no_financial_or_deploy_precondition(self):
        source=SCRIPT.read_text()
        chunk=source.split("    else:\n        if args.dry_run:",1)[1]
        self.assertNotIn("production_sha_and_deploy()",chunk)
        self.assertNotIn("preflight_guard(",chunk)
        self.assertIn('kv_write(token, ns, {"enabled": False, "at": ISO(), "by": "owner-close"})',chunk)
    def test_close_survives_settings_failure_and_records_owner_audit(self):
        # A failed Worker settings lookup must not prevent the F7 namespace write.
        with patch.dict(os.environ, {
            "GITHUB_EVENT_NAME": "workflow_dispatch",
            "GITHUB_REF": "refs/heads/gh-pages",
            "CLOUDFLARE_API_TOKEN": "test-token",
        }):
            with patch.object(sys, "argv", [str(SCRIPT), "close"]), \
                 patch.object(mod, "request", side_effect=TimeoutError("settings unavailable")) as settings, \
                 patch.object(mod, "kv_write") as write, \
                 patch.object(mod, "await_status", return_value=True) as observed:
                out = io.StringIO()
                with contextlib.redirect_stdout(out):
                    mod.main()
        settings.assert_called_once()
        # Modo Hotmart e C1: o fechamento escreve as três chaves (completo, Hotmart e links diretos) no namespace F7.
        self.assertEqual(write.call_count, 3)
        self.assertEqual(write.call_args_list[1].kwargs, {"key": "sales:hotmart:v1"})
        self.assertEqual(write.call_args_list[1].args[:2], ("test-token", mod.EMERGENCY_CLOSE_NAMESPACE))
        self.assertEqual(write.call_args_list[2].kwargs, {"key": "sales:direct:v1"})
        self.assertEqual(write.call_args_list[2].args[:2], ("test-token", mod.EMERGENCY_CLOSE_NAMESPACE))
        self.assertIs(write.call_args_list[2].args[2]["open"], False)
        token, namespace, record = write.call_args_list[0].args
        self.assertEqual(token, "test-token")
        self.assertEqual(namespace, mod.EMERGENCY_CLOSE_NAMESPACE)
        self.assertEqual(namespace, "728a45738e4047f29bcb89934fd533c1")
        self.assertIs(record["enabled"], False)
        self.assertEqual(record["by"], "owner-close")
        self.assertRegex(record["at"], r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$")
        self.assertEqual(observed.call_args_list[0].args, (False,))
        self.assertEqual(observed.call_args_list[1].args, (False, mod.public_hotmart_open))
        self.assertIn("KNOWN_NAMESPACE_FALLBACK", out.getvalue())
        self.assertIn("CLOSE_SALES=PASS", out.getvalue())

    def test_close_binding_mismatch_cannot_redirect_emergency_write(self):
        with patch.dict(os.environ, {"CLOUDFLARE_API_TOKEN": "test-token"}):
            with patch.object(mod, "cf_binding", return_value=("test-token", "a"*32)):
                token, namespace = mod.close_binding()
        self.assertEqual(token, "test-token")
        self.assertEqual(namespace, mod.EMERGENCY_CLOSE_NAMESPACE)

    def test_close_requires_cloudflare_write_credential(self):
        with patch.dict(os.environ, {"CLOUDFLARE_API_TOKEN": ""}):
            with patch.object(mod, "cf_binding") as settings:
                with self.assertRaisesRegex(RuntimeError, "CLOUDFLARE_TOKEN_UNAVAILABLE"):
                    mod.close_binding()
        settings.assert_not_called()

    def test_workflow_dispatch_only_for_live_writes(self):
        from pathlib import Path
        o=(ROOT/".github/workflows/zevanory-open-sales.yml").read_text()
        c=(ROOT/".github/workflows/zevanory-close-sales.yml").read_text()
        self.assertIn("workflow_dispatch:",o)
        self.assertIn("workflow_dispatch:",c)
        self.assertIn("default: true",o)
        self.assertIn("refs/heads/gh-pages",o)
        self.assertIn("refs/heads/gh-pages",c)
        self.assertNotIn("schedule:",o)
        self.assertNotIn("push:",o)
        self.assertNotIn("push:",c)

if __name__ == "__main__":
    unittest.main(verbosity=2)


class DirectLinksSwitchTests(unittest.TestCase):
    """C1 (29/11/2026): ativação controlada dos links diretos (sales:direct:v1) e desligamento de emergência."""
    REF = "https://github.com/arbmsistone-lab/zevanory-public-mirror/issues/123"
    KITS = ["combo-ia-vendas", "ia-na-pratica", "lucro-e-caixa", "negocio-completo", "vendas-na-pratica"]
    def _run(self, full, hot, direct, canon=lambda: ("a" * 40, 1), confirm="ATIVAR LINKS DIRETOS"):
        writes = []
        env = {"CONFIRM": confirm, "ORDER_REF": self.REF, "GITHUB_EVENT_NAME": "workflow_dispatch", "GITHUB_REF": "refs/heads/gh-pages"}
        f, h, d = iter(full), iter(hot), iter(direct)
        with patch.dict(os.environ, env), patch.object(sys, "argv", ["x", "open-direct"]), \
             patch.object(mod, "cf_binding", return_value=("t", "n")), \
             patch.object(mod, "production_sha_and_deploy", side_effect=canon), \
             patch.object(mod, "public_sales_open", side_effect=lambda: next(f)), \
             patch.object(mod, "public_hotmart_open", side_effect=lambda: next(h)), \
             patch.object(mod, "public_direct_open", side_effect=lambda: next(d)), \
             patch.object(mod, "await_status", side_effect=lambda expected, reader=None, reads=11: (reader or mod.public_sales_open)().get("open") is expected), \
             patch.object(mod, "kv_write", side_effect=lambda t, n, v, key=mod.KEY: writes.append((key, v))), \
             contextlib.redirect_stdout(io.StringIO()):
            try:
                mod.main(); err = None
            except Exception as e:
                err = e
        return err, writes
    def test_direct_dry_run_needs_only_own_phrase_and_reference(self):
        env = {**os.environ, "CONFIRM": "ATIVAR LINKS DIRETOS", "ORDER_REF": self.REF, "CLOUDFLARE_API_TOKEN": ""}
        out = subprocess.run([sys.executable, str(SCRIPT), "open-direct", "--dry-run"], env=env, text=True, capture_output=True)
        self.assertEqual(out.returncode, 0, out.stdout + out.stderr)
        self.assertIn("OPEN_DIRECT_DRY_RUN=PASS_NO_KV_WRITE_NO_NETWORK", out.stdout)
        self.assertIn("OPEN_DIRECT_PRODUCTS=" + ",".join(self.KITS), out.stdout)
    def test_direct_other_phrases_or_reference_are_blocked(self):
        for confirm, ref in (("LIBERAR VENDAS", self.REF), ("SIM", self.REF), ("ATIVAR LINKS DIRETOS", "https://evil.example/x/issues/1")):
            env = {**os.environ, "CONFIRM": confirm, "ORDER_REF": ref}
            out = subprocess.run([sys.executable, str(SCRIPT), "open-direct", "--dry-run"], env=env, text=True, capture_output=True)
            self.assertNotEqual(out.returncode, 0); self.assertIn("OWNER_ORDER_CONFIRMATION_INVALID", out.stdout)
    def test_direct_writes_only_the_direct_key_with_a_record_the_worker_accepts(self):
        closed = {"open": False}; on = {"open": True, "products": self.KITS}
        err, writes = self._run([closed, closed], [closed, closed], [closed, on, on])
        self.assertIsNone(err, err)
        self.assertEqual([k for k, _ in writes], ["sales:direct:v1"])
        rec = writes[0][1]
        # O próprio Worker (worker/hotmart-direct.mjs directRecordOpen) aceita o registro gravado.
        js = "import { directRecordOpen } from './worker/hotmart-direct.mjs'; process.stdout.write(String(directRecordOpen(" + json.dumps(rec) + ")));"
        out = subprocess.run(["node", "--input-type=module", "-e", js], cwd=ROOT, text=True, capture_output=True)
        self.assertEqual(out.stdout, "true", out.stderr)
    def test_direct_refuses_when_site_switches_are_open_or_unreadable(self):
        closed = {"open": False}
        for full, hot in (([{"open": True}], [closed]), ([closed], [{"open": True}]), ([], [closed])):
            err, writes = self._run(full, hot, [closed])
            self.assertIsNotNone(err); self.assertEqual(writes, [])
    def test_direct_requires_canonical_deploy(self):
        def no_deploy(): raise RuntimeError("CENTRAL_DEPLOY_NOT_SUCCESS_ON_CANONICAL_SHA")
        err, writes = self._run([{"open": False}], [{"open": False}], [{"open": False}], canon=no_deploy)
        self.assertIn("CENTRAL_DEPLOY", str(err)); self.assertEqual(writes, [])
    def test_direct_rolls_back_on_product_mismatch_or_site_opening(self):
        closed = {"open": False}; on = {"open": True, "products": self.KITS}
        for direct, full in (([closed, on, {"open": True, "products": self.KITS + ["conteudo-pronto"]}], [closed, closed]), ([closed, on, on], [closed, {"open": True}])):
            err, writes = self._run(full, [closed, closed], direct)
            self.assertIsNotNone(err)
            self.assertEqual([k for k, _ in writes], ["sales:direct:v1", "sales:direct:v1"])
            self.assertEqual(writes[-1][1]["open"], False)
    def test_direct_waits_150s_for_kv_propagation_and_default_stays_60s(self):
        # Cloudflare KV: mudança (e leitura de chave inexistente em cache) pode levar 60 s ou mais para ser vista.
        sleeps = []
        with patch.object(mod.time, "sleep", side_effect=lambda s: sleeps.append(s)):
            seq = iter([{"open": False}] * 30 + [{"open": True}])
            self.assertTrue(mod.await_status(True, lambda: next(seq), reads=mod.DIRECT_READS))
        self.assertEqual(sum(sleeps), 150)
        sleeps.clear()
        with patch.object(mod.time, "sleep", side_effect=lambda s: sleeps.append(s)):
            self.assertFalse(mod.await_status(True, lambda: {"open": False}))
        self.assertEqual(sum(sleeps), 50)  # padrão inalterado para os demais interruptores
    def test_emergency_close_also_turns_direct_links_off_first(self):
        writes = []
        env = {"GITHUB_EVENT_NAME": "workflow_dispatch", "GITHUB_REF": "refs/heads/gh-pages"}
        with patch.dict(os.environ, env), patch.object(sys, "argv", ["x", "close"]), \
             patch.object(mod, "close_binding", return_value=("t", "n")), \
             patch.object(mod, "await_status", return_value=True), \
             patch.object(mod, "kv_write", side_effect=lambda t, n, v, key=mod.KEY: writes.append((key, v))), \
             contextlib.redirect_stdout(io.StringIO()):
            mod.main()
        self.assertEqual([k for k, _ in writes], ["sales:open:v1", "sales:hotmart:v1", "sales:direct:v1"])
        self.assertEqual(writes[2][1]["open"], False)

class DeployLookupRegression(unittest.TestCase):
    def test_deploy_lookup_is_workflow_scoped_and_read_cap_is_large(self):
        src = (pathlib.Path(__file__).resolve().parents[1] / "scripts" / "sales_switch_workflow.py").read_text()
        self.assertIn("/actions/workflows/central-production-deploy.yml/runs?head_sha=", src)
        self.assertNotIn('"/actions/runs?head_sha="', src)
        self.assertIn("resp.read(4 * 1024 * 1024)", src)
