// Sonda (sem rede): executa o handler `scheduled` REAL do Worker (compat) com o cron horário e registra se o
// dreno do outbox foi despachado via SELF, com token aceito pelo próprio endpoint, antes de qualquer outra rede.
// Rodar com o carregador local: node --import ./tests/t4_sim/register.mjs tests/helpers/support-drain-scheduled-probe.mjs
const events = [];
globalThis.fetch = async (u) => { events.push("net"); return new Response("{}", { status: 503 }); };
const { default: worker } = await import("../../worker/cloudflare-worker.compat.mjs");
const fwd = await import("../../worker/support-email-forward.mjs");
const atendimento = await import("../../worker/atendimento-drain-dispatch.mjs");
const nurture = await import("../../worker/nurture-dispatch.mjs");
const nonces = new Set();
// PostgreSQL falso mínimo: só o consumo de nonce do dreno (o resto devolve vazio; sem destino o dreno fica "unconfigured").
const sqlFactory = () => ({ async query(text, params = []) { if (text.includes("/*support:nonce_consume*/") || text.includes("/*atendimento:drain_nonce*/")) { if (nonces.has(params[0])) return []; nonces.add(params[0]); return [{ nonce: params[0] }]; } return []; } });
const env = {
  LEAD_PRIVACY_SECRET: "privacidade-sintetica-de-teste-0123456789abcdef",
  SELF: {
    async fetch(request) {
      const path = new URL(request.url).pathname;
      // O próprio endpoint valida o token (sem banco/destino configurado o dreno responde "unconfigured").
      // Nutrição (SELF): o próprio endpoint valida o token; a execução é substituída por um resultado sintético.
      const res = path === nurture.NURTURE_SELF_PATH
        ? await nurture.handleNurtureSelfRequest(request, env, { run: async () => ({ ok: true, checked: 0, sent: 0, held: 0 }) })
        : path === atendimento.ATENDIMENTO_DRAIN_PATH
        ? await atendimento.handleAtendimentoDrainRequest(request, { ...env, DATABASE_URL: "postgres://fake" }, { sqlFactory })
        : process.argv[3] === "overdue"
          ? (await fwd.handleSupportDrainRequest(request, { ...env, DATABASE_URL: "postgres://fake" }, { sqlFactory }), Response.json({ ok: true, checked: 0, done: 0, pending: 1, dead: 0, backlog: 1, oldest_min: 180, overdue: true }))
          : await fwd.handleSupportDrainRequest(request, { ...env, DATABASE_URL: "postgres://fake" }, { sqlFactory });
      events.push(`self:${path}:${res ? res.status : "null"}`);
      return res || new Response("{}", { status: 404 });
    }
  }
};
const timer = setTimeout(() => { console.log("PROBE_RESULT " + JSON.stringify({ events, timeout: true })); process.exit(0); }, 60000);
let rejected = null;
try { await worker.scheduled({ cron: process.argv[2] || "0 * * * *", scheduledTime: Date.now() }, env, { waitUntil() {} }); } catch (error) { rejected = String(error?.message || error).slice(0, 80); }
clearTimeout(timer);
console.log("PROBE_RESULT " + JSON.stringify({ events, rejected }));
process.exit(0);
