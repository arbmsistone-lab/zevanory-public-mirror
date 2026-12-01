import test from "node:test";
import assert from "node:assert/strict";
import { readTextNormalized } from "./helpers/text.mjs";
import { evaluate, replyType } from "../scripts/audit/owner-chat-readonly-proof.mjs";

const t0 = Date.parse("2026-11-29T23:24:00Z");
const at = (s) => new Date(t0 + s * 1000).toISOString();
const session = { created_at: at(-60), expires_at: at(-60 + 43200), revoked_at: null };

test("pergunta do dono respondida em seguida, com sessão de 12 h: PASS e nada de texto na saída", () => {
  const out = evaluate([session], [
    { seq: 10, created_at: at(0), sender: "owner", kind: "chat", body: "segredo-que-nao-pode-vazar status" },
    { seq: 11, created_at: at(1.2), sender: "zevanory", kind: "chat", body: "Publicações de hoje (2026-11-29):\n• blog: publicado" },
  ]);
  assert.equal(out.verdict, "PASS");
  assert.equal(out.pairs[0].intent, "status");
  assert.equal(out.pairs[0].reply, "status");
  assert.equal(out.pairs[0].latency_ms, 1200);
  assert.equal(JSON.stringify(out).includes("segredo"), false);
});

test("pergunta sem resposta logo depois: FAIL", () => {
  const out = evaluate([session], [
    { seq: 10, created_at: at(0), sender: "owner", kind: "chat", body: "vendas" },
    { seq: 12, created_at: at(5), sender: "zevanory", kind: "sistema", body: "x" },
  ]);
  assert.equal(out.verdict, "FAIL");
});

test("sem sessão de 12 h ou sem conversa: NAO_COMPROVADO", () => {
  assert.equal(evaluate([], [{ seq: 1, created_at: at(0), sender: "owner", kind: "chat", body: "oi" }, { seq: 2, created_at: at(1), sender: "zevanory", kind: "chat", body: "Ainda não sei responder" }]).verdict, "NAO_COMPROVADO");
  assert.equal(evaluate([session], []).verdict, "NAO_COMPROVADO");
  const ticket = { created_at: at(0), expires_at: at(600), revoked_at: at(0) };
  assert.equal(evaluate([ticket], [{ seq: 1, created_at: at(0), sender: "owner", kind: "chat", body: "oi" }, { seq: 2, created_at: at(1), sender: "zevanory", kind: "chat", body: "Sou o Epaminondas" }]).verdict, "NAO_COMPROVADO");
});

test("modelos de resposta reconhecidos", () => {
  assert.equal(replyType("Ainda não entrou nenhuma venda pela Hotmart."), "vendas");
  assert.equal(replyType("Está tudo funcionando no que eu acompanho"), "problemas");
  assert.equal(replyType("Ainda não sei responder isso"), "desconhecido");
  assert.equal(replyType("qualquer"), "outro");
});

test("o script só lê: transação READ ONLY, rollback e nenhum comando de escrita", () => {
  const src = readTextNormalized(new URL("../scripts/audit/owner-chat-readonly-proof.mjs", import.meta.url));
  assert.match(src, /begin transaction read only/);
  assert.match(src, /"rollback"/);
  assert.equal(/\b(insert|update|delete|drop|alter|truncate|create)\s+(into|table|from|zevanory)/i.test(src.replace(/\/\/.*$/gm, "")), false);
  assert.equal(/token_sha256|panel_end_marker/.test(src), false);
});
