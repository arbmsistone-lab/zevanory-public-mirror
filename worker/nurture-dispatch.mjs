// Nutrição dos leads em invocação própria do Worker (SELF), com orçamento próprio de 50 subrequisições externas.
// No ciclo horário ela dividia as 50 subrequisições com prova financeira, pós-venda, vigias e retenções e falhava
// quase toda hora com "Too many subrequests by single Worker invocation".
//
// Mesmo desenho já usado pelo dreno do suporte e pelo lembrete de abandono: o cron chama o próprio Worker pelo
// binding SELF (chamada interna, fora do orçamento externo), autenticada por um token HMAC do minuto, com chave
// derivada de LEAD_PRIVACY_SECRET. Nenhum sistema externo (GitHub Actions incluído) dispara a nutrição.
// Repetição do token dentro da janela de 2 minutos é inofensiva: a reserva por lead e passo (update ... where
// nurture_step=$3) e a chave de idempotência do provedor impedem e-mail em dobro (tests/nurture-invocacao-propria).
export const NURTURE_SELF_PATH = "/api/internal/nurture/self";
export const NURTURE_BEAT_KEY = "zpc:cron:v1:nurture";
const CORE = "https://zevanory.api.br";
const enc = new TextEncoder();
const secretOf = (env) => { const s = String(env?.LEAD_PRIVACY_SECRET || ""); return s.length >= 32 ? s : ""; };
async function hmacHex(key, text) {
  const k = await crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return [...new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("");
}
export const nurtureMinuteToken = (secret, minute) => hmacHex("zevanory-nurture-self-v1:" + secret, "POST " + NURTURE_SELF_PATH + " " + minute);
async function sameText(a, b) {
  const [x, y] = await Promise.all([a, b].map(async (v) => new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(String(v ?? ""))))));
  let d = 0; for (let i = 0; i < x.length; i++) d |= x[i] ^ y[i];
  return d === 0 && String(b ?? "").length > 0;
}

// Cron horário: dispara a nutrição na invocação própria. Sem SELF ou sem segredo => falha registrada, nunca inline
// (inline voltaria a disputar o orçamento do ciclo horário).
export async function dispatchNurture(env, { nowMs = Date.now() } = {}) {
  const secret = secretOf(env);
  if (!secret) return { via: "none", ok: false, reason: "lead_privacy_secret_ausente" };
  if (typeof env?.SELF?.fetch !== "function") return { via: "none", ok: false, reason: "self_indisponivel" };
  try {
    const minute = Math.floor(nowMs / 60000);
    const r = await env.SELF.fetch(new Request(CORE + NURTURE_SELF_PATH, { method: "POST", headers: { "x-nurture-token": await nurtureMinuteToken(secret, minute), "x-nurture-minute": String(minute) }, signal: AbortSignal.timeout(45000) }));
    const body = await r.json().catch(() => null);
    const task = body?.tasks?.nurture;
    return { via: "self", status: r.status, ok: r.status === 200 && task === "ok", reason: task && task !== "ok" ? String(task).slice(0, 120) : (r.status === 200 ? "" : "http_" + r.status), nurture: body?.nurture || null };
  } catch (error) { return { via: "self", ok: false, reason: "self_falhou:" + String(error?.name || "erro").slice(0, 40) }; }
}

// Rota interna (só POST, token do minuto atual ou anterior). Roda a nutrição e grava o batimento próprio.
export async function handleNurtureSelfRequest(request, env, { run, putBeat, nowMs = Date.now() } = {}) {
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
  if (String(request.method || "GET").toUpperCase() !== "POST") return json(405, { error: "method_not_allowed" });
  const secret = secretOf(env);
  const minuteText = request.headers.get("x-nurture-minute") || "";
  const minute = /^\d{1,12}$/.test(minuteText) ? Number(minuteText) : NaN, cur = Math.floor(nowMs / 60000);
  if (!secret || !(minute === cur || minute === cur - 1) || !(await sameText(request.headers.get("x-nurture-token") || "", await nurtureMinuteToken(secret, minute)))) return json(401, { error: "unauthorized" });
  const beat = { at: new Date(nowMs).toISOString(), source: "self", tasks: {} };
  try {
    const out = await run();
    beat.tasks.nurture = out?.ok !== false ? "ok" : "fail:" + String(out?.reason || "unknown").slice(0, 120);
    // Consumo medido de subrequisições externas (limite 50 no Workers Free) e leads adiados para a próxima execução.
    beat.nurture = { checked: Number(out?.checked) || 0, sent: Number(out?.sent) || 0, held: Number(out?.held) || 0, subrequests: Number(out?.subrequests) || 0, deferred: Number(out?.deferred) || 0 };
  } catch (error) {
    beat.tasks.nurture = "fail:" + String(error instanceof Error ? error.message : error).replace(/postgres(ql)?:\/\/\S+/g, "[db]").slice(0, 120);
  }
  try { await putBeat?.(env.ZEVANORY_PRIVATE_ARTIFACTS, NURTURE_BEAT_KEY, beat); } catch {}
  return json(beat.tasks.nurture === "ok" ? 200 : 500, beat);
}
