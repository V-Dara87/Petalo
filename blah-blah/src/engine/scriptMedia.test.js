import assert from 'node:assert/strict';
import { test, beforeEach } from 'node:test';
import { clearScriptImageCache, createScriptHost } from './scriptMedia.js';

beforeEach(() => clearScriptImageCache());

test('an image is null while loading, then ready, and the script is redrawn once', async () => {
  let ready = 0;
  let loads = 0;
  const load = async (src) => { loads += 1; return { src }; };
  const host = createScriptHost({ onReady: () => { ready += 1; }, load });
  assert.equal(host.image('a.png'), null);
  assert.equal(host.image('a.png'), null);
  host.image('b.png');
  assert.equal(host.isPending, true);
  await host.whenSettled();
  await new Promise((r) => setTimeout(r));
  assert.equal(host.isPending, false);
  assert.equal(ready, 1);
  assert.deepEqual(host.image('a.png'), { src: 'a.png' });
  assert.equal(loads, 2, 'loaded once each');
});

test('two scripts share one load, and a disposed one is not redrawn', async () => {
  let loads = 0;
  const calls = [];
  const load = async () => { loads += 1; return {}; };
  const one = createScriptHost({ onReady: () => calls.push('one'), load });
  const two = createScriptHost({ onReady: () => calls.push('two'), load });
  one.image('a.png');
  two.image('a.png');
  one.dispose();
  await two.whenSettled();
  await new Promise((r) => setTimeout(r));
  assert.equal(loads, 1);
  assert.deepEqual(calls, ['two']);
});

test('a failed image settles, is reported, and never throws', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const failed = [];
  const host = createScriptHost({ onImageFailed: (src) => failed.push(src), load: async () => { throw new Error('404'); } });
  assert.equal(host.image('missing.png'), null);
  await host.whenSettled();
  assert.equal(host.image('missing.png'), null);
  assert.deepEqual(failed, ['missing.png']);
  assert.equal(host.image(''), null);
});
