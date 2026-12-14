import test from 'node:test';
import assert from 'node:assert/strict';
import {
  findChildrenOutsideParent,
  newParentWindowProblems,
  describeParentWindowProblem,
} from './parentWindow.js';

const clip = (id, startTime, duration, parentId = null) => ({ id, name: id, startTime, duration, parentId });

test('finds children entirely and partly outside their parent', () => {
  const entities = [
    clip('video', 10, 5),
    clip('teaser-sound', 0, 10, 'video'),
    clip('tail', 12, 6, 'video'),
    clip('inside', 11, 2, 'video'),
    clip('orphan', 0, 1, 'missing'),
  ];
  assert.deepEqual(
    findChildrenOutsideParent(entities).map((p) => [p.id, p.problem]),
    [['teaser-sound', 'outside'], ['tail', 'partly-outside']],
  );
});

test('only newly appeared problems are reported', () => {
  const before = [{ id: 'a', problem: 'partly-outside' }];
  const after = [{ id: 'a', problem: 'partly-outside' }, { id: 'b', problem: 'outside' }, { id: 'a', problem: 'outside' }];
  assert.deepEqual(newParentWindowProblems(before, after).map((p) => `${p.id}:${p.problem}`), ['b:outside', 'a:outside']);
});

test('the message names both clips and the fix', () => {
  const msg = describeParentWindowProblem({ name: 'Sound', parentName: 'Video', problem: 'outside' });
  assert.match(msg, /"Sound" is outside its parent "Video"/);
  assert.match(msg, /Unlink Parent/);
});
