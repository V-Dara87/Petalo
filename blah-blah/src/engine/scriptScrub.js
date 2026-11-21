/**
 * scriptScrub.js — the text logic of Scrub (drag a number in the code).
 *
 * Pure: no DOM, no editor. Given the text of one number literal and how far
 * the pointer moved, it returns the number's new text. Finding WHICH number is
 * under the pointer is a syntax-tree job (scriptScrubTargets.js); this module
 * only knows how to turn "2.5, moved 12px, Shift held" into "5.5".
 *
 * Rules (see .scratch/script-editor/spec.md):
 *   - the base step follows the precision the literal was written with:
 *     `3` moves by 1, `2.5` by 0.1, `2.50` by 0.01
 *   - Shift = 10x that step; Ctrl = 0.1x and may add ONE more digit of precision
 *   - negative numbers and crossing zero work
 *   - the result keeps the precision it was written with (an integer stays an
 *     integer; extra digits from fine steps are dropped again when they are 0)
 *
 * Only plain decimal literals are scrubbed: `-?\d+(\.\d+)?`. Exponent
 * notation, hex, separators (`1_000`) and BigInt are not.
 *
 * It also decides what a mouse press means (`scrubGesture`): Alt+drag always
 * scrubs, a plain drag scrubs only while Scrub Mode is on.
 */

/** Pointer travel per step, in px. Shift/Ctrl change the step, not this. */
export const PIXELS_PER_STEP = 4;

const LITERAL_RE = /^(-?)(\d+)(?:\.(\d+))?$/;

/** True for a literal Scrub may change (optionally with a leading minus). */
export function isScrubbable(text) {
  return LITERAL_RE.test(String(text));
}

/** Number of digits after the decimal point as written. */
export function decimalsOf(text) {
  const m = LITERAL_RE.exec(String(text));
  return m ? (m[3] ? m[3].length : 0) : 0;
}

/**
 * The step for one unit of pointer travel.
 * @param {number} decimals  precision the literal was written with
 * @param {{shift?: boolean, ctrl?: boolean}} mods
 * @returns {{step: number, outDecimals: number}}
 */
export function stepFor(decimals, mods = {}) {
  let exp = -decimals;
  let outDecimals = decimals;
  if (mods.shift && !mods.ctrl) exp += 1;
  if (mods.ctrl && !mods.shift) {
    exp -= 1;
    outDecimals = decimals + 1;
  }
  // Both held: they cancel out, back to the base step.
  return { step: Number(`1e${exp}`), outDecimals };
}

/**
 * Format `value` with up to `outDecimals` digits, but never fewer than
 * `minDecimals` (the precision as written). Trailing zeros beyond that go.
 * A value that rounds to zero loses its sign ("-0" → "0").
 */
export function formatValue(value, outDecimals, minDecimals) {
  let text = value.toFixed(outDecimals);
  if (outDecimals > minDecimals) {
    const [int, frac = ''] = text.split('.');
    let end = frac.length;
    while (end > minDecimals && frac[end - 1] === '0') end -= 1;
    text = end > 0 ? `${int}.${frac.slice(0, end)}` : int;
  }
  if (/^-0(\.0+)?$/.test(text)) text = text.slice(1);
  return text;
}

/**
 * Start scrubbing a literal.
 * @param {string} literalText  e.g. "2.5" or "-3"
 * @returns {object|null} scrub state, or null when the text is not scrubbable
 */
export function startScrub(literalText) {
  if (!isScrubbable(literalText)) return null;
  const start = Number(literalText);
  return {
    original: String(literalText),
    start,
    decimals: decimalsOf(literalText),
    // Where the pointer has taken the value, before snapping to the step grid.
    acc: start,
  };
}

/**
 * Move the pointer by `dx` px (positive = right = larger). The step in force
 * is the one for the modifiers held NOW, so Shift/Ctrl can change mid-drag.
 * The result is snapped to the step grid measured from the starting value, so
 * dragging back to where you began gives the original number again.
 *
 * @returns {{state: object, text: string}}
 */
export function moveScrub(state, dx, mods = {}) {
  const { step, outDecimals } = stepFor(state.decimals, mods);
  const acc = state.acc + (dx / PIXELS_PER_STEP) * step;
  const steps = Math.round((acc - state.start) / step);
  const value = state.start + steps * step;
  // Avoid 0.1 + 0.2 style noise by rounding to the output precision.
  const rounded = Number(value.toFixed(outDecimals));
  const text = steps === 0 ? state.original : formatValue(rounded, outDecimals, state.decimals);
  return { state: { ...state, acc }, text };
}

/**
 * What does this mouse press mean for Scrub?
 *
 *   'alt'    Alt is held: always a Scrub, in both modes
 *   'plain'  Scrub Mode is on and this is an ordinary press: a Scrub, except
 *            that a press that never moves is just a click (the caret goes there)
 *   null     not a Scrub: the editor handles the press (select text, ...)
 *
 * Only the main button counts. A double or triple click (`detail` > 1) is left
 * to the editor even in Scrub Mode, so a number can still be selected by
 * double-clicking it.
 *
 * @param {{button: number, altKey?: boolean, detail?: number}} press
 * @param {boolean} scrubMode
 * @returns {'alt'|'plain'|null}
 */
export function scrubGesture(press, scrubMode) {
  if (press.button !== 0) return null;
  if (press.altKey) return 'alt';
  if (scrubMode && (press.detail ?? 1) <= 1) return 'plain';
  return null;
}