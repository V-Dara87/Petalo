import test from 'node:test';
import assert from 'node:assert/strict';

import {
  setSubtitles,
  addSubtitlePhrase,
  listSubtitles,
  clearSubtitles,
  parseSrtSubtitles,
  splitPhrasesIntoShortChunks,
  parseSilenceDetectLog,
  computeRmsEnergyCurve,
  snapPhrasesToEnergyValleys,
} from '../src/index.js';

function makeProject() {
  return {
    name: 'SubTest',
    tracks: [{ id: 'track-1', name: 'Track 1' }],
    entities: [],
  };
}

test('setSubtitles creates a subtitle entity and sorts phrases by startTime', () => {
  const project = makeProject();
  const res = setSubtitles(project, {
    trackId: 'track-1',
    name: 'Khmer Subs',
    phrases: [
      { startTime: 3.0, endTime: 5.0, text: 'លាហើយ' },
      { startTime: 0.5, endTime: 2.0, text: 'សួស្តី', language: 'km' },
    ],
  });

  assert.equal(res.count, 2);
  assert.equal(res.entityName, 'Khmer Subs');
  assert.equal(res.phrases[0].text, 'សួស្តី');
  assert.equal(res.phrases[1].text, 'លាហើយ');

  const all = listSubtitles(project);
  assert.equal(all.length, 1);
  assert.equal(all[0].count, 2);
});

test('setSubtitles parses SRT and supports append mode', () => {
  const project = makeProject();
  const srt = `1
00:00:01,000 --> 00:00:03,500
Hello world

2
00:00:04,000 --> 00:00:06,000
Second line`;

  const parsed = parseSrtSubtitles(srt);
  assert.equal(parsed.length, 2);

  const first = setSubtitles(project, { srt, trackId: 'track-1' });
  assert.equal(first.count, 2);

  const added = addSubtitlePhrase(project, {
    entityId: first.entityId,
    startTime: 6.5,
    endTime: 8.0,
    text: 'Third line',
    emphasis: true,
  });
  assert.equal(added.count, 3);

  const single = listSubtitles(project, { entityId: first.entityId });
  assert.equal(single.phrases.length, 3);
  assert.equal(single.phrases[2].emphasis, true);

  const cleared = clearSubtitles(project, { entityId: first.entityId });
  assert.equal(cleared.removed, 3);
  assert.equal(listSubtitles(project, { entityId: first.entityId }).phrases.length, 0);
});

test('subtitle helpers reject invalid timing or empty text', () => {
  const project = makeProject();
  assert.throws(
    () =>
      setSubtitles(project, {
        trackId: 'track-1',
        phrases: [{ startTime: 5, endTime: 2, text: 'Bad' }],
      }),
    /endTime/
  );
  assert.throws(
    () =>
      setSubtitles(project, {
        trackId: 'track-1',
        phrases: [{ startTime: 0, endTime: 2, text: '   ' }],
      }),
    /non-empty/
  );
});

test('splitPhrasesIntoShortChunks splits Khmer and English phrases word-by-word or short', () => {
  const input = [
    { startTime: 0, endTime: 4, text: 'ឥឡូវនេះ នៅក្នុងហ្គេមខ្ញុំនេះ support ភាសាខ្មែរ។', language: 'km' },
  ];
  const wordChunks = splitPhrasesIntoShortChunks(input, { granularity: 'word' });
  assert.ok(wordChunks.length >= 4, `expected >= 4 word chunks, got ${wordChunks.length}`);
  assert.equal(wordChunks[0].startTime, 0);
  assert.equal(wordChunks[wordChunks.length - 1].endTime, 4);

  const shortChunks = splitPhrasesIntoShortChunks(input, { granularity: 'short', maxWords: 3 });
  assert.ok(shortChunks.length >= 2 && shortChunks.length < wordChunks.length);
});

test('parseSilenceDetectLog extracts speechSpans from ffmpeg stderr', () => {
  const log = `
  Duration: 00:00:10.00, start: 0.000000
[silencedetect @ 000] silence_start: 0
[silencedetect @ 000] silence_end: 0.50 | silence_duration: 0.50
[silencedetect @ 000] silence_start: 4.20
[silencedetect @ 000] silence_end: 4.90 | silence_duration: 0.70
`;
  const parsed = parseSilenceDetectLog(log);
  assert.equal(parsed.duration, 10);
  assert.deepEqual(parsed.speechSpans, [
    { start: 0.5, end: 4.2 },
    { start: 4.9, end: 10 },
  ]);
});

test('snapPhrasesToEnergyValleys snaps shared boundaries to lowest energy frame', () => {
  // 100 frames at 20 ms = 2.0 s; boundary at 1.0 s (frame 50), valley at 0.86 s (frame 43)
  const curve = Array.from({ length: 100 }, (_, i) => (i === 43 ? 0.01 : 0.5));
  const snapped = snapPhrasesToEnergyValleys(
    [
      { startTime: 0, endTime: 1.0, text: 'one' },
      { startTime: 1.0, endTime: 2.0, text: 'two' },
    ],
    curve,
    { frameSeconds: 0.02, windowSeconds: 0.25 }
  );
  assert.equal(snapped[0].endTime, 0.86);
  assert.equal(snapped[1].startTime, 0.86);
});
