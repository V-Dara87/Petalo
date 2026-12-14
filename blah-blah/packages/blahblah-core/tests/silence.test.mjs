import test from 'node:test';
import assert from 'node:assert/strict';
import { keptSegmentsFromSilences, cutClipSilence, clipMediaWindow } from '../src/silence.js';

test('kept pieces leave a little silence around words and drop slivers', () => {
  const kept = keptSegmentsFromSilences(
    [{ start: 0, end: 1 }, { start: 3, end: 5 }, { start: 5.5, end: 5.6 }, { start: 8, end: 10 }],
    10,
    { pad: 0.1, minKeep: 0.15 },
  );
  // Edge silences cut to the edge; the 0.1 s silence is gone after padding.
  assert.deepEqual(kept, [{ start: 1 - 0.1, duration: 2.2 }, { start: 4.9, duration: 3.2 }]);
});

test('silences are in source time, so a 2x clip halves them', () => {
  const kept = keptSegmentsFromSilences([{ start: 4, end: 8 }], 6, { speed: 2, pad: 0 });
  assert.deepEqual(kept, [{ start: 0, duration: 2 }, { start: 4, duration: 2 }]);
});

function project() {
  const media = (type, comp) => ({ type: comp, src: 'media/voice.wav', mediaOffset: 2, speed: 1 });
  return {
    entities: [
      { id: 'v', name: 'voice', type: 'audio', trackId: 'a1', startTime: 10, duration: 10, components: [media('audio', 'AudioSource')] },
      { id: 'sub', name: 'subs', type: 'subtitle', trackId: 's1', startTime: 10, duration: 10, components: [{
        type: 'SubtitleTrack',
        phrases: [
          { id: 'p1', startTime: 0.5, endTime: 2, text: 'one' },
          { id: 'p2', startTime: 6, endTime: 9, text: 'two' },
        ],
      }] },
      { id: 'title', name: 'title', type: 'script', trackId: 't1', startTime: 12, duration: 3, components: [] },
      { id: 'next', name: 'next', type: 'audio', trackId: 'a1', startTime: 20, duration: 5, components: [] },
    ],
  };
}

test('cut rebuilds the clip from kept pieces, moves media offsets and closes the gaps', () => {
  const p = project();
  const res = cutClipSilence(p, { clipId: 'v', kept: [{ start: 0, duration: 3 }, { start: 5, duration: 4 }] });
  assert.equal(res.pieces, 2);
  assert.equal(res.removedSeconds, 3);
  const pieces = p.entities.filter((e) => e.name.startsWith('voice'));
  assert.deepEqual(pieces.map((e) => [e.startTime, e.duration, e.components[0].mediaOffset]), [[10, 3, 2], [13, 4, 7]]);
  assert.equal(p.entities.find((e) => e.id === 'next').startTime, 17);
  assert.deepEqual(res.overlapping, ['title']);
});

test('a subtitle clip inside the cut clip is cut with it and keeps its words in place', () => {
  const p = project();
  const res = cutClipSilence(p, { clipId: 'v', kept: [{ start: 0, duration: 3 }, { start: 5, duration: 4 }] });
  assert.equal(res.subtitleClips.length, 2);
  const subs = p.entities.filter((e) => e.name.startsWith('subs'));
  assert.deepEqual(subs.map((e) => [e.startTime, e.duration]), [[10, 3], [13, 4]]);
  assert.deepEqual(subs[0].components[0].phrases.map((x) => [x.startTime, x.endTime, x.text]), [[0.5, 2, 'one']]);
  assert.deepEqual(subs[1].components[0].phrases.map((x) => [x.startTime, x.endTime, x.text]), [[1, 4, 'two']]);
});

test('clipMediaWindow reads the source file and offset', () => {
  const [v] = project().entities;
  assert.deepEqual(clipMediaWindow(v), { src: 'media/voice.wav', speed: 1, mediaOffset: 2, sourceDuration: 10 });
});
