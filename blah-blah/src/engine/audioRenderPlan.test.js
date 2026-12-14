import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAudioRenderPlan,
  decodeWindowFor,
  GAIN_STEP_SECONDS,
  serializeRenderPlan,
  withWetBounces,
} from './audioRenderPlan.js';

const track = (id, extra = {}) => ({ id, name: id, visible: true, locked: false, volume: 1, ...extra });
const media = [
  { url: 'media/voice.wav', path: 'C:/project/media/voice.wav', duration: 300 },
  { url: 'media/clip.mp4', path: 'C:/project/media/clip.mp4', duration: 60 },
];

function audioClip(id, { trackId = 't1', startTime = 0, duration = 5, mediaOffset = 0, speed = 1, volume = 1, src = 'media/voice.wav', ...rest } = {}) {
  return {
    id,
    name: id,
    type: 'audio',
    trackId,
    startTime,
    duration,
    components: [{ type: 'AudioSource', src, volume, speed, mediaOffset }],
    ...rest,
  };
}

const plan = (entities, options = {}) => buildAudioRenderPlan({
  entities,
  exportStartTime: 0,
  exportDuration: 20,
  sampleRate: 48000,
  tracks: [track('t1'), track('t2')],
  mediaAssets: media,
  ...options,
});

test('a plain clip is placed at its start with its source offset and the media path', () => {
  const p = plan([audioClip('a', { startTime: 2, duration: 4, mediaOffset: 10 })]);
  assert.equal(p.items.length, 1);
  const [item] = p.items;
  assert.equal(item.sourcePath, 'C:/project/media/voice.wav');
  assert.equal(item.whenInMix, 2);
  assert.equal(item.sourceOffset, 10);
  assert.equal(item.playDuration, 4);
  assert.equal(item.speed, 1);
  assert.equal(item.volume, 1);
  assert.equal(item.gain, null);
  assert.equal(p.frames, 20 * 48000);
  assert.deepEqual(p.unresolved, []);
});

test('a clip cut by the export window starts later in its source', () => {
  const p = plan([audioClip('a', { startTime: 0, duration: 10, mediaOffset: 1 })], { exportStartTime: 4, exportDuration: 3 });
  const [item] = p.items;
  assert.equal(item.whenInMix, 0);
  assert.equal(item.sourceOffset, 5);
  assert.equal(item.playDuration, 3);
});

test('speed multiplies the clip speed with the Transform speed and reads more source', () => {
  const clip = audioClip('a', { startTime: 0, duration: 4, speed: 1.5 });
  clip.components.push({ type: 'Transform', speed: 2 });
  const [item] = plan([clip]).items;
  assert.equal(item.speed, 3);
  assert.equal(item.playDuration, 12);
});

test("a linked video's audio child follows the parent's Transform speed and window", () => {
  const video = {
    id: 'v',
    name: 'video',
    type: 'video',
    trackId: 't1',
    startTime: 1,
    duration: 3,
    components: [{ type: 'VideoRenderer', src: 'media/clip.mp4', volume: 0 }, { type: 'Transform', speed: 2 }],
  };
  const child = audioClip('va', { trackId: 't2', startTime: 0, duration: 10, src: 'media/clip.mp4', parentId: 'v' });
  const p = plan([video, child]);
  assert.equal(p.items.length, 1, 'the muted VideoRenderer is not mixed; its audio child is');
  const [item] = p.items;
  assert.equal(item.entityId, 'va');
  assert.equal(item.sourcePath, 'C:/project/media/clip.mp4');
  assert.equal(item.whenInMix, 1, 'clipped to the parent window');
  assert.equal(item.speed, 2);
  assert.equal(item.playDuration, 6);
});

test('a transition crossfade becomes gain points every 10 ms including both ends', () => {
  const windows = new Map([['a', { start: 4, end: 6, gainAt: (t) => (t <= 4 ? 1 : t >= 6 ? 0 : 1 - (t - 4) / 2) }]]);
  const p = plan([audioClip('a', { startTime: 0, duration: 5, volume: 0.5 })], { transitionAudioWindows: windows });
  const [item] = p.items;
  assert.equal(item.playDuration, 6, 'the audible window is extended to the transition end');
  assert.ok(item.gain.length > 500);
  assert.deepEqual(item.gain[0], [0, 0.5]);
  const last = item.gain.at(-1);
  assert.equal(last[0], 6);
  assert.equal(last[1], 0);
  const mid = item.gain.find(([t]) => Math.abs(t - 5) < GAIN_STEP_SECONDS / 2);
  assert.ok(Math.abs(mid[1] - 0.25) < 1e-6, `gain at 5 s is ${mid[1]}`);
});

test('muted tracks, zero volume and hidden tracks are left out', () => {
  const p = buildAudioRenderPlan({
    entities: [
      audioClip('muted', { trackId: 'm' }),
      audioClip('zero', { volume: 0 }),
      audioClip('hidden', { trackId: 'h' }),
      audioClip('kept', { trackId: 't1' }),
    ],
    exportStartTime: 0,
    exportDuration: 10,
    tracks: [track('t1'), track('m', { muted: true }), track('h', { visible: false })],
    mediaAssets: media,
  });
  assert.deepEqual(p.items.map((i) => i.entityId), ['kept']);
});

test('track volume is part of the item volume', () => {
  const p = buildAudioRenderPlan({
    entities: [audioClip('a', { volume: 0.5 })],
    exportStartTime: 0,
    exportDuration: 10,
    tracks: [track('t1', { volume: 0.5 })],
    mediaAssets: media,
  });
  assert.equal(p.items[0].volume, 0.25);
});

test('a source the media library does not know is listed as unresolved', () => {
  const p = plan([audioClip('a', { src: 'blob:somewhere/unknown.wav' })]);
  assert.equal(p.items[0].sourcePath, null);
  assert.deepEqual(p.unresolved, [{ name: 'a', src: 'blob:somewhere/unknown.wav' }]);
});

test('the decode window is rounded to the millisecond like the Tauri decode', () => {
  assert.deepEqual(decodeWindowFor(1.23456, 2), { decodeStart: 1.234, decodeEnd: 3.235 });
  assert.deepEqual(decodeWindowFor(-0.5, 1), { decodeStart: 0, decodeEnd: 1 });
});

test('the serialized plan for a five-minute track with 40 clips stays small', () => {
  const entities = Array.from({ length: 40 }, (_, i) => audioClip(`c${i}`, { startTime: i * 7.5, duration: 7, mediaOffset: i }));
  const p = buildAudioRenderPlan({ entities, exportStartTime: 0, exportDuration: 300, tracks: [track('t1')], mediaAssets: media });
  const json = JSON.stringify(serializeRenderPlan(p));
  assert.equal(p.items.length, 40);
  assert.ok(json.length < 1024 * 1024, `${json.length} bytes`);
  assert.ok(!json.includes('"src"'), 'JS-only fields are not sent');
});

test('a Wet Bounce is placed like the mixer plays it, with the track gain', () => {
  const base = buildAudioRenderPlan({ entities: [], exportStartTime: 10, exportDuration: 20, tracks: [], mediaAssets: media });
  const bounces = [
    { trackId: 'early', path: 'C:/cache/early.wav', startTime: 4 },
    { trackId: 'late', path: 'C:/cache/late.wav', startTime: 15.5 },
    { trackId: 'after', path: 'C:/cache/after.wav', startTime: 40 },
    { trackId: 'muted', path: 'C:/cache/muted.wav', startTime: 0 },
  ];
  const gains = { early: 0.5, late: 1, after: 1, muted: 0 };
  const p = withWetBounces(base, bounces, (id) => gains[id]);
  assert.deepEqual(
    p.items.map(({ sourcePath, sourceOffset, whenInMix, playDuration, volume, speed }) => ({ sourcePath, sourceOffset, whenInMix, playDuration, volume, speed })),
    [
      { sourcePath: 'C:/cache/early.wav', sourceOffset: 6, whenInMix: 0, playDuration: 20, volume: 0.5, speed: 1 },
      { sourcePath: 'C:/cache/late.wav', sourceOffset: 0, whenInMix: 5.5, playDuration: 14.5, volume: 1, speed: 1 },
    ],
  );
  assert.equal(p.items[0].decodeStart, 6);
});

test('a clip fade becomes gain points; a clip without one stays flat', async () => {
  const { items } = plan([
    audioClip('faded', { startTime: 2, duration: 4, volume: 0.5, components: [{ type: 'AudioSource', src: 'media/voice.wav', volume: 0.5, fadeIn: 1, fadeOut: 2 }] }),
    audioClip('plain', { trackId: 't2' }),
  ]);
  const faded = items.find((i) => i.entityId === 'faded');
  assert.deepEqual(faded.gain, [[0, 0], [1, 0.5], [2, 0.5], [4, 0]]);
  assert.equal(items.find((i) => i.entityId === 'plain').gain, null);
});

test('a ducked track dips while the voice track sounds, also when bounced through its Insert Chain', () => {
  const tracks = [track('voice'), track('bgm', { ducking: { by: ['voice'], amountDb: -20, attack: 0.5, release: 1 } })];
  const entities = [
    audioClip('v', { trackId: 'voice', startTime: 5, duration: 5 }),
    audioClip('music', { trackId: 'bgm', startTime: 0, duration: 20 }),
  ];
  const p = plan(entities, { tracks });
  const music = p.items.find((i) => i.entityId === 'music');
  assert.deepEqual(music.gain.map(([t, g]) => [t, Math.round(g * 1000) / 1000]), [[0, 1], [4.5, 1], [5, 0.1], [10, 0.1], [11, 1], [20, 1]]);
  assert.equal(p.items.find((i) => i.entityId === 'v').gain, null);

  const dry = plan(entities, { tracks, skipTrackIds: new Set(['bgm']) });
  const wet = withWetBounces(dry, [{ trackId: 'bgm', path: 'C:/cache/bgm.wav', startTime: 0 }], () => 1);
  const bounce = wet.items.find((i) => i.name.startsWith('Insert Chain'));
  assert.equal(bounce.gain.find(([t]) => t === 5)[1].toFixed(3), '0.100');
});

test('a muted voice track does not duck the music', () => {
  const tracks = [track('voice', { muted: true }), track('bgm', { ducking: { by: ['voice'] } })];
  const p = plan([
    audioClip('v', { trackId: 'voice', startTime: 5, duration: 5 }),
    audioClip('music', { trackId: 'bgm', startTime: 0, duration: 20 }),
  ], { tracks });
  assert.equal(p.items.find((i) => i.entityId === 'music').gain, null);
});
