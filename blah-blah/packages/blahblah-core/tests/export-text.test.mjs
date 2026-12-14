import test from 'node:test';
import assert from 'node:assert/strict';
import { buildChapters, formatChapterTime, markChapter } from '../src/chapters.js';
import { subtitlesToSrt, collectSubtitleCues, formatSrtTimestamp } from '../src/subtitles.js';

const script = (id, startTime, duration, props, scriptId = 's-card') => ({
  id, name: id, trackId: 't1', startTime, duration,
  components: [{ type: 'ScriptComponent', scriptId, props }],
});

test('chapter times use YouTube formatting', () => {
  assert.equal(formatChapterTime(0), '0:00');
  assert.equal(formatChapterTime(65.9), '1:05');
  assert.equal(formatChapterTime(3725), '1:02:05');
});

test('chapters come from a script\'s clips and start at 0:00', () => {
  const project = {
    scriptIndex: [{ name: 'NewScript.jsx', id: 's-card' }, { name: 'TextPanel.jsx', id: 's-panel' }],
    entities: [
      script('c1', 123.7, 3, { title: 'About Combat - Parry' }),
      script('panel', 130, 5, { title: 'not a chapter' }, 's-panel'),
      script('c2', 232.5, 3, { title: 'About Combat - Counter' }),
      script('c3', 437.2, 3, { title: 'Conclusion' }),
      { id: 'end', name: 'end', startTime: 500, duration: 12 },
    ],
  };
  const res = buildChapters(project, { fromScripts: ['NewScript'], intro: 'はじめに' });
  assert.equal(res.text, '0:00 はじめに\n2:03 About Combat - Parry\n3:52 About Combat - Counter\n7:17 Conclusion');
  assert.deepEqual(res.warnings, []);
});

test('marked clips are chapters; chapters under 10 s apart are dropped with a warning', () => {
  const project = {
    entities: [
      { id: 'a', name: 'a', startTime: 0, duration: 5 },
      { id: 'b', name: 'b', startTime: 4, duration: 30 },
    ],
  };
  markChapter(project, 'a', 'Teaser');
  markChapter(project, 'b', 'Intro');
  const res = buildChapters(project);
  assert.deepEqual(res.chapters.map((c) => c.title), ['Teaser']);
  assert.match(res.warnings.join('\n'), /Dropped "Intro"/);
  assert.match(res.warnings.join('\n'), /at least 3 chapters/);
  markChapter(project, 'b', '');
  assert.equal(project.entities[1].chapter, undefined);
});

test('SRT timestamps', () => {
  assert.equal(formatSrtTimestamp(3725.5), '01:02:05,500');
  assert.equal(formatSrtTimestamp(0.0004), '00:00:00,000');
});

test('SRT cues are absolute, cut to the clip, and include add-mode text', () => {
  const project = {
    entities: [{
      id: 'subs', name: 'subs', startTime: 10, duration: 6,
      components: [{
        type: 'SubtitleTrack',
        phrases: [
          { startTime: 0.5, endTime: 2, text: 'はじめまして', mode: 'set' },
          { startTime: 2, endTime: 3, text: 'みなさん', mode: 'add' },
          { startTime: 3, endTime: 9, text: 'Cut by the clip end', mode: 'set' },
          { startTime: 7, endTime: 8, text: 'never shown', mode: 'set' },
        ],
      }],
    }],
  };
  const cues = collectSubtitleCues(project);
  assert.deepEqual(cues.map((c) => c.text), ['はじめまして', 'はじめましてみなさん', 'Cut by the clip end']);
  assert.equal(cues[2].end, 16);
  assert.equal(
    subtitlesToSrt(project),
    '1\n00:00:10,500 --> 00:00:12,000\nはじめまして\n\n' +
    '2\n00:00:12,000 --> 00:00:13,000\nはじめましてみなさん\n\n' +
    '3\n00:00:13,000 --> 00:00:16,000\nCut by the clip end\n',
  );
});
