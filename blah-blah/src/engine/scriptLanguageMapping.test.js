import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCompletionResult,
  buildHover,
  completionType,
  displayPartsToText,
  isMemberAccess,
  wordBefore,
} from './scriptLanguageMapping.js';

const info = (...entries) => ({ entries });
const e = (name, kind = 'function', sortText = '11') => ({ name, kind, sortText });

test('wordBefore finds the name being typed', () => {
  assert.deepEqual(wordBefore('x = twe', 7), { from: 4, word: 'twe' });
  assert.deepEqual(wordBefore('x = ', 4), { from: 4, word: '' });
  assert.deepEqual(wordBefore('$a_1', 4), { from: 0, word: '$a_1' });
});

test('isMemberAccess is true right after a dot, with or without a typed prefix', () => {
  assert.equal(isMemberAccess('props.', 6), true);
  assert.equal(isMemberAccess('props.si', 8), true);
  assert.equal(isMemberAccess('props', 5), false);
});

test('completion appears once a character is typed, and replaces that word', () => {
  const r = buildCompletionResult(info(e('tween'), e('twirl')), 'tw', 2);
  assert.equal(r.from, 0);
  assert.deepEqual(r.options.map((o) => o.label), ['tween', 'twirl']);
});

test('nothing pops up with no typed character, unless explicit or after a dot', () => {
  assert.equal(buildCompletionResult(info(e('tween')), 'a = ', 4), null);
  assert.ok(buildCompletionResult(info(e('tween')), 'a = ', 4, true));
  assert.ok(buildCompletionResult(info(e('x', 'property')), 'a.', 2));
});

test('an empty or missing answer gives no list', () => {
  assert.equal(buildCompletionResult(null, 'tw', 2), null);
  assert.equal(buildCompletionResult(info(), 'tw', 2), null);
});

test('language keywords are left out, SDK kinds are kept', () => {
  const r = buildCompletionResult(
    info(e('const', 'keyword'), e('string', 'primitive type'), e('CanvasComponent', 'class'), e('tween', 'function')),
    'c',
    1,
  );
  assert.deepEqual(r.options.map((o) => o.label).sort(), ['CanvasComponent', 'tween']);
});

test('entries keep TypeScript order (sortText), then name', () => {
  const r = buildCompletionResult(info(e('b', 'function', '12'), e('z', 'function', '11'), e('a', 'function', '11')), 'x', 1);
  assert.deepEqual(r.options.map((o) => o.label), ['a', 'z', 'b']);
  // boost decreases down the list so CodeMirror keeps that order
  assert.ok(r.options[0].boost > r.options[1].boost);
});

test('kinds map to completion types, unknown kinds fall back to text', () => {
  assert.equal(completionType('class'), 'class');
  assert.equal(completionType('method'), 'method');
  assert.equal(completionType('property'), 'property');
  assert.equal(completionType('something new'), 'text');
});

test('hover gives the type line and the description', () => {
  const h = buildHover({
    displayParts: [{ text: 'function', kind: 'keyword' }, { text: ' ', kind: 'space' }, { text: 'tween', kind: 'functionName' }, { text: '(): void', kind: 'punctuation' }],
    documentation: [{ text: 'Animate a value.', kind: 'text' }],
  });
  assert.deepEqual(h, { signature: 'function tween(): void', description: 'Animate a value.' });
});

test('hover without documentation still shows the type; without a type shows nothing', () => {
  assert.deepEqual(buildHover({ displayParts: [{ text: 'const x: number' }], documentation: [] }), {
    signature: 'const x: number',
    description: '',
  });
  assert.equal(buildHover(null), null);
  assert.equal(buildHover({ displayParts: [] }), null);
  assert.equal(displayPartsToText(undefined), '');
});

test('an entry with a detail (a declared prop and its type) keeps it', () => {
  const r = buildCompletionResult(
    { entries: [{ name: 'size', kind: 'property', sortText: '0', detail: 'number' }, e('other', 'property')] },
    'props.',
    6,
  );
  assert.equal(r.options.find((o) => o.label === 'size').detail, 'number');
  assert.equal('detail' in r.options.find((o) => o.label === 'other'), false);
});