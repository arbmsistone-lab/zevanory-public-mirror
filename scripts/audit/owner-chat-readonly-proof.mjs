// Prova somente leitura da comunicação autenticada do Epaminondas em produção.
// Lê, numa transação READ ONLY, as sessões e as mensagens de uma janela de tempo e imprime SÓ metadados:
// horários, remetente, tipo, tamanho, intenção da pergunta e o modelo da resposta. Nunca imprime o texto,
// o hash do token nem qualquer segredo (o repositório e os logs são públicos). Nunca grava.
// Saída: 0 PASS, 1 FAIL (há pergunta do dono sem resposta), 2 NAO_COMPROVADO (sem leitura ou sem conversa).
import { intentOf } from "../../worker/owner-chat.mjs";

export const REPLY_TEMPLATES = Object.freeze([
  ["Situação geral da ZEVANORY", "geral"],
  ["Publicações de hoje", "status"],
  ["Não consegui ver as publicações", "status_indisponivel"],
  ["Vendas aprovadas", "vendas"],
  ["Ainda não entrou nenhuma venda", "vendas"],
  ["Não consegui ler o registro de vendas", "vendas_indisponivel"],
  ["O que está com problema agora", "problemas"],
  ["Está tudo funcionando", "problemas"],
  ["Sou o Epaminondas", "ajuda"],
  ["Ainda não sei responder", "desconhecido"],
  ["Quer mesmo?", "acao"],
]);
export function replyType(body) {
  const b = String(body || "");
  const hit = REPLY_TEMPLATES.find(([p]) => b.startsWith(p));
  return hit ? hit[1] : "outro";
}
const iso = (v) => (v ? new Date(v).toISOString() : null);

// sessions: [{created_at, expires_at, revoked_at}], messages: [{seq, created_at, sender, kind, body}]
export function evaluate(sessions, messages) {
  const msgs = messages.map((m) => ({
    seq: String(m.seq), at: iso(m.created_at), from: m.sender, kind: m.kind, len: String(m.body || "").length,
    ...(m.sender === "owner" ? { intent: intentOf(String(m.body || "")) } : { reply: replyType(m.body) }),
  }));
  const pairs = [];
  msgs.forEach((m, i) => {
    if (m.from !== "owner") return;
    const r = msgs.slice(i + 1).find((x) => x.from === "zevanory" && x.kind !== "venda");
    const next = msgs[i + 1];
    const answered = !!next && next.from === "zevanory" && Number(next.seq) === Number(m.seq) + 1;
    pairs.push({ seq: m.seq, at: m.at, intent: m.intent, answered, reply: answered ? next.reply : r?.reply ?? null,
      latency_ms: answered ? Date.parse(next.at) - Date.parse(m.at) : null });
  });
  const sess = sessions.map((s) => ({ created_at: iso(s.created_at), expires_at: iso(s.expires_at), revoked_at: iso(s.revoked_at),
    ttl_h: s.expires_at && s.created_at ? Math.round((Date.parse(s.expires_at) - Date.parse(s.created_at)) / 36e5 * 10) / 10 : null }));
  const authSessions = sess.filter((s) => s.ttl_h !== null && s.ttl_h >= 11.9 && s.ttl_h <= 12.1);
  let verdict = "PASS";
  if (!pairs.length || !authSessions.length) verdict = "NAO_COMPROVADO";
  else if (pairs.some((p) => !p.answered)) verdict = "FAIL";
  return { verdict, sessions: sess, auth_sessions: authSessions.length, pairs, messages: msgs.length };
}

async function main() {
  const since = process.env.PROOF_SINCE || "";
  if (!Number.isFinite(Date.parse(since))) { console.log("OWNER_CHAT_PROOF: NAO_COMPROVADO since_invalid"); return 2; }
  if (!process.env.DATABASE_URL) { console.log("OWNER_CHAT_PROOF: NAO_COMPROVADO database_url_absent"); return 2; }
  const { default: pg } = await import("pg");
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: true } });
  try {
    await db.connect();
    await db.query("begin transaction read only");
    await db.query("set local statement_timeout = 10000");
    const s = await db.query("select created_at, expires_at, revoked_at from zevanory_owner_chat_sessions where created_at >= $1::timestamptz order by created_at", [since]);
    const m = await db.query("select seq, created_at, sender, kind, body from zevanory_owner_chat_messages where created_at >= $1::timestamptz order by seq", [since]);
    const ai = await db.query("select day::text as day, n from zevanory_owner_chat_ai_usage where day >= ($1::timestamptz at time zone 'America/Sao_Paulo')::date order by day", [since]);
    await db.query("rollback");
    const out = evaluate(s.rows, m.rows);
    console.log("OWNER_CHAT_PROOF_DETAIL " + JSON.stringify({ since, ...out, ai_usage: ai.rows }));
    console.log(`OWNER_CHAT_PROOF: ${out.verdict} sessions=${out.sessions.length} auth_sessions=${out.auth_sessions} owner_questions=${out.pairs.length} answered=${out.pairs.filter((p) => p.answered).length}`);
    return out.verdict === "PASS" ? 0 : out.verdict === "FAIL" ? 1 : 2;
  } catch (e) {
    console.log("OWNER_CHAT_PROOF: NAO_COMPROVADO read_failed:" + String(e?.code || e?.name || "erro").replace(/[^A-Za-z0-9_]/g, "").slice(0, 40));
    return 2;
  } finally { await db.end().catch(() => {}); }
}
if (import.meta.url === `file://${process.argv[1]}`) process.exitCode = await main();
