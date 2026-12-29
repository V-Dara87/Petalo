import { test } from 'node:test';
import assert from 'node:assert/strict';
import { backUpSettings, readSettings, restoreLostSettings } from './settingsBackup.js';
import { backUpLibrary, readLibraryBackup } from './libraryBackup.js';

function fakeStorage(values = {}) {
  const map = new Map(Object.entries(values));
  return {
    get length() { return map.size; },
    key: (i) => [...map.keys()][i],
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => { map.set(key, value); },
  };
}

function fakeFolder(files = {}) {
  const map = new Map(Object.entries(files));
  const read = async (name) => { if (!map.has(name)) throw new Error('missing'); return map.get(name); };
  return {
    map,
    readText: async (name) => map.get(name) ?? null,
    writeText: async (name, text) => { map.set(name, text); },
    readBytes: read,
    writeBytes: async (name, bytes) => { map.set(name, bytes); },
    remove: async (name) => { map.delete(name); },
    list: async (sub = '') => [...map.keys()]
      .filter((n) => (sub ? n.startsWith(`${sub}/`) : !n.includes('/')))
      .map((n) => n.split('/').at(-1)),
  };
}
const day = (n) => new Date(2026, 11, n, 12).getTime();

test('lost settings come back, and only the app\'s own keys are kept', async () => {
  const folder = fakeFolder();
  await backUpSettings(fakeStorage({ 'blahblah.theme': 'red', 'blahblah-dock': '{}', 'other.app': 'x' }), folder);
  const empty = fakeStorage({ 'other.app': 'y' });
  assert.equal(await restoreLostSettings(empty, async () => folder), true);
  assert.deepEqual(readSettings(empty), { 'blahblah-dock': '{}', 'blahblah.theme': 'red' });
  assert.equal(empty.getItem('other.app'), 'y');
});

test('settings that are there are never overwritten, nor the folder opened', async () => {
  const storage = fakeStorage({ 'blahblah.theme': 'blue' });
  assert.equal(await restoreLostSettings(storage, () => assert.fail('opened')), false);
});

test('an empty storage never replaces a copy', async () => {
  const folder = fakeFolder({ 'settings.json': 'keep me' });
  await backUpSettings(fakeStorage(), folder);
  assert.equal(folder.map.get('settings.json'), 'keep me');
});

test('a damaged latest copy falls back to the newest earlier day', async () => {
  const copy = (value) => JSON.stringify({ savedAt: 1, values: { 'blahblah.theme': value } });
  const folder = fakeFolder({
    'settings.json': '{"savedAt":',
    'settings-2026-12-01.json': copy('old'),
    'settings-2026-12-05.json': copy('newer'),
  });
  const storage = fakeStorage();
  await restoreLostSettings(storage, async () => folder);
  assert.equal(storage.getItem('blahblah.theme'), 'newer');
});

test('one copy per earlier day is kept, for a week', async () => {
  const folder = fakeFolder();
  let saved = null;
  for (let n = 1; n <= 12; n++) {
    saved = await backUpSettings(fakeStorage({ 'blahblah.theme': `morning ${n}` }), folder, saved, day(n));
    saved = await backUpSettings(fakeStorage({ 'blahblah.theme': `evening ${n}` }), folder, saved, day(n));
  }
  const daily = [...folder.map.keys()].filter((n) => n !== 'settings.json').sort();
  assert.equal(daily.length, 7);
  assert.equal(daily[0], 'settings-2026-12-05.json');
  assert.match(folder.map.get('settings-2026-12-11.json'), /evening 11/);
  assert.match(folder.map.get('settings.json'), /evening 12/);
});

test('the Library comes back with its media, and deleted media is dropped', async () => {
  const folder = fakeFolder();
  const script = { id: 's', name: 'A.jsx', type: 'script', data: { code: 'x' } };
  const sound = {
    id: 'm', name: 'pop.wav', type: 'media',
    data: { blob: new Blob(['abc'], { type: 'audio/wav' }), url: 'blob:1', mediaType: 'audio' },
  };
  await backUpLibrary([script, sound], folder);
  const [first, second] = await readLibraryBackup(folder);
  assert.deepEqual(first, script);
  assert.equal(await second.data.blob.text(), 'abc');
  assert.equal(second.data.blob.type, 'audio/wav');
  assert.equal(second.data.url, undefined);

  await backUpLibrary([script], folder);
  assert.deepEqual([...folder.map.keys()], ['library.json']);
  await backUpLibrary([], folder);
  assert.deepEqual(await readLibraryBackup(folder), []);
});

test('no backup yet means nothing to restore', async () => {
  assert.deepEqual(await readLibraryBackup(fakeFolder()), []);
  assert.equal(await restoreLostSettings(fakeStorage(), async () => fakeFolder()), false);
  assert.equal(await restoreLostSettings(fakeStorage(), async () => null), false);
});
