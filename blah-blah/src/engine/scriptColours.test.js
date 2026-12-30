import test from 'node:test';
import assert from 'node:assert/strict';
import { EditorState } from '@codemirror/state';
import { javascript } from '@codemirror/lang-javascript';
import { ensureSyntaxTree, syntaxTree, syntaxTreeAvailable } from '@codemirror/language';
import { colourChange, findColourTargetAt, findColourTargets, isHexColour, writeColour } from './scriptColours.js';

/** `state` with its code parsed to the end. */
function parsed(state) {
  // A state only holds what was parsed in 20 ms, which a busy computer does not
  // always finish. An empty update takes over the rest.
  for (let i = 0; i < 50; i += 1) {
    ensureSyntaxTree(state, state.doc.length, 5000);
    state = state.update({}).state;
    if (syntaxTreeAvailable(state)) return state;
  }
  throw new Error('The code was not parsed in time.');
}
const stateOf = (code) => parsed(EditorState.create({ doc: code, extensions: [javascript({ jsx: true, typescript: true })] }));
/** The `#rrggbb` texts that get a swatch in `code`. */
const colours = (code) => findColourTargets(stateOf(code)).map((t) => t.text);

function hasSyntaxError(state) {
  let bad = false;
  syntaxTree(state).iterate({ enter: (n) => { if (n.type.isError) bad = true; } });
  return bad;
}

test('only exactly #rrggbb is a colour', () => {
  for (const ok of ['#ff0000', '#00FF00', '#AbCdEf', '#123456']) assert.equal(isHexColour(ok), true, ok);
  for (const no of ['#fff', '#ff000080', '#ff00zz', 'ff0000', '#ff00000', '', 'red', 'rgb(1,2,3)']) {
    assert.equal(isHexColour(no), false, no);
  }
});

test('strings in code get a swatch, with either kind of quote', () => {
  assert.deepEqual(colours('const a = "#ff0000"; const b = \'#00FF00\';'), ['#ff0000', '#00FF00']);
  assert.deepEqual(colours('static props = { tint: color("#336699") };'), ['#336699']);
  assert.deepEqual(colours('const o = { c: "#aabbcc", d: ["#112233", "#445566"] };'), ['#aabbcc', '#112233', '#445566']);
});

test('JSX attribute strings and strings inside {...} get a swatch', () => {
  assert.deepEqual(colours('const r = <Box fill="#abcdef" />;'), ['#abcdef']);
  assert.deepEqual(colours("const r = <Box stroke={'#112233'} />;"), ['#112233']);
});

test('a target knows where its swatch goes and where its text is', () => {
  const code = 'const a = "#ff0000";';
  const [t] = findColourTargets(stateOf(code));
  assert.equal(code[t.at], '"');
  assert.equal(code.slice(t.from, t.to), '#ff0000');
  assert.equal(t.text, '#ff0000');
});

test('colours in comments are not targets', () => {
  assert.deepEqual(colours('// "#ff0000"\nlet a = 1;'), []);
  assert.deepEqual(colours('/* "#ff0000" */ let a = 1;'), []);
  assert.deepEqual(colours('// tint is #ff0000\nlet a = "#00ff00";'), ['#00ff00']);
});

test('other colour forms are left alone', () => {
  assert.deepEqual(colours('a = "#fff"; b = "#ff000080"; c = "rgb(255, 0, 0)"; d = "red"; e = "hsl(0 100% 50%)";'), []);
});

test('a string that holds more than the colour is not a target', () => {
  assert.deepEqual(colours('a = "1px solid #ff0000"; b = "#ff0000 "; c = " #ff0000";'), []);
  assert.deepEqual(colours('a = "linear-gradient(#ff0000, #00ff00)";'), []);
});

test('template strings are not targets', () => {
  assert.deepEqual(colours('a = `#ff0000`; b = `${"#00ff00"}`;'), ['#00ff00']);
});

test('a range limits which colours are found', () => {
  const code = 'a = "#111111";\nb = "#222222";\nc = "#333333";';
  const state = stateOf(code);
  const from = code.indexOf('b =');
  const to = code.indexOf('c =');
  assert.deepEqual(findColourTargets(state, from, to).map((t) => t.text), ['#222222']);
});

test('findColourTargetAt finds the colour whose swatch sits there', () => {
  const code = 'a = "#111111"; b = "#222222";';
  const state = stateOf(code);
  const second = code.indexOf('"#222222"');
  assert.equal(findColourTargetAt(state, second).text, '#222222');
  assert.equal(findColourTargetAt(state, second + 1), null);
  assert.equal(findColourTargetAt(state, 0), null);
});

test('a picked colour is written in the case the old one used', () => {
  assert.equal(writeColour('#ff0000', '#00ff00'), '#00ff00');
  assert.equal(writeColour('#FF0000', '#00ff00'), '#00FF00');
  assert.equal(writeColour('#Ff0000', '#00ff00'), '#00ff00'); // mixed case: lower
  assert.equal(writeColour('#112233', '#AABBCC'), '#aabbcc'); // no letters: lower
  assert.equal(writeColour('#112233', '#FFAA00'.toLowerCase()), '#ffaa00');
});

test('a value that is not #rrggbb is never written', () => {
  for (const bad of ['red', '#fff', '#ff000080', '', undefined, null]) assert.equal(writeColour('#112233', bad), null);
});

test('the change replaces only the six digits, and nothing when the colour is the same', () => {
  const code = 'const a = "#ff0000";';
  const state = stateOf(code);
  const [t] = findColourTargets(state);
  assert.deepEqual(colourChange(t, '#00ff00'), { from: t.from, to: t.to, insert: '#00ff00' });
  assert.equal(colourChange(t, '#ff0000'), null);
  assert.equal(colourChange(t, '#FF0000'), null); // same colour, other case
  assert.equal(colourChange(t, 'blue'), null);
});

test('rewriting a colour never leaves a syntax error behind', () => {
  const code = 'const a = "#ff0000"; const r = <Box fill=\'#abcdef\' c={"#112233"} />; // "#999999"\n';
  let state = stateOf(code);
  assert.equal(hasSyntaxError(state), false);
  for (const next of ['#000000', '#ffffff', '#123abc']) {
    for (const target of findColourTargets(state)) {
      const change = colourChange(target, next);
      if (!change) continue;
      state = parsed(state.update({ changes: change }).state);
      assert.equal(hasSyntaxError(state), false, `${next} at ${target.at}`);
    }
  }
  assert.deepEqual(findColourTargets(state).map((t) => t.text), ['#123abc', '#123abc', '#123abc']);
  assert.ok(state.doc.toString().includes('// "#999999"')); // the comment is untouched
});