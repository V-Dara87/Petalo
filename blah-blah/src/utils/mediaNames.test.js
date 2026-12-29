import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  assignAssetIds, buildMediaIndex, firstFreeName, mediaKindOf, relinkMedia, replaceMediaSrc, safeFileName,
} from './mediaNames.js';

const disk = (path) => `http://asset.localhost/${encodeURIComponent(`D:\\Videos\\Part 1\\media\\${path.replace(/\//g, '\\')}`)}`;
const asset = (path, type = 'video') => {
  const at = path.lastIndexOf('/');
  return { id: path, name: path.slice(at + 1), type, url: `new:${path}`, ...(at > 0 ? { folder: path.slice(0, at) } : {}) };
};
const clip = (src, extra = {}) => ({ id: 'c', name: 'Clip', src, components: [{ type: 'VideoRenderer', src }], ...extra });

test('every importable format is found again by a project scan', () => {
  assert.equal(mediaKindOf('voice.m4a'), 'audio');
  assert.equal(mediaKindOf('Screen.MKV'), 'video');
  assert.equal(mediaKindOf('ក្រាហ្វិក.png'), 'image');
  assert.equal(mediaKindOf('Recording_001.webm', 'Recordings'), 'audio');
  assert.equal(mediaKindOf('Recording_001.webm'), 'video');
  assert.equal(mediaKindOf('notes.txt'), null);
});

test('files with Japanese or Khmer names never share an id', () => {
  const files = [{ name: '朝.wav' }, { name: '夜.wav' }, { name: 'ភ្លេង.mp3' }, { name: 'សំឡេង.mp3' }, { name: 'plain.mp4' }];
  const ids = assignAssetIds(files);
  assert.equal(new Set(ids).size, files.length);
  assert.equal(ids[4], 'asset-plain_mp4', 'an id that was unique stays what it was');
  assert.deepEqual(assignAssetIds([...files].reverse()).reverse(), ids, 'and does not depend on the order');
});

test('an imported file keeps its id after the project is reopened', () => {
  const imported = [{ id: 'asset-uuid-1', name: 'logo.png', folder: 'Art' }, { id: 'asset-a_mp4', name: 'a.mp4' }];
  const index = buildMediaIndex(imported);
  assert.deepEqual(index, [{ path: 'Art/logo.png', id: 'asset-uuid-1' }]);
  assert.deepEqual(assignAssetIds([{ name: 'a.mp4' }, { name: 'logo.png', folder: 'Art' }], index), ['asset-a_mp4', 'asset-uuid-1']);
});

test('the same file name in two folders is not mixed up', () => {
  const assets = [asset('day1/intro.mp4'), asset('day2/intro.mp4'), asset('intro.mp4')];
  for (const a of assets) {
    const [e] = relinkMedia([clip(disk(a.id))], assets);
    assert.equal(e.src, a.url);
    assert.equal(e.components[0].src, a.url);
  }
});

test('a moved file is found by name, a lost source by the clip name', () => {
  const assets = [asset('sorted/shot.mp4'), asset('Recordings/Recording_001.wav', 'audio')];
  assert.equal(relinkMedia([clip(disk('shot.mp4'))], assets)[0].src, 'new:sorted/shot.mp4');
  const take = { id: 't', name: 'Recording_001', src: 'blob:x', components: [{ type: 'AudioSource', src: 'blob:x' }] };
  assert.equal(relinkMedia([take], assets)[0].components[0].src, 'new:Recordings/Recording_001.wav');
});

test('a clip that plays no media is not given one because of its name', () => {
  const script = { id: 's', name: 'Zoom', src: '', components: [{ type: 'ScriptComponent' }] };
  assert.equal(relinkMedia([script], [asset('Zoom.mp3', 'audio')])[0], script);
});

test('a missing file keeps its old source', () => {
  const src = disk('gone.mp4');
  assert.equal(relinkMedia([clip(src)], [asset('other.mp4')])[0].src, src);
});

test('replacing a source changes only the clips that use it', () => {
  const list = [clip('a'), clip('b')];
  assert.equal(replaceMediaSrc(list, 'zzz', 'n'), list);
  const next = replaceMediaSrc(list, 'a', 'n');
  assert.equal(next[0].components[0].src, 'n');
  assert.equal(next[1], list[1]);
});

test('file names', async () => {
  const taken = new Set(['a.mp4', 'a (2).mp4']);
  assert.equal(await firstFreeName('a.mp4', (n) => taken.has(n)), 'a (3).mp4');
  assert.equal(await firstFreeName('b.mp4', (n) => taken.has(n)), 'b.mp4');
  assert.equal(safeFileName('Scene: "A"? / 1.'), 'Scene- -A-- - 1');
  assert.equal(safeFileName('ចំណងជើង 章'), 'ចំណងជើង 章');
});
