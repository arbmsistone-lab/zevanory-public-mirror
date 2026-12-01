import test from "node:test";
import assert from "node:assert/strict";
import { readTextNormalized } from "./helpers/text.mjs";
import { isOnlyZeroDuration, VOICE_TAKES, VOICE_LEAD_S } from "../scripts/shorts-v2/render.mjs";

test("tomada defeituosa = SÓ palavra instantânea; qualquer outro problema reprova na hora", () => {
  assert.equal(VOICE_TAKES, 3); assert.equal(VOICE_LEAD_S, 0.25);
  assert.equal(isOnlyZeroDuration("alignment_invalid duracao_zero@25:9.66-9.66 [duracao_zero=1; palavras=71/71; duracao=27.66]"), true);
  assert.equal(isOnlyZeroDuration("alignment_invalid duracao_zero@0:0.08-0.08 [duracao_zero=2; palavras=71/71; duracao=28.12]"), true);
  for (const m of [
    "alignment_invalid palavra@3 [palavra=1; palavras=70/71; duracao=27]",
    "alignment_invalid duracao_zero@4:1.00-1.00 [duracao_zero=1,sobreposicao=1; palavras=71/71; duracao=27]",
    "alignment_invalid contagem:70/71 [contagem=1; palavras=70/71; duracao=27]",
    "v2_duration_failed", "cta_alignment_failed", "free_tts_timeout",
  ]) assert.equal(isOnlyZeroDuration(m), false, m);
});

test("o render tenta no máximo VOICE_TAKES tomadas, só refaz no defeito de duração zero e mantém o critério", () => {
  const src = readTextNormalized(new URL("../scripts/shorts-v2/render.mjs", import.meta.url));
  assert.match(src, /for\(let take=1;;take\+\+\)\{/);
  assert.match(src, /try\{words=alignedWords\(alignment,plan\.speech,voiceDuration\);break;\}/);
  assert.match(src, /if\(take<VOICE_TAKES&&isOnlyZeroDuration\(m\)\)\{note\('warn',`TTS_NOVA_TOMADA/);
  assert.match(src, /continue;\}throw e;\}/);
  // o critério de duração > 0 não é relaxado no v2 (nenhuma tolerância passada ao verificador)
  assert.doesNotMatch(src, /alignedWords\(alignment,plan\.speech,voiceDuration,\{toleraDuracaoZero/);
});
