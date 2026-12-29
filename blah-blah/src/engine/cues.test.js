import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  cropCues, cueStamp, cuesOf, findScriptCues, makeCueReader, moveCueById, shiftCues, splitCues, uniqueCueName, withCue,
} from './cues.js';

const CUES = [{ id: 'b', name: 'mist', time: 9.6 }, { id: 'a', name: 'grass', time: 7 }];

test('a script reads cues by name, relative to its own time', () => {
  const cue = makeCueReader(CUES, 7.25);
  assert.equal(cue('grass'), 7);
  assert.equal(cue.progress('grass', 0.5), 0.5);
  assert.equal(cue.progress('mist', 0.5), 0);
  assert.equal(cue.since('grass'), 0.25);
  assert.equal(cue.passed('grass'), true);
  assert.equal(cue.passed('mist'), false);
  assert.equal(cue.current('start'), 'grass');
  assert.deepEqual(cue.list.map((c) => c.name), ['grass', 'mist']);
});

test('a missing cue uses the script default, and is never reached without one', () => {
  const cue = makeCueReader(undefined, 5);
  assert.equal(cue('flower'), null);
  assert.equal(cue('flower', 4), 4);
  assert.equal(cue.progress('flower', 2, 4), 0.5);
  assert.equal(cue.progress('flower', 2), 0);
  assert.equal(cue.passed('flower'), false);
  assert.equal(cue.current('start'), 'start');
});

test('invalid cues are ignored', () => {
  assert.deepEqual(cuesOf({ cues: [null, { name: '', time: 1 }, { name: 'x', time: 'a' }] }), []);
  assert.deepEqual(cuesOf({ cues: 'nope' }), []);
  assert.equal(cueStamp(null), '');
  assert.notEqual(cueStamp(CUES), cueStamp(moveCueById(CUES, 'a', 3)));
});

test('editing keeps cues inside the clip and in time order', () => {
  assert.equal(moveCueById(CUES, 'a', 99, 12).at(-1).time, 12);
  assert.equal(moveCueById(CUES, 'a', -4, 12)[0].time, 0);
  const added = withCue(CUES, 'intro', 1, 12);
  assert.deepEqual(added.map((c) => c.name), ['intro', 'grass', 'mist']);
  assert.equal(withCue(CUES, 'mist', 2).length, 2, 'an existing name moves');
  assert.equal(uniqueCueName(CUES), 'cue 1');
  assert.equal(uniqueCueName(CUES, 'grass'), 'grass 2');
});

test('trimming the left edge and back leaves cues where they were', () => {
  const trimmed = shiftCues(CUES, 8);
  assert.deepEqual(trimmed.map((c) => c.time), [1.6, -1]);
  assert.deepEqual(shiftCues(trimmed, -8).map((c) => c.time), CUES.map((c) => c.time));
});

test('split and crop share the cues out', () => {
  const [first, second] = splitCues(CUES, 8);
  assert.deepEqual(first.map((c) => [c.name, c.time]), [['grass', 7]]);
  assert.deepEqual(second.map((c) => [c.name, c.time]), [['mist', 1.6]]);
  assert.deepEqual(cropCues(CUES, 6, 2).map((c) => [c.name, c.time]), [['grass', 1]]);
});

test('the cues a script uses are found in its code', () => {
  const code = `
    const a = cue('grass', 7.08);
    const b = cue.progress("mist", 0.35, 9.6);
    const c = cue.progress('sky', p.speed);
    if (cue.passed('grass')) {}
    cue.since(\`end\`);
    cue(name); rescue('nope');
  `;
  assert.deepEqual(findScriptCues(code).sort((x, y) => (x.name < y.name ? -1 : 1)), [
    { name: 'end', time: null }, { name: 'grass', time: 7.08 }, { name: 'mist', time: 9.6 }, { name: 'sky', time: null },
  ]);
  assert.deepEqual(findScriptCues(''), []);
});

test('a fallback of Infinity means "never, unless there is a flag"', () => {
  const without = makeCueReader([], 5);
  assert.equal(without('end', Infinity), Infinity);
  assert.equal(without.passed('end', Infinity), false);
  assert.equal(without.progress('end', 0.5, Infinity), 0);
  assert.equal(without('end'), null);
  assert.equal(makeCueReader([{ id: 'a', name: 'end', time: 2 }], 5)('end', Infinity), 2);
});
