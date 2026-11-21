import test from 'node:test';
import assert from 'node:assert/strict';
import { saveAndCompile, settleCompile } from './scriptSave.js';

const noSleep = () => Promise.resolve();
const deps = (over = {}) => ({
  getScriptError: () => null,
  isScriptBundlePending: () => false,
  sleep: noSleep,
  ...over,
});

test('ok result with no cached error is a pass', async () => {
  assert.deepEqual(await settleCompile({ ok: true }, 'a', deps()), { ok: true });
});

test('ok result but the cache holds an error is a fail', async () => {
  const out = await settleCompile({ ok: true }, 'a', deps({ getScriptError: () => 'boom' }));
  assert.deepEqual(out, { error: 'boom' });
});

test('failed result reports the host error, then the cache, then a default', async () => {
  assert.deepEqual(await settleCompile({ ok: false, error: 'host' }, 'a', deps()), { error: 'host' });
  assert.deepEqual(
    await settleCompile({ ok: false }, 'a', deps({ getScriptError: () => 'cache' })),
    { error: 'cache' },
  );
  assert.deepEqual(await settleCompile({ ok: false }, 'a', deps()), { error: 'Compilation failed.' });
});

test('no result: polls until the bundle is no longer pending', async () => {
  let pending = 3;
  const out = await settleCompile(undefined, 'a', deps({ isScriptBundlePending: () => pending-- > 0 }));
  assert.deepEqual(out, { ok: true });
});

test('no result: a cached error wins while polling', async () => {
  const out = await settleCompile(undefined, 'a', deps({ getScriptError: () => 'bad' }));
  assert.deepEqual(out, { error: 'bad' });
});

test('no result: gives up after the timeout and reports the cache', async () => {
  let t = 0;
  const out = await settleCompile(undefined, 'a', deps({
    isScriptBundlePending: () => true,
    now: () => t,
    sleep: async (ms) => { t += ms; },
  }));
  assert.deepEqual(out, { ok: true });
});

test('saveAndCompile: onWritten fires before the outcome, and the write is reported', async () => {
  const order = [];
  const res = await saveAndCompile({
    scriptId: 's1',
    name: 'A.jsx',
    code: 'x',
    onSaveScript: async (id, u) => { order.push(['save', id, u]); return { ok: true }; },
    onWritten: () => order.push('written'),
    deps: deps(),
  });
  assert.deepEqual(res, { written: true, outcome: { ok: true } });
  assert.equal(order[1], 'written');
  assert.deepEqual(order[0], ['save', 's1', { name: 'A.jsx', code: 'x' }]);
});

test('saveAndCompile: a compile failure still counts as written', async () => {
  let wrote = false;
  const res = await saveAndCompile({
    scriptId: 's1', name: 'A.jsx', code: 'x',
    onSaveScript: async () => ({ ok: false, error: 'syntax' }),
    onWritten: () => { wrote = true; },
    deps: deps(),
  });
  assert.equal(wrote, true);
  assert.deepEqual(res, { written: true, outcome: { error: 'syntax' } });
});

test('saveAndCompile: a thrown disk write is not written and skips onWritten', async () => {
  let wrote = false;
  const res = await saveAndCompile({
    scriptId: 's1', name: 'A.jsx', code: 'x',
    onSaveScript: async () => { throw new Error('disk full'); },
    onWritten: () => { wrote = true; },
    deps: deps(),
  });
  assert.equal(wrote, false);
  assert.deepEqual(res, { written: false, error: 'disk full' });
});