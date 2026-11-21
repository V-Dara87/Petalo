import test from 'node:test';
import assert from 'node:assert/strict';
import { SCRIPT_PRESET_GROUPS, presetInsertion } from './scriptPresets.js';

const snippet = { kind: 'snippet', code: 'a {\n  b;$0\n}' };
const template = { kind: 'template', code: 'one\ntwo$0\n' };

test('a template replaces an empty editor and lands the caret on the marker', () => {
  const r = presetInsertion({ doc: '  \n', from: 0, to: 0 }, template);
  assert.deepEqual(r, { from: 0, to: 3, insert: 'one\ntwo', cursor: 7 });
});

test('a template is inserted at the caret when the editor has code', () => {
  const r = presetInsertion({ doc: 'x\n', from: 2, to: 2 }, template);
  assert.equal(r.from, 2);
  assert.equal(r.to, 2);
  assert.equal(r.insert, 'one\ntwo');
});

test('continuation lines take the indent of the line the snippet lands on', () => {
  const doc = 'class A {\n  \n}';
  const r = presetInsertion({ doc, from: 12, to: 12 }, snippet);
  assert.equal(r.insert, 'a {\n    b;\n  }');
  assert.equal(r.cursor, 12 + 'a {\n    b;'.length);
});

test('a selection is replaced by the snippet', () => {
  const r = presetInsertion({ doc: 'foo bar', from: 4, to: 7 }, { kind: 'snippet', code: 'baz' });
  assert.deepEqual(r, { from: 4, to: 7, insert: 'baz', cursor: 7 });
});

test('every preset has a unique id and a marker-free insert', () => {
  const ids = new Set();
  for (const g of SCRIPT_PRESET_GROUPS) {
    for (const p of g.items) {
      assert.ok(!ids.has(p.id), p.id);
      ids.add(p.id);
      assert.ok(!presetInsertion({ doc: '', from: 0, to: 0 }, p).insert.includes('$0'), p.id);
    }
  }
});