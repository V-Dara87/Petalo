import test from 'node:test';
import assert from 'node:assert/strict';
import {
  COLOUR_PRESETS, VIDEO_EFFECTS_FIELDS, createVideoEffectsComponent, parseHexColour, resolveTransitionSideEffects, resolveVideoEffects,
} from './videoEffects.js';
import { addFillerCuts, computeAudibleAndSilentSegments } from '../services/silenceDetector.js';

test('a new component changes nothing, so it costs nothing', () => {
  assert.equal(resolveVideoEffects([createVideoEffectsComponent()]), null);
  assert.equal(resolveVideoEffects([{ type: 'Transform' }]), null);
  assert.equal(resolveVideoEffects([createVideoEffectsComponent({ exposure: 1, enabled: false })]), null);
});

test('values are clamped and bad ones fall back', () => {
  const fx = resolveVideoEffects([createVideoEffectsComponent({ exposure: 99, contrast: 'x', chromaEnabled: true })]);
  assert.equal(fx.exposure, 2);
  assert.equal(fx.contrast, 0);
  assert.equal(fx.chromaEnabled, true);
});

test('presets set every colour field and leave the green screen alone', () => {
  const colour = VIDEO_EFFECTS_FIELDS.slice(0, 7).map((f) => f.name).sort();
  for (const p of COLOUR_PRESETS) assert.deepEqual(Object.keys(p.values).sort(), colour);
});

test('hex colours', () => {
  assert.deepEqual(parseHexColour('#fff'), [1, 1, 1]);
  assert.deepEqual(parseHexColour('00ff00'), [0, 1, 0]);
  assert.equal(parseHexColour('nope')[0], 0);
});

test('a transition side reads its keyframes at the blend time', () => {
  const entity = {
    startTime: 0, duration: 10, components: [createVideoEffectsComponent()],
    keyframes: { VideoEffects: { exposure: [{ id: 'a', time: 0, value: 0 }, { id: 'b', time: 10, value: 1 }] } },
  };
  const fx = resolveTransitionSideEffects({ entity: { startTime: 4, duration: 2 }, progress: 0.5 }, { entity });
  assert.ok(Math.abs(fx.exposure - 0.5) < 1e-6);
  assert.equal(resolveTransitionSideEffects({ entity: {}, progress: 0 }, null), null);
});

test('filler cuts join the pause beside them', () => {
  const base = computeAudibleAndSilentSegments([{ start: 2, end: 3 }], 10, { padding: 0.12 });
  assert.equal(addFillerCuts(base, []), base);
  const both = addFillerCuts(base, [{ start: 3, end: 3.5 }, { start: 7, end: 7.5 }], { padding: 0.12 });
  assert.deepEqual(both.cutSegments.map((c) => [c.start, c.end]), [[2.12, 3.5], [7, 7.5]]);
  assert.ok(Math.abs(both.newDuration - 8.12) < 1e-6);
});
