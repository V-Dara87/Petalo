import test from 'node:test';
import assert from 'node:assert/strict';
import { EditorState } from '@codemirror/state';
import { javascript } from '@codemirror/lang-javascript';
import { ensureSyntaxTree } from '@codemirror/language';
import { findScrubTarget } from './scriptScrubTargets.js';

/** Build a state and find the target at the offset of `marker` inside `code`. */
function targetAt(code, needle, within = 0) {
  const state = EditorState.create({ doc: code, extensions: [javascript({ jsx: true, typescript: true })] });
  ensureSyntaxTree(state, state.doc.length, 5000);
  const at = code.indexOf(needle);
  assert.ok(at >= 0, `needle ${needle} not found`);
  return findScrubTarget(state, at + within);
}
const text = (code, needle, within) => targetAt(code, needle, within)?.text ?? null;

test('values that stand alone are targets', () => {
  assert.equal(text('const a = 2.5;', '2.5'), '2.5');
  assert.equal(text('static props = { speed: num(2.5), y: 4 };', '2.5'), '2.5');
  assert.equal(text('static props = { speed: num(2.5), y: 4 };', '4'), '4');
  assert.equal(text('foo(1, 2);', '2'), '2');
  assert.equal(text('x = [1, 2, 3];', '2'), '2');
  assert.equal(text('a = 5;', '5'), '5');
  assert.equal(text('class A { x = 3; }', '3'), '3');
  assert.equal(text('const r = <Box w={12} />;', '12'), '12');
});

test('the pointer may be on any character of the number, or at its edges', () => {
  const code = 'const a = 123.45;';
  for (const within of [0, 1, 3, 5, 6]) assert.equal(text(code, '123.45', within), '123.45');
});

test('a negative number is one target, minus sign included', () => {
  const code = 'foo(-2.5)';
  const t = targetAt(code, '-2.5');
  assert.equal(t.text, '-2.5');
  assert.equal(code.slice(t.from, t.to), '-2.5');
  assert.equal(text(code, '-2.5', 1), '-2.5'); // on the digit
  assert.equal(text('x = { y: -3 };', '-3'), '-3');
});

test('numbers in comments and strings are not targets', () => {
  assert.equal(text('// speed 12\nlet a = 1;', '12'), null);
  assert.equal(text('/* 12 */ let a = 1;', '12'), null);
  assert.equal(text('let s = "n 12";', '12'), null);
  assert.equal(text("let s = 'n 12';", '12'), null);
  assert.equal(text('let s = `n 12`;', '12'), null);
});

test('parts of expressions are not targets', () => {
  assert.equal(text('x = a * 2;', '2'), null);
  assert.equal(text('x = a + 3;', '3'), null);
  assert.equal(text('x = a - -3;', '-3', 1), null);
  assert.equal(text('x = a ? 1 : 2;', '1'), null);
  assert.equal(text('y = (7);', '7'), null);
  assert.equal(text('b += 6;', '6'), null);
  assert.equal(text('foo(2 * 3);', '2'), null);
  assert.equal(text('x = +3;', '3'), null);
  assert.equal(text('const t = `v ${9}`;', '9'), null);
});

test('computed keys are not targets, their values are', () => {
  assert.equal(text('const o = { [3]: 1 };', '3'), null);
  assert.equal(text('const o = { [3]: 1 };', '1'), '1');
});

test('exponent, hex, separators, BigInt and bare decimals are not targets', () => {
  for (const lit of ['1e3', '0x10', '1_000', '10n', '.5', '5.']) {
    assert.equal(text(`x = ${lit};`, lit), null, lit);
  }
});

test('values behind variables have no literal to scrub', () => {
  assert.equal(text('const n = 3;\nfoo(n);', 'n);'), null);
});

test('nowhere near a number is no target', () => {
  assert.equal(text('const answer = 42;', 'answer'), null);
  assert.equal(text('const answer = 42;', 'const'), null);
});