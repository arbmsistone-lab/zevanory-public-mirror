// P0 cota Neon (01/12/2026): a sondagem de saúde (/api/health e as provas que a leem: /api/continuity,
// /api/control-plane) fazia "select 1" + 2 leituras de catálogo a CADA chamada. Com ≈5 workflows do GitHub chamando
// em minutos aleatórios, o banco nunca ficava 5 min ocioso e não suspendia.
// Com PROVA POSITIVA de vendas próprias fechadas (mesma regra do #949, closedProven), um resultado SAUDÁVEL é
// reaproveitado por até 50 min pelo Cache API do colo (gratuito, sem cota de gravação do KV). Regras:
// * só resultado saudável (banco alcançável E esquema pronto) entra no cache; falha nunca é reaproveitada;
// * vendas abertas, prova ausente ou ilegível => TTL 0 => consulta ao vivo, exatamente como antes;
// * a resposta declara a idade: checks.database_checked_at e database_check_cached;
// * cache ilegível, de outra versão ou do futuro => consulta ao vivo.
export const DB_HEALTH_CACHE_KEY = "https://zevanory-cache.internal/db-health/v1";
export const DB_HEALTH_TTL_ECONOMY_MS = 50 * 60 * 1000;

export async function coalescedDbHealth({ run, economy, cache, now = Date.now() }) {
  const ttl = economy === true ? DB_HEALTH_TTL_ECONOMY_MS : 0;
  if (ttl > 0 && cache) {
    try {
      const hit = await cache.match(new Request(DB_HEALTH_CACHE_KEY));
      if (hit) {
        const v = await hit.json();
        const age = now - Number(v?.at);
        if (v?.v === 1 && v.databaseReachable === true && v.schema?.ready === true && Number.isFinite(age) && age >= 0 && age < ttl)
          return { databaseReachable: true, schema: v.schema, schemaCheckError: false, checkedAt: new Date(Number(v.at)).toISOString(), cached: true };
      }
    } catch {}
  }
  const live = await run();
  const out = { ...live, checkedAt: new Date(now).toISOString(), cached: false };
  if (ttl > 0 && cache && live.databaseReachable === true && live.schema?.ready === true && live.schemaCheckError !== true) {
    try {
      await cache.put(new Request(DB_HEALTH_CACHE_KEY), new Response(JSON.stringify({ v: 1, at: now, databaseReachable: true, schema: live.schema }), { headers: { "content-type": "application/json", "cache-control": `max-age=${Math.floor(ttl / 1000)}` } }));
    } catch {}
  }
  return out;
}
