// S4 v1: backup cifrado pelo mecanismo P20 (AES-256-GCM, envelope zevanory-backup-enc/v1, chave P20_BACKUP_KEYS do
// Environment producao-critica), feito no prod-02 por leitura READ ONLY / REPEATABLE READ (um snapshot), sem gravar nada.
// Conteúdo: o schema isolado zevanory_restore_preservado inteiro (zpc_records, owner_chat_messages_db2, estágio, lote e
// razão, se existirem) e o recorte das tabelas vivas que o S4 toca (agent_runs desde 24/11, owner_chat_messages inteira,
// funnel_daily e funnel_visitors dos dias 24 e 25/11, owner_chat_seq, vigia_state).
// Etapas: "antes" (depois do estágio, antes de aplicar: ponto de restauração) e "depois" (depois de aplicar).
// Saída: archive.enc (envelope) e manifest.json (só metadados: contagens por tabela, SHA-256 do texto claro e do
// envelope, kid). O texto claro nunca é gravado em disco nem impresso. Confere a abertura do envelope antes de terminar.
import { createHash } from "node:crypto";
import fs from "node:fs";
import { openBundleText, parseKeyring, sealBundleText } from "../../p20/backup-envelope.mjs";

export const RECORTE = Object.freeze([
  ["public.agent_runs", "SELECT to_jsonb(z)::text AS l FROM public.agent_runs z WHERE z.created_at >= '2026-11-24T00:00:00Z' ORDER BY z.run_id::text COLLATE \"C\""],
  ["public.zevanory_owner_chat_messages", "SELECT to_jsonb(z)::text AS l FROM public.zevanory_owner_chat_messages z ORDER BY z.id"],
  ["public.zevanory_funnel_daily", "SELECT to_jsonb(z)::text AS l FROM public.zevanory_funnel_daily z WHERE z.day BETWEEN DATE '2026-11-24' AND DATE '2026-11-25' ORDER BY z.day, z.page COLLATE \"C\", z.metric COLLATE \"C\""],
  ["public.zevanory_funnel_visitors", "SELECT to_jsonb(z)::text AS l FROM public.zevanory_funnel_visitors z WHERE z.day BETWEEN DATE '2026-11-24' AND DATE '2026-11-25' ORDER BY z.day, z.page COLLATE \"C\", z.vhash COLLATE \"C\""],
  ["public.zevanory_owner_chat_seq", "SELECT to_jsonb(z)::text AS l FROM public.zevanory_owner_chat_seq z ORDER BY z.k"],
  ["public.zevanory_vigia_state", "SELECT to_jsonb(z)::text AS l FROM public.zevanory_vigia_state z ORDER BY to_jsonb(z)::text COLLATE \"C\""],
]);
const sha = (s) => createHash("sha256").update(s).digest("hex");

export async function gerarBackupS4(db, { etapa, keyringText, agora = new Date() }) {
  if (!["antes", "depois"].includes(etapa)) throw new Error("S4_BACKUP_ETAPA_INVALIDA");
  const ring = parseKeyring(keyringText);
  if (!ring.size) throw new Error("S4_BACKUP_SEM_CHAVE_P20");
  const [kid, chave] = [...ring.entries()][0];
  await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  try {
    await db.query("SET LOCAL statement_timeout = '120s'; SET LOCAL TimeZone = 'UTC'");
    const snap = (await db.query("SELECT pg_current_snapshot()::text AS s, current_setting('server_version_num') AS v, now() AS t")).rows[0];
    const pres = (await db.query("SELECT tablename FROM pg_tables WHERE schemaname = 'zevanory_restore_preservado' ORDER BY tablename COLLATE \"C\"")).rows.map((r) => r.tablename);
    const consultas = [...RECORTE, ...pres.map((t) => [`zevanory_restore_preservado.${t}`,
      `SELECT to_jsonb(z)::text AS l FROM zevanory_restore_preservado.${JSON.stringify(t)} z ORDER BY to_jsonb(z)::text COLLATE "C"`])];
    const tabelas = {}, manifesto = {};
    for (const [nome, q] of consultas) {
      const ls = (await db.query(q)).rows.map((r) => r.l);
      tabelas[nome] = ls;
      manifesto[nome] = { n: ls.length, linhas_sha: sha(ls.join("\n")) };
    }
    await db.query("COMMIT");
    const claro = JSON.stringify({ formato: "zevanory-s4-backup/v1", etapa, snapshot: snap.s, server_version_num: Number(snap.v), lido_em: snap.t, tabelas });
    const ctx = { day: agora.toISOString().slice(0, 10), part: 0, bundleKey: `s4-${etapa}` };
    const env = sealBundleText(claro, ctx, chave);
    const aberto = openBundleText(env, ctx, ring);
    if (!aberto.encrypted || sha(aberto.text) !== sha(claro)) throw new Error("S4_BACKUP_CONFERENCIA_FALHOU");
    return { envelope: env, manifest: { formato: "zevanory-s4-backup-manifest/v1", etapa, aad: ctx, kid, snapshot: snap.s,
      server_version_num: Number(snap.v), lido_em: snap.t, texto_claro_sha256: sha(claro), texto_claro_bytes: Buffer.byteLength(claro),
      envelope_sha256: sha(env), tabelas: manifesto, abertura_conferida: true } };
  } catch (e) { await db.query("ROLLBACK").catch(() => {}); throw e; }
}
// CLI (workflow s4-backup-p20): DATABASE_URL, P20_BACKUP_KEYS, S4_ETAPA; grava archive.enc e manifest.json em ./s4-backup-out
if (import.meta.url === `file://${process.argv[1]}`) {
  const { default: pg } = await import("pg");
  const local = process.env.S4_BACKUP_LOCAL === "1";
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ...(local ? {} : { ssl: { rejectUnauthorized: true } }) });
  try {
    await db.connect();
    const r = await gerarBackupS4(db, { etapa: process.env.S4_ETAPA, keyringText: process.env.P20_BACKUP_KEYS });
    fs.mkdirSync("s4-backup-out", { recursive: true });
    fs.writeFileSync("s4-backup-out/archive.enc", r.envelope);
    fs.writeFileSync("s4-backup-out/manifest.json", JSON.stringify(r.manifest, null, 1) + "\n");
    console.log(JSON.stringify(r.manifest, null, 1));
  } catch (e) { console.error("S4_BACKUP_FALHOU " + String(e?.code || e?.message || e).replace(/postgres(ql)?:\/\/\S+/g, "<url>")); process.exitCode = 1; }
  finally { await db.end().catch(() => {}); }
}
