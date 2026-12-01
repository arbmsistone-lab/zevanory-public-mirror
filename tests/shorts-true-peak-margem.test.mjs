import test from "node:test";
import assert from "node:assert/strict";
import { mixGraph, loudnormSecondPass, MIX_TRUE_PEAK_ALVO, TRUE_PEAK_CRITERIO, qcFailureMessage } from "../scripts/shorts-v2/render.mjs";
import { quality } from "../scripts/shorts-v2/core.mjs";
import { readTextNormalized } from "./helpers/text.mjs";

test("margem do pico: o mix mira -2,0 dBTP, 1 dB abaixo do critério -1,0 medido no MP4 final", () => {
  assert.equal(TRUE_PEAK_CRITERIO, -1.0);
  assert.ok(MIX_TRUE_PEAK_ALVO <= TRUE_PEAK_CRITERIO - 1.0);
  assert.match(mixGraph(30), /loudnorm=I=-14:TP=-2:LRA=7\[mix\]$/);
  assert.match(loudnormSecondPass({ input_i: -17, input_tp: -3, input_lra: 5, input_thresh: -27, target_offset: 0.4 }, { TP: MIX_TRUE_PEAK_ALVO }), /^loudnorm=I=-14:TP=-2:/);
  const v3 = readTextNormalized(new URL("../scripts/shorts-v3/render.mjs", import.meta.url));
  assert.match(v3, /normalizeTwoPass\(base\+'-mix-pass1\.wav',base\+'-mix\.wav',\{TP:MIX_TRUE_PEAK_ALVO\}\)/);
});

test("critério inalterado: -0,90 dBTP no MP4 reprova; -1,0 passa", () => {
  const base = { ppm: 160, internalSilence: .2, clipping: false, voiceLufs: -16, duration: 30, videoDuration: 30, videoFrames: 900, musicDetected: true, duckingDb: 12, musicBedLufs: -23, voiceMusicDb: 18, mixLufs: -14 };
  const r1 = quality({ ...base, truePeak: -0.9 });
  assert.ok(r1.reasons.includes("true_peak"));
  assert.match(qcFailureMessage({ reasons: ["true_peak"], metrics: { truePeak: -0.9 } }), /true_peak \(truePeak=-0\.90\)/);
  assert.ok(!quality({ ...base, truePeak: -1.0 }).reasons.includes("true_peak"));
});
