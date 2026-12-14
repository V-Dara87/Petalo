import test from 'node:test';
import assert from 'node:assert/strict';
import { insertTrack, nextTrackName, createLayerTrack } from './trackInsert.js';

const t = (id, name = id) => ({ id, name });
const ids = (list) => list.map((x) => x.id);

test('insertTrack places the new track above or below the anchor', () => {
  const tracks = [t('a'), t('b'), t('c')];
  const n = t('n');
  assert.deepEqual(ids(insertTrack(tracks, n, 'b', 'above')), ['a', 'n', 'b', 'c']);
  assert.deepEqual(ids(insertTrack(tracks, n, 'b', 'below')), ['a', 'b', 'n', 'c']);
  assert.deepEqual(ids(insertTrack(tracks, n, 'a', 'above')), ['n', 'a', 'b', 'c']);
  assert.deepEqual(ids(insertTrack(tracks, n, 'c', 'below')), ['a', 'b', 'c', 'n']);
});

test('insertTrack appends when there is no anchor or it is missing', () => {
  const tracks = [t('a'), t('b')];
  assert.deepEqual(ids(insertTrack(tracks, t('n'))), ['a', 'b', 'n']);
  assert.deepEqual(ids(insertTrack(tracks, t('n'), 'zzz', 'above')), ['a', 'b', 'n']);
  assert.deepEqual(ids(tracks), ['a', 'b'], 'input is not mutated');
});

test('nextTrackName skips names already in use', () => {
  assert.equal(nextTrackName([]), 'Track 1');
  assert.equal(nextTrackName([t('a', 'Track 1'), t('b', 'Track 2')]), 'Track 3');
  // After an insert, "Track 3" may already exist with only two other tracks.
  assert.equal(nextTrackName([t('a', 'Track 1'), t('b', 'Track 3')]), 'Track 4');
});

test('createLayerTrack makes a unique empty layer track', () => {
  const tracks = [t('a', 'Track 1')];
  const one = createLayerTrack(tracks);
  const two = createLayerTrack(tracks);
  assert.notEqual(one.id, two.id);
  assert.equal(one.name, 'Track 2');
  assert.equal(one.type, 'layer');
  assert.deepEqual(one.fx, []);
});

test('a new track never reuses an existing id, even after deletions', () => {
  // Tracks 1..3 with track 2 deleted: the old `track-${length + 1}` gave
  // "track-3", the id of a track that still exists.
  const tracks = [{ id: 'track-1', name: 'Track 1' }, { id: 'track-3', name: 'Track 3' }];
  const t = createLayerTrack(tracks);
  assert.ok(!tracks.some((x) => x.id === t.id));
  assert.equal(t.name, 'Track 4');
});
