import test from 'node:test';
import assert from 'node:assert/strict';
import { setClipFade, setTrackDucking } from '../src/audio.js';

const project = () => ({
  tracks: [{ id: 'v' }, { id: 'a' }, { id: 'bgm' }],
  entities: [
    { id: 'vid', trackId: 'v', components: [{ type: 'VideoRenderer', volume: 0 }] },
    { id: 'vid-a', parentId: 'vid', trackId: 'a', components: [{ type: 'AudioSource', volume: 1 }] },
    { id: 'music', trackId: 'bgm', components: [{ type: 'AudioSource', volume: 1 }] },
    { id: 'title', trackId: 'v', components: [] },
  ],
});

test('fade goes on the clip sound, or on the linked audio of a muted video', () => {
  const p = project();
  assert.deepEqual(setClipFade(p, { id: 'music', fadeIn: 2 }).map((r) => [r.id, r.fadeIn, r.fadeOut]), [['music', 2, 0]]);
  assert.deepEqual(setClipFade(p, { id: 'vid', fadeOut: 1.5 }).map((r) => r.id), ['vid-a']);
  assert.equal(p.entities[1].components[0].fadeOut, 1.5);
  assert.throws(() => setClipFade(p, { id: 'title', fadeIn: 1 }), /no sound/);
  assert.throws(() => setClipFade(p, { id: 'music', fadeIn: -1 }), />= 0/);
});

test('ducking is set with defaults, kept on update, and removed with off', () => {
  const p = project();
  setTrackDucking(p, { trackId: 'bgm', under: 'a' });
  assert.deepEqual(p.tracks[2].ducking, { enabled: true, by: ['a'], amountDb: -12, attack: 0.25, release: 0.6 });
  setTrackDucking(p, { trackId: 'bgm', under: ['a'], amountDb: -18 });
  assert.equal(p.tracks[2].ducking.amountDb, -18);
  assert.throws(() => setTrackDucking(p, { trackId: 'bgm', under: 'bgm' }), /itself/);
  setTrackDucking(p, { trackId: 'bgm', off: true });
  assert.equal(p.tracks[2].ducking, undefined);
});
