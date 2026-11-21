import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PIXELS_PER_STEP as PX,
  decimalsOf,
  formatValue,
  isScrubbable,
  moveScrub,
  scrubGesture,
  startScrub,
  stepFor,
} from './scriptScrub.js';

/** Drag a literal by a list of pointer deltas, return the final text. */
function drag(text, deltas, mods = {}) {
  let s = startScrub(text);
  let out = text;
  for (const dx of deltas) {
    const r = moveScrub(s, dx, mods);
    s = r.state;
    out = r.text;
  }
  return out;
}

test('only plain decimal literals are scrubbable', () => {
  for (const ok of ['0', '12', '2.5', '-3', '-0.25', '007']) assert.equal(isScrubbable(ok), true, ok);
  for (const no of ['1e3', '0x10', '1_000', '10n', '.5', '5.', '+3', '--3', 'abc', '', '1.2.3']) {
    assert.equal(isScrubbable(no), false, no);
  }
  assert.equal(startScrub('1e3'), null);
});

test('precision is read from the literal as written', () => {
  assert.equal(decimalsOf('3'), 0);
  assert.equal(decimalsOf('2.5'), 1);
  assert.equal(decimalsOf('-2.50'), 2);
});

test('base steps follow the written precision', () => {
  assert.deepEqual(stepFor(0), { step: 1, outDecimals: 0 });
  assert.deepEqual(stepFor(1), { step: 0.1, outDecimals: 1 });
  assert.deepEqual(stepFor(2), { step: 0.01, outDecimals: 2 });
});

test('Shift is 10x; Ctrl is 0.1x with one extra digit; both cancel', () => {
  assert.deepEqual(stepFor(0, { shift: true }), { step: 10, outDecimals: 0 });
  assert.deepEqual(stepFor(1, { shift: true }), { step: 1, outDecimals: 1 });
  assert.deepEqual(stepFor(0, { ctrl: true }), { step: 0.1, outDecimals: 1 });
  assert.deepEqual(stepFor(1, { ctrl: true }), { step: 0.01, outDecimals: 2 });
  assert.deepEqual(stepFor(1, { shift: true, ctrl: true }), { step: 0.1, outDecimals: 1 });
});

test('2.5 moves in tenths', () => {
  assert.equal(drag('2.5', [PX]), '2.6');
  assert.equal(drag('2.5', [3 * PX]), '2.8');
  assert.equal(drag('2.5', [-2 * PX]), '2.3');
});

test('an integer stays an integer', () => {
  assert.equal(drag('3', [PX]), '4');
  assert.equal(drag('3', [-5 * PX]), '-2');
  assert.equal(drag('100', [10 * PX]), '110');
});

test('Shift moves ten times further', () => {
  assert.equal(drag('3', [PX], { shift: true }), '13');
  assert.equal(drag('2.5', [PX], { shift: true }), '3.5');
});

test('Ctrl moves ten times finer and may add one digit', () => {
  assert.equal(drag('3', [PX], { ctrl: true }), '3.1');
  assert.equal(drag('2.5', [PX], { ctrl: true }), '2.51');
  assert.equal(drag('2.5', [10 * PX], { ctrl: true }), '2.6');
});

test('negative numbers scrub and cross zero', () => {
  assert.equal(drag('-3', [PX]), '-2');
  assert.equal(drag('-3', [3 * PX]), '0');
  assert.equal(drag('-3', [4 * PX]), '1');
  assert.equal(drag('0.5', [-8 * PX]), '-0.3');
  assert.equal(drag('2', [-2 * PX]), '0');
});

test('no negative zero', () => {
  assert.equal(formatValue(-0, 0, 0), '0');
  assert.equal(formatValue(-0.04, 1, 1), '0.0');
  assert.equal(drag('-0.2', [2 * PX]), '0.0');
});

test('written precision is the floor; extra digits drop when zero', () => {
  assert.equal(formatValue(2.5, 2, 1), '2.5');
  assert.equal(formatValue(2.51, 2, 1), '2.51');
  assert.equal(formatValue(3, 1, 0), '3');
  assert.equal(drag('2.50', [PX]), '2.51');
  assert.equal(drag('2.50', [PX], { shift: true }), '2.60');
});

test('dragging back to the start gives the original text', () => {
  assert.equal(drag('2.50', [5 * PX, -5 * PX]), '2.50');
  assert.equal(drag('007', [2 * PX, -2 * PX]), '007');
});

test('sub-step movement changes nothing, then accumulates', () => {
  assert.equal(drag('3', [1]), '3');
  assert.equal(drag('3', [1, 1, 1, 1]), '4');
});

test('no floating point noise', () => {
  assert.equal(drag('0.1', [2 * PX]), '0.3');
  assert.equal(drag('0.7', [PX]), '0.8');
  assert.equal(drag('1.1', [2 * PX]), '1.3');
});

test('changing modifiers mid-drag snaps to the new step grid, measured from the start', () => {
  const s = startScrub('3');
  let r = moveScrub(s, 2 * PX); // 3 + 2
  assert.equal(r.text, '5');
  r = moveScrub(r.state, PX, { shift: true }); // pointer is now ~13 away: one Shift step
  assert.equal(r.text, '13');
});

test('the result of a number edit is always a plain number literal', () => {
  for (const [t, d, m] of [['3', 7, {}], ['-2.5', -40, { shift: true }], ['0', 13, { ctrl: true }]]) {
    assert.ok(isScrubbable(drag(t, [d * PX], m)));
  }
});

test('Alt+drag scrubs in both modes', () => {
  assert.equal(scrubGesture({ button: 0, altKey: true, detail: 1 }, false), 'alt');
  assert.equal(scrubGesture({ button: 0, altKey: true, detail: 1 }, true), 'alt');
});

test('a plain press scrubs only while Scrub Mode is on', () => {
  assert.equal(scrubGesture({ button: 0, altKey: false, detail: 1 }, true), 'plain');
  assert.equal(scrubGesture({ button: 0, altKey: false, detail: 1 }, false), null);
});

test('only the main button scrubs', () => {
  for (const button of [1, 2]) {
    assert.equal(scrubGesture({ button, altKey: true, detail: 1 }, true), null);
    assert.equal(scrubGesture({ button, altKey: false, detail: 1 }, true), null);
  }
});

test('double and triple clicks stay with the editor in Scrub Mode', () => {
  assert.equal(scrubGesture({ button: 0, altKey: false, detail: 2 }, true), null);
  assert.equal(scrubGesture({ button: 0, altKey: false, detail: 3 }, true), null);
});

test('a press with no click count is a single click', () => {
  assert.equal(scrubGesture({ button: 0 }, true), 'plain');
  assert.equal(scrubGesture({ button: 0 }, false), null);
});