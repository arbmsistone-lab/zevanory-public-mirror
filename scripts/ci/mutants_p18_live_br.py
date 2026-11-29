"""P18 live-br — contraprovas do prazo da evidência (F01–F07) e da certificação da função (F08).
Cada mutante quebra uma regra; o teste indicado precisa reprovar. Os arquivos são restaurados ao fim (try/finally)."""
import subprocess, sys, pathlib
L = "scripts/b0/p18-live-br.mjs"; TL = "tests/p18-live-br.test.mjs"
V = "scripts/p18/edge/verify-published.mjs"; TV = "tests/p18-funcao-publicada.test.mjs"
M = [
 (L, TL, "F01 conclusão do passo de prova ignorada", 'if (pr.conclusion !== "success") return', 'if (false) return'),
 (L, TL, "F01 conclusão do job live ignorada", 'if (job.conclusion !== "success") return', 'if (false) return'),
 (L, TL, "F01 job não concluído aceito", 'if (job.status !== "completed") return { kind: "provisorio"', 'if (false) return { kind: "provisorio"'),
 (L, TL, "F01 provisório conta como PASS", 'const ordered = cls.filter((c) => c.kind !== "provisorio")', 'const ordered = cls.map((c) => (c.kind === "provisorio" ? { ...c, kind: "pass_oficial_brl" } : c))'),
 (L, TL, "F01 job live ausente ignorado", 'if (lives.length === 0) return { kind: "sem_prova_brl", reason: "job_live_ausente", at: fallbackAt };', 'if (lives.length === 0) return { kind: "ignorar", reason: "x" };'),
 (L, TL, "F02 histórico indisponível vira OK", 'const UNAVAIL = (reason) => ({ decision: "INDISPONIVEL"', 'const UNAVAIL = (reason) => ({ decision: "OK"'),
 (L, TL, "F02 execução atual ausente aceita", 'if (!current) return UNAVAIL("execucao_atual_ausente");', ''),
 (L, TL, "F03 paginação incompleta aceita", 'if (all.length !== total) throw new Error("historico_incompleto");', ''),
 (L, TL, "F03 total que muda aceito", 'else if (j.total_count !== total) throw new Error("total_mudou");', ''),
 (L, TL, "F03 job de outra tentativa aceito", '|| j.run_attempt !== r.run_attempt ', ''),
 (L, TL, "F03 run inválido aceito", '|| !SHA40.test(String(r.head_sha)) ', ''),
 (L, TL, "F04 limite de 24 h dobrado", 'age <= EXPIRY_MS;', 'age <= 2 * EXPIRY_MS;'),
 (L, TL, "F04 limite exato excluído", 'age <= EXPIRY_MS;', 'age < EXPIRY_MS;'),
 (L, TL, "F04 data = criação do run", 'return { kind: "pass_oficial_brl", reason: "ok", at: pr.completed_at };', 'return { kind: "pass_oficial_brl", reason: "ok", at: run.created_at };'),
 (L, TL, "F04 duplicidade aceita", 'if (seen.has(String(r.id))) return UNAVAIL("run_duplicado");', ''),
 (L, TL, "F04 prova fora do job aceita", 'if (t < js || t > jc) return', 'if (false) return'),
 (L, TL, "F05 saída sempre 0", 'export const deadlineExitCode = (st) => (st && st.decision === "OK" ? 0 : 1);', 'export const deadlineExitCode = (st) => 0;'),
 (L, TL, "F05 alerta desligado", ': consecutive >= ALERT_CONSECUTIVE ? "ALERTA" : "OK";', ': "OK";'),
 (L, TL, "F06 prova v1 aceita como v2", 'const proofs = (Array.isArray(job.steps) ? job.steps : []).filter((st) => st && st.name === PROOF_STEP);', 'const proofs = (Array.isArray(job.steps) ? job.steps : []).filter((st) => st && (st.name === PROOF_STEP || st.name === "P18 prova BRL oficial v1"));'),
 (L, TL, "F07 janela de busca de 26 h", 'HISTORY_WINDOW_MS = EXPIRY_MS + RUN_MAX_SPAN_MS;', 'HISTORY_WINDOW_MS = 26 * 3600 * 1000;'),
 (L, TL, "F07 tolerância de 60 s para o futuro", 'if (t > now) return { kind: "sem_prova_brl", reason: "prova_no_futuro"', 'if (t - now > 60000) return { kind: "sem_prova_brl", reason: "prova_no_futuro"'),
 (L, TL, "F07 relógio do runner no lugar do GitHub", 'const now = Date.parse(hist.server_now);', 'const now = runnerNow;'),
 (L, TL, "F07 relógio do GitHub não validado", 'if (!isoOk(hist.server_now) || Math.abs(Date.parse(hist.server_now) - runnerNow) > 10 * 60 * 1000) return UNAVAIL("relogio_do_github_invalido");', ''),
 (L, TL, "F07 sem cabeçalho Date aceito", 'if (!Number.isFinite(d)) throw new Error("sem_data_do_github");', ''),
 (L, TL, "F07 datas do job não validadas", 'if (!isoOk(job.started_at) || !isoOk(job.completed_at) || js > jc || js < created || jc > now) return', 'if (false) return'),
 (L, TL, "F07 prova além da vida máxima da execução aceita", 'if (t - created > RUN_MAX_SPAN_MS) return', 'if (false) return'),
 (L, TL, "F07 tentativa atual não conferida", 'if (!Number.isInteger(hist.current_run_attempt) || current.attempt !== hist.current_run_attempt) return UNAVAIL("tentativa_atual_divergente");', ''),
 (L, TL, "F07 execução atual provisória decide", 'if (current.kind === "provisorio") return UNAVAIL("execucao_atual_provisoria");', ''),
 (L, TL, "Falha comercial original sobrescrita", 'if (r.state !== "open" || !PRICE_REASON.test(String(r.reason))) return', 'if (r.state !== "open") return'),
 (L, TL, "Código da função (autodeclarado) não conferido", 'if (!bundleSha || j.function?.bundle_sha256 !== bundleSha) return', 'if (false) return'),
 (L, TL, "Projeto Supabase não conferido", 'if (!projectRef || j.function?.project_ref !== projectRef) return', 'if (false) return'),
 (L, TL, "Host do endpoint não preso ao projeto", 'u.hostname === projectRef + ".supabase.co"', '/^[a-z0-9]{20}\\.supabase\\.co$/.test(u.hostname)'),
 (V, TV, "F08 código publicado não comparado", 'else if (src !== out) fails.push("codigo_publicado_diferente_do_repositorio");', ''),
 (V, TV, "F08 verify_jwt não conferido", 'if (meta.verify_jwt !== false) fails.push("verify_jwt:" + meta.verify_jwt);', ''),
 (V, TV, "F08 projeto publicado não conferido", 'if (projectRef !== expectedRef) fails.push("projeto_divergente:" + projectRef);', ''),
 (V, TV, "F08 status da função não conferido", 'if (meta.status !== "ACTIVE") fails.push("status:" + meta.status);', ''),
]
orig = {f: pathlib.Path(f).read_text() for f in {m[0] for m in M}}
res = []
try:
    for f, t, name, a, b in M:
        o = orig[f]
        if o.count(a) != 1: res.append((name, "ORIGINAL_NAO_ENCONTRADO")); continue
        pathlib.Path(f).write_text(o.replace(a, b))
        p = subprocess.run(["node", "--test", t], capture_output=True, text=True, timeout=300)
        res.append((name, "DETECTED" if p.returncode != 0 else "SURVIVED"))
        pathlib.Path(f).write_text(o)
finally:
    for f, o in orig.items(): pathlib.Path(f).write_text(o)
for n, r in res: print(f"{r} {n}")
print(f"CONTRAPROVAS total={len(res)} detected={sum(r == 'DETECTED' for _, r in res)}")
sys.exit(0 if all(r == "DETECTED" for _, r in res) else 1)
