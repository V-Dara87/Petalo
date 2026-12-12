import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeMotionBlur,
  getMotionBlurSampleTimes,
  getRunningMeanAlpha,
  poseSignature,
  buildBlurSamples,
} from './motionBlur.js';

test('normalizeMotionBlur: off unless explicitly enabled', () => {
  assert.equal(normalizeMotionBlur(null), null);
  assert.equal(normalizeMotionBlur({}), null);
  assert.equal(normalizeMotionBlur({ enabled: false }), null);
  assert.equal(normalizeMotionBlur({ enabled: true, samples: NaN }), null);
});

test('normalizeMotionBlur: defaults and clamping', () => {
  assert.deepEqual(normalizeMotionBlur({ enabled: true }), { samples: 8, shutterAngle: 180 });
  assert.deepEqual(normalizeMotionBlur({ enabled: true, samples: 1, shutterAngle: 0 }), { samples: 2, shutterAngle: 1 });
  assert.deepEqual(normalizeMotionBlur({ enabled: true, samples: 999, shutterAngle: 9999 }), { samples: 32, shutterAngle: 720 });
  assert.equal(normalizeMotionBlur({ enabled: true, samples: '12.4' }).samples, 12);
});

test('sample times: centred on the frame, equal spacing, within the exposure', () => {
  const fps = 30;
  const times = getMotionBlurSampleTimes(1, fps, 180, 4);
  assert.equal(times.length, 4);
  const exposure = (1 / fps) * 0.5;
  // symmetric about the frame time
  const mean = times.reduce((a, b) => a + b, 0) / times.length;
  assert.ok(Math.abs(mean - 1) < 1e-12);
  // all inside [t - exposure/2, t + exposure/2]
  for (const t of times) assert.ok(t >= 1 - exposure / 2 && t <= 1 + exposure / 2);
  // equal spacing = exposure / samples
  for (let i = 1; i < times.length; i += 1) {
    assert.ok(Math.abs(times[i] - times[i - 1] - exposure / 4) < 1e-12);
  }
});

test('sample times: 360 degrees spans a whole frame', () => {
  const times = getMotionBlurSampleTimes(0, 24, 360, 2);
  assert.ok(Math.abs(times[1] - times[0] - 1 / 48) < 1e-12);
});

test('running mean alpha reproduces the exact average', () => {
  const values = [10, 20, 60, 30];
  let acc = 0;
  values.forEach((v, i) => {
    const a = getRunningMeanAlpha(i);
    acc = v * a + acc * (1 - a); // what source-over with globalAlpha does
  });
  assert.ok(Math.abs(acc - 30) < 1e-12);
});

const item = (transform, extra = {}) => ({ entity: { id: 'e1' }, localTime: 2, transform, ...extra });

test('poseSignature ignores non-pose fields and tiny float noise', () => {
  const a = poseSignature(item({ x: 10, y: 5, speed: 1 }));
  const b = poseSignature(item({ x: 10.00000001, y: 5, speed: 9 }));
  assert.equal(a, b);
  assert.notEqual(a, poseSignature(item({ x: 11, y: 5 })));
});

test('poseSignature covers 3D projection data', () => {
  const base = { screenX: 1, screenY: 2, scaleX: 1, scaleY: 1, rotationZ: 0 };
  const a = poseSignature(item({}, { projectedTransform: { ...base, quad: [[0, 0], [1, 0], [1, 1], [0, 1]] } }));
  const b = poseSignature(item({}, { projectedTransform: { ...base, quad: [[0, 0], [2, 0], [1, 1], [0, 1]] } }));
  assert.notEqual(a, b);
  const c = poseSignature(item({}, { projectedTransform: { ...base, camMatrix: new Float32Array([1, 0, 0, 1]) } }));
  const d = poseSignature(item({}, { projectedTransform: { ...base, camMatrix: new Float32Array([1, 0, 0, 2]) } }));
  assert.notEqual(c, d);
});

test('buildBlurSamples: null for a static layer', () => {
  const base = item({ x: 5, y: 5 });
  const subs = [item({ x: 5, y: 5 }), item({ x: 5, y: 5 }), item({ x: 5, y: 5 })];
  assert.equal(buildBlurSamples(base, subs), null);
});

test('buildBlurSamples: moving layer keeps content timing, takes sampled pose', () => {
  const base = item({ x: 10 }, { transitionState: null });
  const samples = [item({ x: 8 }, { localTime: 99 }), item({ x: 10 }), item({ x: 12 })];
  const subs = buildBlurSamples(base, samples);
  assert.equal(subs.length, 3);
  assert.deepEqual(subs.map((s) => s.transform.x), [8, 10, 12]);
  assert.ok(subs.every((s) => s.localTime === 2), 'localTime comes from the frame item');
});

test('buildBlurSamples: missing sample falls back to the frame item', () => {
  const base = item({ x: 10 });
  const subs = buildBlurSamples(base, [undefined, item({ x: 14 })]);
  assert.equal(subs[0], base);
  assert.equal(subs[1].transform.x, 14);
});

test('buildBlurSamples: needs at least two samples', () => {
  assert.equal(buildBlurSamples(item({ x: 1 }), [item({ x: 2 })]), null);
  assert.equal(buildBlurSamples(item({ x: 1 }), null), null);
});