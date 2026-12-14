import test from 'node:test';
import assert from 'node:assert/strict';
import { thumbnailSourceRect, encodeUnderLimit } from './thumbnailFit.js';

test('a 16:9 frame is used whole', () => {
  assert.deepEqual(thumbnailSourceRect(1920, 1080), { sx: 0, sy: 0, sw: 1920, sh: 1080 });
});

test('a portrait frame keeps its middle band', () => {
  const r = thumbnailSourceRect(1080, 1920);
  assert.equal(r.sw, 1080);
  assert.ok(Math.abs(r.sh - 607.5) < 1e-9);
  assert.ok(Math.abs(r.sy - (1920 - 607.5) / 2) < 1e-9);
});

test('a wider frame loses its sides', () => {
  const r = thumbnailSourceRect(2560, 1080);
  assert.equal(r.sh, 1080);
  assert.equal(r.sw, 1920);
  assert.equal(r.sx, 320);
});

test('quality steps down until the file fits', async () => {
  const sizes = { 0.9: 3e6, 0.8: 2.5e6, 0.7: 1.5e6 };
  const res = await encodeUnderLimit(async (q) => ({ size: sizes[q] }), { qualities: [0.9, 0.8, 0.7], maxBytes: 2e6 });
  assert.equal(res.quality, 0.7);
  assert.equal(res.fits, true);
  const never = await encodeUnderLimit(async () => ({ size: 9e9 }), { qualities: [0.9, 0.5], maxBytes: 2e6 });
  assert.equal(never.fits, false);
  assert.equal(never.quality, 0.5);
});
