import test from 'node:test';
import assert from 'node:assert/strict';
import { listCues, removeCue, setCue } from '../src/cues.js';
import { retimeTimeline } from '../src/timeline.js';

const project = () => ({
  tracks: [{ id: 'v' }, { id: 'music' }],
  entities: [
    {
      id: 'a', name: 'A', trackId: 'v', startTime: 0, duration: 6,
      components: [{ type: 'VideoRenderer', speed: 1.2 }, { type: 'AudioSource', fadeIn: 0.6 }],
      keyframes: { Transform: { x: [{ id: 'k', time: 3, value: 1 }] } },
    },
    {
      id: 'b', name: 'B', trackId: 'v', startTime: 6, duration: 5,
      cues: [{ id: 'c', name: 'grass', time: 3 }],
      components: [
        { type: 'ScriptComponent', scriptName: 'S.jsx' },
        { type: 'SubtitleTrack', phrases: [{ startTime: 1.2, endTime: 2.4, words: [{ startTime: 1.2, endTime: 1.8 }] }] },
      ],
    },
    { id: 'm', name: 'M', trackId: 'music', startTime: 0, duration: 11, components: [{ type: 'AudioSource' }] },
  ],
});

test('cues are set, moved, listed and removed', () => {
  const p = project();
  assert.equal(setCue(p, 'b', { name: 'mist', at: 10 }).time, 4);
  assert.equal(setCue(p, 'b', { name: 'grass', time: 1 }).moved, true);
  assert.deepEqual(listCues(p).map((c) => [c.name, c.time, c.at]), [['grass', 1, 7], ['mist', 4, 10]]);
  removeCue(p, 'b', 'grass');
  removeCue(p, 'b', 'mist');
  assert.equal('cues' in p.entities[1], false);
  assert.throws(() => removeCue(p, 'b', 'mist'), /no cue/);
  assert.throws(() => setCue(p, 'b', { name: 'x', time: 9 }), /outside/);
  assert.throws(() => setCue(p, 'b', { name: 'x' }), /either/);
  assert.throws(() => setCue(p, 'b', { name: ' ', time: 1 }), /name/);
  assert.throws(() => setCue(p, 'nope', { name: 'x', time: 1 }), /not found/);
});

test('retime scales everything together and leaves the music speed alone', () => {
  const p = project();
  const res = retimeTimeline(p, { speed: 1.2, keepSpeedTracks: ['music'] });
  const [a, b, m] = p.entities;
  assert.deepEqual([a.startTime, a.duration, b.startTime, b.duration], [0, 5, 5, 4.166667]);
  assert.equal(a.startTime + a.duration, b.startTime, 'clips still touch');
  assert.equal(a.components[0].speed, 1.44);
  assert.equal(a.components[1].fadeIn, 0.5);
  assert.equal(a.keyframes.Transform.x[0].time, 2.5);
  assert.equal(b.cues[0].time, 2.5);
  assert.deepEqual(b.components[1].phrases[0], { startTime: 1, endTime: 2, words: [{ startTime: 1, endTime: 1.5 }] });
  assert.equal(m.components[0].speed, undefined);
  assert.equal(m.duration, 9.166667);
  assert.equal(res.duration, 9.166667);
  assert.deepEqual(res.scriptClips, [{ id: 'b', name: 'B', script: 'S.jsx', cues: 1 }]);
});

test('retime refuses a bad speed or track before changing anything', () => {
  const p = project();
  assert.throws(() => retimeTimeline(p, { speed: 0 }), /above 0/);
  assert.throws(() => retimeTimeline(p, { speed: 50 }), /between/);
  assert.throws(() => retimeTimeline(p, { speed: 2, keepSpeedTracks: ['x'] }), /not found/);
  assert.deepEqual(p, project());
});
