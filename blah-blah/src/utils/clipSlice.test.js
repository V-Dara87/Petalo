import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cutClipToSegments, maxExtendLeft, moveClipStart, splitClip } from './clipSlice.js';
import { evaluateField } from '../engine/keyframes.js';

const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-6, `${msg || ''} ${a} != ${b}`);
const media = (type, extra = {}) => ({ type, src: 'a.mp4', speed: 1, mediaOffset: 0, ...extra });
const clip = (extra = {}) => ({
  id: 'v', name: 'Clip', trackId: 't1', startTime: 10, duration: 8, parentId: null,
  components: [{ type: 'Transform', speed: 1 }, media('VideoRenderer')], ...extra,
});
const offset = (e, type = 'VideoRenderer') => e.components.find((c) => c.type === type).mediaOffset;

test('the second half of a sped-up clip continues where the first one stops', () => {
  const fast = clip({ components: [{ type: 'Transform', speed: 2 }, media('VideoRenderer', { speed: 1.5, mediaOffset: 1 })] });
  const [a, b] = splitClip(fast, 3);
  near(offset(a), 1);
  near(offset(b), 1 + 3 * 2 * 1.5);
  near(a.duration + b.duration, 8);
});

test('linked audio without its own speed follows its parent', () => {
  const parent = clip({ components: [{ type: 'Transform', speed: 2 }] });
  const audio = clip({ id: 'a', components: [media('AudioSource')] });
  near(offset(moveClipStart(audio, 2, parent), 'AudioSource'), 4);
});

test('a split does not change the motion of a keyframed clip', () => {
  const list = [{ id: 'k1', time: 0, value: 0, cp1: { x: 0.42, y: 0 }, cp2: { x: 0.58, y: 1 } }, { id: 'k2', time: 6, value: 100 }];
  const e = clip({ keyframes: { Transform: { x: list } } });
  const [a, b] = splitClip(e, 4);
  for (const t of [0, 1.3, 3.9]) near(evaluateField({ ...e, ...a }, 'Transform', 'x', t), evaluateField(e, 'Transform', 'x', t));
  for (const t of [4, 5, 6.5]) near(evaluateField({ ...e, ...b }, 'Transform', 'x', t - 4), evaluateField(e, 'Transform', 'x', t));
  const ids = new Set([...a.keyframes.Transform.x, ...b.keyframes.Transform.x].map((k) => k.id));
  assert.equal(ids.size, 4, 'both halves own their keyframes');
});

test('fades stay on the outer edges, not on the cut', () => {
  const e = clip({ components: [media('AudioSource', { fadeIn: 1, fadeOut: 2 })] });
  const [a, b] = splitClip(e, 4);
  assert.deepEqual([a.components[0].fadeIn, a.components[0].fadeOut], [1, 0]);
  assert.deepEqual([b.components[0].fadeIn, b.components[0].fadeOut], [0, 2]);
});

test('subtitles stay on the speech when the start is trimmed or extended', () => {
  const track = { type: 'SubtitleTrack', phrases: [
    { id: 'p1', text: 'a', startTime: 0, endTime: 1 },
    { id: 'p2', text: 'b', startTime: 3, endTime: 4 },
  ] };
  const e = clip({ components: [track] });
  assert.deepEqual(moveClipStart(e, 2).components[0].phrases.map((p) => [p.id, p.startTime]), [['p2', 1]]);
  assert.deepEqual(moveClipStart(e, -2).components[0].phrases.map((p) => p.startTime), [2, 5]);
});

test('a media clip cannot be extended to before its file starts', () => {
  near(maxExtendLeft(clip()), 0);
  near(maxExtendLeft(clip({ components: [{ type: 'Transform', speed: 2 }, media('VideoRenderer', { mediaOffset: 3 })] })), 1.5);
  assert.equal(maxExtendLeft(clip({ components: [{ type: 'TextRenderer' }] })), Infinity);
});

test('cutting silence keeps video, sound and later clips in sync', () => {
  const video = clip();
  const audio = clip({ id: 'a', trackId: 't2', parentId: 'v', components: [media('AudioSource', { fadeIn: 0.5, fadeOut: 0.5 })] });
  const later = clip({ id: 'z', startTime: 18 });
  const elsewhere = clip({ id: 'y', trackId: 't9', startTime: 18 });
  const next = cutClipToSegments([video, audio, later, elsewhere], 'v', [{ start: 1, duration: 2 }, { start: 5, duration: 3 }]);
  const pieces = (track) => next.filter((e) => e.trackId === track).sort((x, y) => x.startTime - y.startTime);
  assert.deepEqual(pieces('t2').map((e) => [e.startTime, e.duration, offset(e, 'AudioSource')]), [[10, 2, 1], [12, 3, 5]]);
  assert.deepEqual(pieces('t1').map((e) => [e.startTime, e.duration]), [[10, 2], [12, 3], [15, 8]]);
  assert.deepEqual(pieces('t2').map((e) => e.components[0].fadeOut), [0, 0.5]);
  assert.deepEqual(pieces('t2').map((e) => e.parentId), pieces('t1').slice(0, 2).map((e) => e.id));
  assert.equal(next.find((e) => e.id === 'y').startTime, 18);
});

test('a short child keeps its own time instead of filling every piece', () => {
  const video = clip();
  const note = clip({ id: 'n', trackId: 't3', parentId: 'v', startTime: 16, duration: 1, components: [{ type: 'TextRenderer' }] });
  const next = cutClipToSegments([video, note], 'v', [{ start: 0, duration: 2 }, { start: 5, duration: 3 }]);
  assert.deepEqual(next.filter((e) => e.trackId === 't3').map((e) => [e.id, e.startTime, e.duration]), [['n', 13, 1]]);
});

test('a fully silent clip is removed and the rest closes up', () => {
  const next = cutClipToSegments([clip(), clip({ id: 'z', startTime: 18 })], 'v', []);
  assert.deepEqual(next.map((e) => [e.id, e.startTime]), [['z', 10]]);
});
