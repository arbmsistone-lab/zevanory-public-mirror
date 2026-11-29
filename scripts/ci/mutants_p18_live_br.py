"""P18 live-br — contraprovas do prazo da evidência e da identidade da leitura de São Paulo (F01–F05).
Cada mutante quebra uma regra de scripts/b0/p18-live-br.mjs; tests/p18-live-br.test.mjs precisa reprovar.
O arquivo é restaurado ao fim (try/finally)."""
import subprocess, sys, pathlib
F = pathlib.Path("scripts/b0/p18-live-br.mjs"); orig = F.read_text()
M = [
 ("F01 conclusão do passo de prova ignorada", 'if (pr.conclusion !== "success") return', 'if (false) return'),
 ("F01 conclusão do job live ignorada", 'if (job.conclusion !== "success") return', 'if (false) return'),
 ("F01 job não concluído aceito", 'if (job.status !== "completed") return { kind: "provisorio"', 'if (false) return { kind: "provisorio"'),
 ("F01 provisório conta como PASS", 'const ordered = cls.filter((c) => c.kind !== "provisorio")', 'const ordered = cls.map((c) => (c.kind === "provisorio" ? { ...c, kind: "pass_oficial_brl" } : c))'),
 ("F02 histórico indisponível vira OK", 'return { decision: "INDISPONIVEL", history_available: false, reason: hist?.reason || "historico_ausente"', 'return { decision: "OK", history_available: false, reason: hist?.reason || "historico_ausente"'),
 ("F02 execução atual ausente aceita", 'if (hist.current_run_id && !current) return', 'if (false) return'),
 ("F03 paginação incompleta aceita", 'if (all.length !== total) throw new Error("historico_incompleto");', ''),
 ("F03 total que muda aceito", 'else if (j.total_count !== total) throw new Error("total_mudou");', ''),
 ("F03 job de outra tentativa aceito", '|| j.run_attempt !== r.run_attempt ', ''),
 ("F03 run inválido aceito", '|| !SHA40.test(String(r.head_sha)) ', ''),
 ("F04 limite de 24 h dobrado", 'age <= EXPIRY_MS;', 'age <= 2 * EXPIRY_MS;'),
 ("F04 limite exato excluído", 'age <= EXPIRY_MS;', 'age < EXPIRY_MS;'),
 ("F04 prova no futuro aceita", 'if (t - now > FUTURE_TOLERANCE_MS) return', 'if (false) return'),
 ("F04 data = criação do run", 'return { kind: "pass_oficial_brl", reason: "ok", at: pr.completed_at };', 'return { kind: "pass_oficial_brl", reason: "ok", at: run.created_at };'),
 ("F04 duplicidade aceita", "if (seen.has(k) || seen.has(String(r.id))) return", "if (false) return"),
 ("F04 prova fora do job aceita", 'return { kind: "sem_prova_brl", reason: "prova_fora_do_job", at: jobAt };', ';'),
 ("F05 saída sempre 0", 'export const deadlineExitCode = (st) => (st && st.decision === "OK" ? 0 : 1);', 'export const deadlineExitCode = (st) => 0;'),
 ("F05 alerta desligado", ': consecutive >= ALERT_CONSECUTIVE ? "ALERTA" : "OK";', ': "OK";'),
 ("Falha comercial original sobrescrita", 'if (r.state !== "open" || !PRICE_REASON.test(String(r.reason))) return', 'if (r.state !== "open") return'),
 ("Código da função não conferido", 'if (!bundleSha || j.function?.bundle_sha256 !== bundleSha) return', 'if (false) return'),
 ("Projeto Supabase não conferido", 'if (!projectRef || j.function?.project_ref !== projectRef) return', 'if (false) return'),
 ("Host do endpoint não preso ao projeto", 'u.hostname === projectRef + ".supabase.co"', '/^[a-z0-9]{20}\\.supabase\\.co$/.test(u.hostname)'),
 ("Job live ausente ignorado", 'if (lives.length === 0) return { kind: "sem_prova_brl", reason: "job_live_ausente", at: fallbackAt };', 'if (lives.length === 0) return { kind: "ignorar", reason: "x" };'),
]
res = []
try:
    for name, a, b in M:
        if orig.count(a) != 1: res.append((name, "ORIGINAL_NAO_ENCONTRADO")); continue
        F.write_text(orig.replace(a, b))
        p = subprocess.run(["node", "--test", "tests/p18-live-br.test.mjs"], capture_output=True, text=True, timeout=300)
        res.append((name, "DETECTED" if p.returncode != 0 else "SURVIVED"))
finally:
    F.write_text(orig)
for n, r in res: print(f"{r} {n}")
print(f"CONTRAPROVAS total={len(res)} detected={sum(r=='DETECTED' for _,r in res)}")
sys.exit(0 if all(r == "DETECTED" for _, r in res) else 1)
