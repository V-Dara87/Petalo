import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  movePhrase,
  resizePhrase,
  splitSubtitleTrack,
  getSubtitleTrack,
  replaceSubtitleTrack,
  MIN_PHRASE_SECONDS,
} from './subtitlePhraseEdit.js';

const ph = (id, startTime, endTime, extra = {}) => ({ id, startTime, endTime, text: id, mode: 'set', ...extra });
const track = (phrases, extra = {}) => ({ type: 'SubtitleTrack', timingMode: 'duration', displayMode: 'set', phrases, ...extra });
const times = (c) => c.phrases.map((p) => [p.startTime, p.endTime]);

test('getSubtitleTrack / replaceSubtitleTrack', () => {
  const t = track([ph('a', 0, 1)]);
  const clip = { components: [{ type: 'Transform' }, t] };
  assert.equal(getSubtitleTrack(clip), t);
  assert.equal(getSubtitleTrack({ components: [] }), null);
  const next = track([]);
  assert.deepEqual(replaceSubtitleTrack(clip.components, next), [{ type: 'Transform' }, next]);
});

test('movePhrase with ripple shifts this phrase and every later one, keeping gaps', () => {
  const c = track([ph('a', 0, 1), ph('b', 1.5, 2.5), ph('c', 4, 5)]);
  const out = movePhrase(c, 'b', 2, { ripple: true, clipDuration: 20 });
  assert.deepEqual(times(out), [[0, 1], [2, 3], [4.5, 5.5]]);
  assert.equal(out.timingMode, 'range', 'dragging must leave duration mode so gaps survive Inspector edits');
});

test('movePhrase with ripple cannot overlap the previous phrase', () => {
  const c = track([ph('a', 0, 1), ph('b', 1.5, 2.5)]);
  const out = movePhrase(c, 'b', 0.2, { ripple: true, clipDuration: 20 });
  assert.deepEqual(times(out), [[0, 1], [1, 2]]);
});

test('movePhrase with ripple cannot push the last phrase past the clip', () => {
  const c = track([ph('a', 0, 1), ph('b', 2, 3)]);
  const out = movePhrase(c, 'a', 5, { ripple: true, clipDuration: 4 });
  assert.deepEqual(times(out), [[1, 2], [3, 4]]);
});

test('movePhrase without ripple moves only that phrase, anywhere inside the clip', () => {
  const c = track([ph('a', 0, 1), ph('b', 2, 3), ph('c', 4, 5)]);
  assert.deepEqual(times(movePhrase(c, 'b', 10, { ripple: false, clipDuration: 20 })), [[0, 1], [4, 5], [10, 11]]);
  assert.deepEqual(times(movePhrase(c, 'b', -10, { ripple: false, clipDuration: 20 })), [[0, 1], [0, 1], [4, 5]]);
});

test('movePhrase returns null when nothing changes, and for an unknown id', () => {
  const c = track([ph('a', 0, 1), ph('b', 2, 3)]);
  assert.equal(movePhrase(c, 'b', 2, { ripple: true, clipDuration: 20 }), null);
  assert.equal(movePhrase(c, 'zzz', 2), null);
});

test('movePhrase shifts word timings and keeps duration in step', () => {
  const c = track([ph('a', 1, 2, { duration: 1, words: [{ word: 'x', start: 1, end: 1.5 }] })]);
  const out = movePhrase(c, 'a', 3, { ripple: false, clipDuration: 20 });
  assert.deepEqual(times(out), [[3, 4]]);
  assert.equal(out.phrases[0].duration, 1);
  assert.deepEqual(out.phrases[0].words, [{ word: 'x', start: 3, end: 3.5 }]);
});

test('resizePhrase left trim changes only that phrase and respects the previous phrase', () => {
  const c = track([ph('a', 0, 1), ph('b', 2, 3), ph('c', 4, 5)]);
  assert.deepEqual(times(resizePhrase(c, 'b', 'left', 2.5)), [[0, 1], [2.5, 3], [4, 5]]);
  assert.deepEqual(times(resizePhrase(c, 'b', 'left', -5)), [[0, 1], [1, 3], [4, 5]]);
  const tooFar = resizePhrase(c, 'b', 'left', 10);
  assert.equal(tooFar.phrases[1].startTime, 3 - MIN_PHRASE_SECONDS);
});

test('resizePhrase right trim with ripple shifts later phrases by the same delta', () => {
  const c = track([ph('a', 0, 1), ph('b', 2, 3), ph('c', 4, 5)]);
  assert.deepEqual(times(resizePhrase(c, 'a', 'right', 1.5, { ripple: true, clipDuration: 20 })), [[0, 1.5], [2.5, 3.5], [4.5, 5.5]]);
  assert.deepEqual(times(resizePhrase(c, 'a', 'right', 0.5, { ripple: true, clipDuration: 20 })), [[0, 0.5], [1.5, 2.5], [3.5, 4.5]]);
});

test('resizePhrase right trim without ripple stops at the next phrase', () => {
  const c = track([ph('a', 0, 1), ph('b', 2, 3)]);
  assert.deepEqual(times(resizePhrase(c, 'a', 'right', 9, { ripple: false, clipDuration: 20 })), [[0, 2], [2, 3]]);
});

test('resizePhrase right trim with ripple cannot push the tail past the clip', () => {
  const c = track([ph('a', 0, 1), ph('b', 2, 3)]);
  assert.deepEqual(times(resizePhrase(c, 'a', 'right', 9, { ripple: true, clipDuration: 4 })), [[0, 2], [3, 4]]);
});

test('resizePhrase never collapses a phrase below the minimum', () => {
  const c = track([ph('a', 0, 1)]);
  const out = resizePhrase(c, 'a', 'right', 0, { ripple: true, clipDuration: 20 });
  assert.equal(out.phrases[0].endTime, MIN_PHRASE_SECONDS);
});

test('splitSubtitleTrack: first half keeps early phrases, second half is re-based to 0', () => {
  const c = track([ph('a', 0, 1), ph('b', 2, 3), ph('c', 4, 5)]);
  const [l, r] = splitSubtitleTrack(c, 3);
  assert.deepEqual(l.phrases.map((p) => p.id), ['a', 'b']);
  assert.deepEqual(r.phrases.map((p) => p.id), ['c']);
  assert.deepEqual(times(r), [[1, 2]]);
});

test('splitSubtitleTrack: a phrase straddling the cut is clamped onto both sides', () => {
  const c = track([ph('a', 1, 4, { words: [
    { word: 'one', start: 1, end: 2 },
    { word: 'two', start: 2, end: 3 },
    { word: 'three', start: 3, end: 4 },
  ] })]);
  const [l, r] = splitSubtitleTrack(c, 2.5);
  assert.deepEqual(times(l), [[1, 2.5]]);
  assert.deepEqual(times(r), [[0, 1.5]]);
  assert.notEqual(l.phrases[0].id, r.phrases[0].id, 'ids stay unique across the two clips');
  // A word that straddles the cut goes to the side holding most of it (midpoint rule).
  assert.deepEqual(l.phrases[0].words.map((w) => w.word), ['one']);
  assert.deepEqual(r.phrases[0].words, [
    { word: 'two', start: 0, end: 0.5 },
    { word: 'three', start: 0.5, end: 1.5 },
  ]);
});

test('splitSubtitleTrack drops slivers shorter than the minimum', () => {
  const c = track([ph('a', 0, 3.05)]);
  const [l, r] = splitSubtitleTrack(c, 3);
  assert.equal(l.phrases.length, 1);
  assert.equal(r.phrases.length, 0);
});