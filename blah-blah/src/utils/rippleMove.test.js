import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rippleClipIds, rippleMinDelta } from './rippleMove.js';

const c = (id, startTime, duration = 2, trackId = 't1') => ({ id, startTime, duration, trackId });
const clips = [c('a', 0), c('b', 3), c('c', 6), c('other', 6, 2, 't2')];

test('takes the dragged clip and every later clip on the same track', () => {
  assert.deepEqual(rippleClipIds(clips, clips[1]), ['b', 'c']);
});

test('cannot slide over the clip in front', () => {
  assert.equal(rippleMinDelta(clips, clips[1], new Set(['b', 'c'])), -1);
});