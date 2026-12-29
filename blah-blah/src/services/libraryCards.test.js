import { test } from 'node:test';
import assert from 'node:assert/strict';
import { filterCards, groupByFolder, libraryCards } from './libraryCards.js';
import { savedMediaKind } from './sharedLibraryStorage.js';

const catalog = [{ name: 'Zoom', file: 'Zoom.jsx', code: 'zoom', description: 'Zoom in', imageUrl: 'zoom.png' }];
const saved = [
  { id: '1', type: 'script', name: 'Arrow.jsx', data: { code: 'arrow' }, folder: 'Pointers' },
  { id: '2', type: 'media', name: 'pop.wav', data: { mediaType: 'audio', duration: 1 }, folder: 'Sounds' },
  { id: '3', type: 'prefab', name: 'Title', data: { name: 'Title' } },
  { id: '4', type: 'media', name: 'logo.png', data: { mediaType: 'audio', mimeType: 'image/png', url: 'blob:x' } },
];
const names = (cards) => cards.map((c) => c.name);

test('catalog scripts and saved items make one list by name', () => {
  const cards = libraryCards(catalog, saved, [{ name: 'Arrow', code: 'edited' }]);
  assert.deepEqual(names(cards), ['Arrow', 'logo.png', 'pop.wav', 'Title', 'Zoom']);
  const [arrow, logo] = cards;
  assert.equal(arrow.status, 'different');
  assert.equal(arrow.item, saved[0]);
  assert.equal(logo.kind, 'image');
  assert.equal(logo.imageUrl, 'blob:x');
  assert.equal(cards.at(-1).saved, null, 'files are not deleted from the app');
});

test('a script in both places is one card, unless they differ', () => {
  const same = { id: '5', type: 'script', name: 'Zoom.jsx', data: { code: 'zoom' } };
  assert.equal(libraryCards(catalog, [same], []).length, 1);
  assert.equal(libraryCards(catalog, [{ ...same, data: { code: 'older' } }], []).length, 2);
});

test('filter and search work together', () => {
  const cards = libraryCards(catalog, saved, []);
  assert.deepEqual(names(filterCards(cards, { filterId: 'media' })), ['logo.png', 'pop.wav']);
  assert.deepEqual(names(filterCards(cards, { query: 'sounds pop' })), ['pop.wav'], 'the folder name counts too');
  assert.deepEqual(names(filterCards(cards, { filterId: 'scripts', query: 'pop' })), []);
});

test('groups start with the cards outside folders', () => {
  const groups = groupByFolder(libraryCards(catalog, saved, []));
  assert.deepEqual(groups.map((g) => [g.folder, names(g.cards)]), [
    [null, ['logo.png', 'Title', 'Zoom']],
    ['Pointers', ['Arrow']],
    ['Sounds', ['pop.wav']],
  ]);
});

test('savedMediaKind trusts the file over the label', () => {
  assert.equal(savedMediaKind({ mediaType: 'audio', mimeType: 'image/png' }), 'image');
  assert.equal(savedMediaKind({ mediaType: 'video' }), 'video');
  assert.equal(savedMediaKind({}), 'audio');
});
