import assert from 'node:assert/strict';
import { test, beforeEach } from 'node:test';
import { analyzeSamples, clearScriptAudioCache, makeAudioReader } from './scriptAudio.js';

const RATE = 11025;

/** Short bass thumps at `bpm`, the first one at `offset` seconds. */
function clicks(bpm, seconds, offset = 0.2) {
  const samples = new Float32Array(Math.round(seconds * RATE));
  for (let t = offset; t < seconds; t += 60 / bpm) {
    const from = Math.round(t * RATE);
    for (let i = 0; i < RATE * 0.06 && from + i < samples.length; i += 1) {
      samples[from + i] += Math.sin((2 * Math.PI * 90 * i) / RATE) * Math.exp(-i / (RATE * 0.015));
    }
  }
  return samples;
}

function tone(hz, seconds, gain = 0.5) {
  return Float32Array.from({ length: Math.round(seconds * RATE) }, (_, i) => gain * Math.sin((2 * Math.PI * hz * i) / RATE));
}

beforeEach(() => clearScriptAudioCache());

for (const bpm of [90, 120, 150]) {
  test(`finds the beats of a ${bpm} BPM click`, () => {
    const res = analyzeSamples(clicks(bpm, 20), RATE);
    assert.ok(Math.abs(res.bpm - bpm) <= 3, `bpm ${res.bpm}`);
    for (const b of res.beats.slice(2, -2)) {
      const steps = (b - 0.2) / (60 / bpm);
      assert.ok(Math.abs(steps - Math.round(steps)) * (60 / bpm) < 0.04, `beat at ${b} is off the click`);
    }
  });
}

test('bands separate low from high, and silence has nothing', () => {
  const low = analyzeSamples(Float32Array.from([...tone(80, 2), ...tone(4000, 2)]), RATE);
  assert.ok(low.bass[100] > 0.8 && low.bass[380] < 0.1);
  assert.ok(low.treble[380] > 0.8 && low.treble[100] < 0.1);
  const silent = analyzeSamples(new Float32Array(RATE * 5), RATE);
  assert.equal(Math.max(...silent.level), 0);
  assert.deepEqual(silent.beats, []);
});

test('the reader looks up the media time of the clip under the playhead', async () => {
  const tracks = [{ id: 'm', name: 'Music', visible: true }, { id: 'v', name: 'Voice', visible: true }];
  const entities = [{
    id: 'song', name: 'song.mp3', trackId: 'm', startTime: 10, duration: 5, active: true,
    components: [{ type: 'AudioSource', src: 'song', mediaOffset: 1, speed: 2 }],
  }];
  // Silent, except 5 s to 6 s of the file.
  const samples = new Float32Array(RATE * 12);
  samples.set(tone(200, 1), 5 * RATE);
  const pending = [];
  const host = { track: (p) => pending.push(p) };
  const read = (time) => makeAudioReader({ entities, tracks, time, host, decode: async () => ({ samples, sampleRate: RATE }) });

  assert.equal(read(12.25).level('Music'), 0, 'not analysed yet');
  assert.equal(pending.length, 1);
  await Promise.all(pending);

  // (12.25 - 10) * 2 + 1 = 5.5 s into the file.
  assert.ok(read(12.25).level('Music') > 0.9);
  assert.ok(read(12.25).level({ id: 'song' }) > 0.9);
  assert.ok(read(12.25).level() > 0.9);
  assert.equal(read(12.25).level('Voice'), 0);
  assert.ok(read(11).level('Music') < 0.05);
  assert.equal(read(5).level('Music'), 0, 'before the clip');
  assert.equal(read(12).isPlaying('Music'), true);
  assert.equal(read(16).isPlaying('Music'), false);
});
