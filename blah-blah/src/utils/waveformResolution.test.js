import test from 'node:test';
import assert from 'node:assert/strict';
import { waveformWindowFor, bucketsForCard, MAX_WAVEFORM_BUCKETS, WAVEFORM_TILE_BUCKETS } from './waveformResolution.js';

const base = { x: 0, height: 40, startSec: 10, endSec: 310, viewWidth: 1500 };

test('a box within the bucket ceiling asks for its whole span, as before', () => {
  const w = waveformWindowFor({ ...base, width: 8000, viewLeft: 0 });
  assert.deepEqual(w, { startSec: 10, endSec: 310, numPeaks: bucketsForCard(8000, 40), frac0: 0, frac1: 1 });
});

test('a deep-zoomed box asks only for the tiles on screen, at full detail', () => {
  const width = 300 * 2000; // 5 min at 2000 px/s
  const w = waveformWindowFor({ ...base, width, viewLeft: 250000 });
  assert.ok(w.frac0 * width <= 250000 && w.frac1 * width >= 251500, 'covers the viewport');
  assert.ok(w.numPeaks <= 3 * WAVEFORM_TILE_BUCKETS, 'a few tiles, not the whole clip');
  const bucketsPerPx = w.numPeaks / ((w.frac1 - w.frac0) * width);
  assert.ok(bucketsPerPx >= 1, `full detail (got ${bucketsPerPx})`);
  assert.ok(Math.abs(w.startSec - (10 + w.frac0 * 300)) < 1e-9);
  assert.ok(MAX_WAVEFORM_BUCKETS < width);
});

test('zooming within a 2x step and scrolling inside a tile keep the same request', () => {
  const a = waveformWindowFor({ ...base, width: 600000, viewLeft: 250000 });
  const b = waveformWindowFor({ ...base, width: 600000, viewLeft: 250200 });
  assert.deepEqual(a, b);
  // Same point in the audio at a slightly different zoom: same tiles.
  const c = waveformWindowFor({ ...base, width: 610000, viewLeft: 250000 * (610000 / 600000) });
  assert.equal(c.startSec, a.startSec);
  assert.equal(c.numPeaks, a.numPeaks);
});

test('an off-screen deep-zoomed box asks for nothing', () => {
  assert.equal(waveformWindowFor({ ...base, x: 700000, width: 600000, viewLeft: 0 }), null);
});
