import assert from 'node:assert/strict';
import { test } from 'node:test';
import { precompileWithBundler } from './scriptRunner.js';
import { scriptSoundEntities, scriptSoundMarks, withScriptSounds } from './scriptSounds.js';
import { buildAudioRenderPlan } from './audioRenderPlan.js';
import { getConsoleEntries, clearConsole } from './scriptConsole.js';

// Node has no bundled SDK source, so these scripts import nothing. canvasScript()
// and motionScript() put `sounds` on the class: see canvasScript.test.js.
const EASY = `export default class Easy {
  static props = { pop: asset('audio'), gap: num(2) };
  onUpdate() {}
  static sounds({ props, cue }) {
    return [
      { at: cue('grass', 1), sound: props.pop, volume: 0.5 },
      { at: 1 + props.gap, sound: props.pop, track: 'sfx' },
      { at: 99, sound: props.pop },
      { at: 2, sound: null },
    ];
  }
}`;
const CLASS = `export default class Pops {
  static props = { pop: { type: 'asset', assetType: 'audio' }, subs: { type: 'entity' } };
  onUpdate() {}
  sounds({ props, startTime }) {
    const track = props.subs.getComponent('SubtitleTrack');
    return track.phrases.map((p) => ({ at: props.subs.startTime + p.startTime - startTime, sound: props.pop }));
  }
}`;
const BROKEN = `export default class Broken { onUpdate() {} sounds() { throw new Error('boom'); } }`;
const PLAIN = `export default class Plain { onUpdate() {} }`;

const scripts = [['easy', EASY], ['class', CLASS], ['broken', BROKEN], ['plain', PLAIN]]
  .map(([id, code]) => ({ id, name: `${id}.jsx`, code }));
await Promise.all(scripts.map((s) => precompileWithBundler(s.code, null, s.name)));

const mediaAssets = [{ id: 'pop', type: 'audio', url: 'asset://pop.wav', path: 'C:/m/pop.wav', duration: 0.4 }];
const track = (id, name, extra = {}) => ({ id, name, visible: true, locked: false, volume: 1, ...extra });
const tracks = [track('t1', 'Captions'), track('t2', 'SFX', { volume: 0.5 })];
const clip = (scriptId, props = {}, extra = {}) => ({
  id: 'clip', name: 'Clip', trackId: 't1', startTime: 10, duration: 8, active: true,
  components: [{ type: 'Transform' }, { type: 'ScriptComponent', scriptId, props }], ...extra,
});
const run = (entities, over = {}) => scriptSoundEntities({ entities, tracks, scripts, mediaAssets, ...over });

test('sounds() becomes audio clips at the right time, on the right track', () => {
  const found = run([clip('easy', { pop: 'pop' })]);
  assert.deepEqual(found.map((e) => [e.startTime, e.duration, e.trackId]), [[11, 0.4, 't1'], [13, 0.4, 't2']]);
  assert.equal(found[0].components[0].volume, 0.5);
  assert.equal(new Set(found.map((e) => e.id)).size, 2);
});

test('the timeline marks are times from the clip start, in order', () => {
  const marks = scriptSoundMarks({ entities: [clip('easy', { pop: 'pop' }), clip('plain', {}, { id: 'quiet' })], tracks, scripts, mediaAssets });
  assert.deepEqual([...marks], [['clip', [1, 3]]]);
});

test('a cue moves its sound', () => {
  const cues = [{ id: 'a', name: 'grass', time: 4.25 }];
  assert.equal(run([clip('easy', { pop: 'pop' }, { cues })])[0].startTime, 14.25);
});

test('a class script can follow the phrases of a subtitle clip', () => {
  const subs = {
    id: 'subs', trackId: 't1', startTime: 9, duration: 20,
    components: [{ type: 'SubtitleTrack', phrases: [{ startTime: 0, endTime: 1 }, { startTime: 2, endTime: 3 }, { startTime: 5, endTime: 6 }] }],
  };
  // The first phrase (9 s) is before this clip starts, so it is not this clip's.
  assert.deepEqual(run([clip('class', { pop: 'pop', subs: 'subs' }), subs]).map((e) => e.startTime), [11, 14]);
});

test('the export mix contains the sounds, with volume and track fader', () => {
  const entities = withScriptSounds({ entities: [clip('easy', { pop: 'pop' })], tracks, scripts, mediaAssets });
  const plan = buildAudioRenderPlan({ entities, tracks, mediaAssets, exportStartTime: 0, exportDuration: 30 });
  assert.deepEqual(plan.items.map((i) => [i.whenInMix, i.volume, i.sourcePath]), [[11, 0.5, 'C:/m/pop.wav'], [13, 0.5, 'C:/m/pop.wav']]);
  assert.deepEqual(plan.unresolved, []);
});

test('a hidden, disabled or empty clip is silent', () => {
  const on = clip('easy', { pop: 'pop' });
  assert.equal(run([on], { tracks: [track('t1', 'Captions', { visible: false }), tracks[1]] }).length, 0);
  assert.equal(run([{ ...on, active: false }]).length, 0);
  assert.equal(run([clip('easy')]).length, 0);
  const off = clip('easy', { pop: 'pop' });
  off.components[1].enabled = false;
  assert.equal(run([off]).length, 0);
});

test('no declared sounds: the very same array', () => {
  const entities = [clip('plain')];
  assert.equal(withScriptSounds({ entities, tracks, scripts, mediaAssets }), entities);
});

test('an error in sounds() is reported once and silences only that clip', () => {
  clearConsole();
  const entities = [clip('broken'), clip('easy', { pop: 'pop' }, { id: 'ok' })];
  assert.equal(run(entities).length, 2);
  run(entities);
  const hits = getConsoleEntries().filter((e) => JSON.stringify(e).includes('boom'));
  assert.equal(hits.length, 1);
});
