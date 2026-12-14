import test from 'node:test';
import assert from 'node:assert/strict';
import { rippleInsert, rippleClose, findChildrenOutsideParent, detachChildren } from '../src/timeline.js';

const clip = (id, trackId, startTime, duration, extra = {}) => ({ id, name: id, trackId, startTime, duration, ...extra });

function project() {
  return {
    entities: [
      clip('a', 't1', 0, 10),
      clip('b', 't1', 10, 5),
      clip('b-sound', 't2', 10, 5, { parentId: 'b' }),
      clip('c', 't2', 8, 6), // runs across 10
      clip('d', 't3', 20, 2),
    ],
  };
}

const at = (p, id) => p.entities.find((e) => e.id === id)?.startTime;

test('ripple insert moves everything starting at or after the point, children with parents', () => {
  const p = project();
  const res = rippleInsert(p, { at: 10, amount: 5 });
  assert.equal(at(p, 'a'), 0);
  assert.equal(at(p, 'b'), 15);
  assert.equal(at(p, 'b-sound'), 15);
  assert.equal(at(p, 'c'), 8);
  assert.equal(at(p, 'd'), 25);
  assert.deepEqual(res.straddling.map((s) => s.id), ['c']);
});

test('ripple insert can be limited to some tracks', () => {
  const p = project();
  rippleInsert(p, { at: 10, amount: 5, trackIds: ['t3'] });
  assert.equal(at(p, 'b'), 10);
  assert.equal(at(p, 'd'), 25);
});

test('ripple close refuses to delete clips by surprise', () => {
  const p = project();
  assert.throws(() => rippleClose(p, { start: 9, end: 12 }), /inside 9–12s/);
  assert.equal(at(p, 'd'), 20, 'nothing changed after a refused edit');
});

test('ripple close pulls later clips left', () => {
  const p = { entities: [clip('a', 't1', 0, 10), clip('b', 't1', 14, 5)] };
  const res = rippleClose(p, { start: 10, end: 14 });
  assert.equal(at(p, 'b'), 10);
  assert.equal(res.moved, 1);
});

test('ripple close with removeInside deletes whole families inside the range', () => {
  const p = {
    entities: [
      clip('a', 't1', 0, 10),
      clip('x', 't1', 10, 2),
      clip('x-sfx', 't2', 10, 1, { parentId: 'x' }),
      clip('b', 't1', 12, 5),
    ],
  };
  const res = rippleClose(p, { start: 10, end: 12, removeInside: true });
  assert.deepEqual(res.removed.sort(), ['x', 'x-sfx']);
  assert.equal(at(p, 'b'), 10);
});

test('children outside their parent are found and can be detached', () => {
  const p = {
    entities: [
      clip('video', 't1', 10, 5),
      clip('teaser-sound', 't2', 0, 10, { parentId: 'video' }),
      clip('half', 't2', 12, 6, { parentId: 'video' }),
      clip('ok', 't3', 11, 2, { parentId: 'video' }),
      clip('orphan', 't3', 0, 1, { parentId: 'gone' }),
    ],
  };
  const found = findChildrenOutsideParent(p);
  assert.deepEqual(
    found.map((f) => [f.id, f.problem]),
    [['teaser-sound', 'outside'], ['half', 'partly-outside'], ['orphan', 'parent-missing']],
  );
  assert.equal(detachChildren(p, ['teaser-sound']).detached, 1);
  assert.equal(p.entities[1].parentId, null);
});
