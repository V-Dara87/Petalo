import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clipFadeOf,
  fadeGainAt,
  duckingOf,
  mergeDuckWindows,
  duckGainAt,
  envelopePoints,
  fadeBreakpoints,
} from './audioEnvelope.js';

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

test('fade in and out are linear from the clip edges', () => {
  const fade = clipFadeOf({ startTime: 10, duration: 10 }, { fadeIn: 2, fadeOut: 4 });
  near(fadeGainAt(fade, 10), 0);
  near(fadeGainAt(fade, 11), 0.5);
  near(fadeGainAt(fade, 15), 1);
  near(fadeGainAt(fade, 18), 0.5);
  near(fadeGainAt(fade, 20), 0);
});

test('fades longer than the clip are scaled to fit', () => {
  const fade = clipFadeOf({ startTime: 0, duration: 2 }, { fadeIn: 3, fadeOut: 1 });
  near(fade.fadeIn, 1.5);
  near(fade.fadeOut, 0.5);
  assert.equal(clipFadeOf({ startTime: 0, duration: 2 }, { fadeIn: 0 }), null);
});

test('ducking ramps down before speech, holds, and comes back after', () => {
  const duck = duckingOf({ id: 'bgm', ducking: { by: ['voice'], amountDb: -20, attack: 1, release: 2 } });
  near(duck.level, 0.1);
  const windows = mergeDuckWindows([{ start: 10, end: 20 }], duck);
  near(duckGainAt(duck, windows, 8), 1);
  near(duckGainAt(duck, windows, 9.5), 0.55);
  near(duckGainAt(duck, windows, 15), 0.1);
  near(duckGainAt(duck, windows, 21), 0.55);
  near(duckGainAt(duck, windows, 23), 1);
});

test('short pauses between lines keep the music down', () => {
  const duck = duckingOf({ id: 'bgm', ducking: { by: ['voice'], attack: 0.25, release: 0.6 } });
  assert.deepEqual(mergeDuckWindows([{ start: 5, end: 6 }, { start: 0, end: 4 }, { start: 4.5, end: 5 }], duck), [{ start: 0, end: 6 }]);
  assert.equal(mergeDuckWindows([{ start: 0, end: 1 }, { start: 3, end: 4 }], duck).length, 2);
});

test('ducking needs a source track other than itself', () => {
  assert.equal(duckingOf({ id: 'a', ducking: { by: ['a'] } }), null);
  assert.equal(duckingOf({ id: 'a', ducking: { by: ['b'], enabled: false } }), null);
  assert.equal(duckingOf({ id: 'a' }), null);
});

test('envelope points are exact for a fade and follow the curve where fade and duck overlap', () => {
  const fade = clipFadeOf({ startTime: 0, duration: 10 }, { fadeIn: 2 });
  const pts = envelopePoints((t) => fadeGainAt(fade, t), fadeBreakpoints(fade), 0, 10);
  assert.deepEqual(pts, [[0, 0], [2, 1], [10, 1]]);

  const duck = duckingOf({ id: 'b', ducking: { by: ['v'], amountDb: -20, attack: 2, release: 0 } });
  const windows = [{ start: 2, end: 10 }];
  const g = (t) => fadeGainAt(fade, t) * duckGainAt(duck, windows, t);
  const curve = envelopePoints(g, [...fadeBreakpoints(fade), 0, 2], 0, 10);
  assert.ok(curve.length > 3, 'the overlapping ramps are refined');
  for (let i = 1; i < curve.length; i++) {
    const [t0, g0] = curve[i - 1];
    const [t1, g1] = curve[i];
    near((g0 + g1) / 2, g((t0 + t1) / 2), 0.006);
  }
});
