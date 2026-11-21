import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compileDiagnostics,
  describeSyntaxError,
  lineColToPos,
  posToLineCol,
  syntaxDiagnostics,
} from './scriptDiagnostics.js';

// ── positions → lines and columns ───────────────────────────────────────────

test('posToLineCol is 1-based and follows newlines', () => {
  const t = 'ab\ncde\n';
  assert.deepEqual(posToLineCol(t, 0), { line: 1, column: 1 });
  assert.deepEqual(posToLineCol(t, 2), { line: 1, column: 3 });
  assert.deepEqual(posToLineCol(t, 3), { line: 2, column: 1 });
  assert.deepEqual(posToLineCol(t, 5), { line: 2, column: 3 });
  assert.deepEqual(posToLineCol(t, 999), { line: 3, column: 1 });
});

test('lineColToPos is the inverse, clamps to the line, and rejects missing lines', () => {
  const t = 'ab\ncde\n';
  assert.equal(lineColToPos(t, 2, 2), 4);
  assert.equal(lineColToPos(t, 1, 99), 2);
  assert.equal(lineColToPos(t, 9, 1), null);
  assert.equal(lineColToPos(t, 0, 1), null);
  for (const pos of [0, 1, 3, 4, 6]) {
    const { line, column } = posToLineCol(t, pos);
    assert.equal(lineColToPos(t, line, column), pos);
  }
});

// ── explanation selection ───────────────────────────────────────────────────

test('missing closer at the end of the file gets the bracket explanation', () => {
  const t = 'foo(';
  const [d] = syntaxDiagnostics(t, [{ from: 4, to: 4 }]);
  assert.equal(d.raw, 'Unexpected end of file');
  assert.match(d.message, /bracket or quote was opened/i);
  assert.deepEqual([d.from, d.to], [3, 4]);
  assert.equal(d.source, 'syntax');
});

test('a stray closing bracket gets the closing-bracket explanation', () => {
  const t = 'let x = 1;\n}\n';
  const [d] = syntaxDiagnostics(t, [{ from: 11, to: 12 }]);
  assert.equal(d.raw, 'Unexpected "}"');
  assert.match(d.message, /extra or misplaced closing bracket/i);
  assert.deepEqual([d.from, d.to], [11, 12]);
});

test('a generic unexpected token gets the generic explanation', () => {
  const t = 'let 1a = 2;';
  const [d] = syntaxDiagnostics(t, [{ from: 4, to: 5 }]);
  assert.equal(d.raw, 'Unexpected "1"');
  assert.match(d.message, /something is out of place/i);
});

test('an empty range in the middle underlines the token that follows it', () => {
  const t = 'const a = 1 +;';
  const [d] = syntaxDiagnostics(t, [{ from: 13, to: 13 }]);
  assert.equal(d.raw, 'Unexpected ";"');
  assert.deepEqual([d.from, d.to], [13, 14]);
});

test('describeSyntaxError shortens very long tokens', () => {
  const t = 'x'.repeat(40);
  assert.equal(describeSyntaxError(t, 0, 40), `Unexpected "${'x'.repeat(12)}…"`);
});

test('syntaxDiagnostics drops duplicates and keeps source order', () => {
  const t = 'function f( { return 1 }';
  const out = syntaxDiagnostics(t, [
    { from: 23, to: 24 },
    { from: 21, to: 21 },
    { from: 21, to: 21 },
  ]);
  assert.equal(out.length, 2);
  assert.ok(out[0].from <= out[1].from);
});

test('no errors in, no diagnostics out', () => {
  assert.deepEqual(syntaxDiagnostics('ok', []), []);
  assert.deepEqual(syntaxDiagnostics('ok', undefined), []);
});

// ── compile error blocks → inline ranges ───────────────────────────────────

const CODE = 'const a = 1;\nconst b = oops(;\nexport default a;\n';
const MSG = [
  'error[E001]: Unexpected ";"',
  ' --> entry.jsx:2:16',
  '  |',
  '',
  'error[E002]: Could not resolve "lodsh"',
  ' --> node_modules/pkg/index.js:4:1',
  '',
  'error[E003]: Other file',
  ' --> Helper.jsx:9:1',
].join('\n');

test('compile error blocks map to ranges in this script only', () => {
  const out = compileDiagnostics(MSG, 'Arrow.jsx', CODE);
  assert.equal(out.length, 1);
  const [d] = out;
  assert.equal(d.source, 'compile');
  assert.equal(d.raw, 'Unexpected ";"');
  const { line, column } = posToLineCol(CODE, d.from);
  assert.deepEqual([line, column], [2, 16]);
  assert.equal(d.to - d.from, 1);
});

test('a compile error on a word underlines the whole word', () => {
  const msg = 'error[E001]: Could not resolve "lodsh"\n --> Arrow.jsx:1:16';
  const code = "import _ from 'lodsh';";
  const [d] = compileDiagnostics(msg, 'Arrow.jsx', code);
  assert.equal(code.slice(d.from, d.to), 'lodsh');
  assert.match(d.message, /could not be found/i);
});

test('an unexplained compile error shows its raw message', () => {
  const msg = 'error[E001]: Weird thing happened\n --> Arrow.jsx:1:1';
  const [d] = compileDiagnostics(msg, 'Arrow.jsx', 'abc');
  assert.equal(d.message, 'Weird thing happened');
});

test('compile errors pointing past the document are skipped, not thrown', () => {
  const msg = 'error[E001]: Boom\n --> Arrow.jsx:99:1';
  assert.deepEqual(compileDiagnostics(msg, 'Arrow.jsx', 'a'), []);
});

test('empty or location-less messages give nothing', () => {
  assert.deepEqual(compileDiagnostics('', 'Arrow.jsx', 'a'), []);
  assert.deepEqual(compileDiagnostics('Something broke', 'Arrow.jsx', 'a'), []);
});