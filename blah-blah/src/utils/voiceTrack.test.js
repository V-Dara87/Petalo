import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickVoiceTrack, startAfterPreviousClip } from './voiceTrack.js';

const clip = (trackId, startTime, duration, name = 'x') => ({ trackId, startTime, duration, name });
const tracks = [
  { id: 'video', name: 'Track 1' },
  { id: 'voice', name: 'Voice over' },
  { id: 'subs', name: 'Track 3' },
  { id: 'empty', name: 'Track 4' },
];
const entities = [clip('video', 0, 60), clip('subs', 0, 60), clip('voice', 0, 5)];

test('a named voice track is used where it has room', () => {
  assert.equal(pickVoiceTrack({ tracks, entities, start: 10 }), 'voice');
  assert.equal(pickVoiceTrack({ tracks, entities, start: 2 }), 'empty', 'a clip is in the way');
});

test('the last recorded track wins while it has room', () => {
  assert.equal(pickVoiceTrack({ tracks, entities, lastTrackId: 'empty', start: 10 }), 'empty');
  assert.equal(pickVoiceTrack({ tracks, entities, lastTrackId: 'subs', start: 10 }), 'voice');
});

test('a finished take also needs room for its length', () => {
  const later = [...entities, clip('voice', 12, 3)];
  assert.equal(pickVoiceTrack({ tracks, entities: later, start: 10, seconds: 1 }), 'voice');
  assert.equal(pickVoiceTrack({ tracks, entities: later, start: 10, seconds: 4 }), 'empty');
});

test('tracks with other recordings are used, tracks with other things are not', () => {
  const unnamed = [{ id: 'video', name: 'Track 1' }, { id: 'sfx', name: 'SFX' }, { id: 'takes', name: 'Track 2' }];
  const clips = [clip('video', 0, 5), clip('sfx', 0, 1), clip('takes', 0, 2, 'Recording_001')];
  assert.equal(pickVoiceTrack({ tracks: unnamed, entities: clips, start: 20 }), 'takes');
  assert.equal(pickVoiceTrack({ tracks: unnamed.slice(0, 2), entities: clips, start: 20 }), null);
  assert.equal(pickVoiceTrack({ tracks: [{ id: 'l', name: 'Voice', locked: true }], entities: [], start: 0 }), null);
});

test('a take right after another one starts where that one ends', () => {
  const clips = [clip('voice', 0, 3.05), clip('video', 0, 3.1)];
  assert.equal(startAfterPreviousClip({ trackId: 'voice', entities: clips, start: 3 }), 3.05);
  assert.equal(startAfterPreviousClip({ trackId: 'voice', entities: clips, start: 1 }), 1, 'recorded over it on purpose');
  assert.equal(startAfterPreviousClip({ trackId: 'voice', entities: clips, start: 4 }), 4);
  assert.equal(pickVoiceTrack({ tracks, entities: clips, start: 3 }), 'voice');
});
