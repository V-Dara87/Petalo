import assert from 'node:assert/strict';
import { test } from 'node:test';
import { catalogDragItem, catalogStatus, groupCatalogFiles } from './scriptCatalog.js';

test('files are paired by script name; other files are ignored', () => {
  assert.deepEqual(groupCatalogFiles(['Zoom.png', 'Zoom.jsx', 'Zoom.meta.json', 'Bare.jsx', 'notes.txt', 'Lost.png']), [
    { name: 'Bare', file: 'Bare.jsx', meta: null, image: null },
    { name: 'Zoom', file: 'Zoom.jsx', meta: 'Zoom.meta.json', image: 'Zoom.png' },
  ]);
});

const helper = { name: 'Helper', file: 'Helper.jsx', code: 'export const a = 1;', description: '' };
const zoom = { name: 'Zoom', file: 'Zoom.jsx', code: "import { a } from './Helper';", description: 'Glides into one spot' };

test('a dragged script carries its code and the scripts it imports', () => {
  const item = catalogDragItem(zoom, [helper, zoom]);
  assert.equal(item.type, 'script');
  assert.equal(item.data.name, 'Zoom.jsx');
  assert.equal(item.data.code, zoom.code);
  assert.deepEqual(item.data.deps.map((d) => d.name), ['Helper.jsx']);
});

test('status compares with the project script of the same name', () => {
  assert.equal(catalogStatus(zoom, []), 'new');
  assert.equal(catalogStatus(zoom, [{ name: 'zoom', code: zoom.code }]), 'same');
  assert.equal(catalogStatus(zoom, [{ name: 'Zoom.jsx', code: 'mine' }]), 'different');
});
