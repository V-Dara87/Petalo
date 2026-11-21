/**
 * scriptColours.js — which `#rrggbb` colours in the code get a swatch, and how
 * a picked colour is written back.
 *
 * Found with the SYNTAX TREE (like scriptScrubTargets.js), never with text
 * patterns alone: only a string that is exactly one `#rrggbb` is a target, so
 * a colour inside a comment can never be one. Left alone, on purpose:
 *
 *   `#rgb`  `#rrggbbaa`  rgb(...)  hsl(...)  named colours  template strings
 *   strings that hold more than the colour ("1px solid #ff0000")
 *
 * Changing a colour only swaps the six hex digits between the quotes, so the
 * result is never a syntax error (the same promise Scrub makes for numbers).
 *
 * Needs only `@codemirror/language`; no DOM, so it runs in plain node tests.
 */
import { syntaxTree } from '@codemirror/language';

const COLOUR_RE = /^#[0-9a-fA-F]{6}$/;
/** String literals in code: `"..."`, `'...'`, and JSX attribute values. */
const STRING_NODES = new Set(['String', 'JSXAttributeValue']);

/** True for exactly `#rrggbb` (either letter case). */
export function isHexColour(text) {
  return COLOUR_RE.test(String(text));
}

/**
 * Every colour target between `from` and `to` (default: the whole document),
 * in document order.
 *
 * @param {import('@codemirror/state').EditorState} state
 * @returns {{at: number, from: number, to: number, text: string}[]}
 *   `at`: where the string starts (its opening quote), the place for the
 *   swatch; `from`..`to`: the `#rrggbb` text itself, quotes excluded.
 */
export function findColourTargets(state, from = 0, to = state.doc.length) {
  const targets = [];
  syntaxTree(state).iterate({
    from,
    to,
    enter(node) {
      if (!STRING_NODES.has(node.name)) return;
      const raw = state.sliceDoc(node.from, node.to);
      const quote = raw[0];
      if (raw.length !== 9 || (quote !== '"' && quote !== "'") || raw[8] !== quote) return false;
      const text = raw.slice(1, 8);
      if (!isHexColour(text)) return false;
      targets.push({ at: node.from, from: node.from + 1, to: node.to - 1, text });
      return false;
    },
  });
  return targets;
}

/** The colour target whose string starts at `at` (where its swatch sits), or null. */
export function findColourTargetAt(state, at) {
  return findColourTargets(state, at, at + 9).find((t) => t.at === at) || null;
}

/**
 * The text a colour is written as: `newHex` in the case the old text used.
 * A colour written in capitals (`#FF8800`) stays in capitals; everything else
 * is lower case (what a colour picker reports).
 *
 * @returns {string|null} null when `newHex` is not `#rrggbb`
 */
export function writeColour(oldText, newHex) {
  if (!isHexColour(newHex)) return null;
  const digits = String(oldText).slice(1);
  const upper = /[A-F]/.test(digits) && !/[a-f]/.test(digits);
  return upper ? newHex.toUpperCase() : newHex.toLowerCase();
}

/**
 * The editor change that turns `target` into `newHex`, or null when nothing
 * would change (same colour, or `newHex` is not `#rrggbb`).
 *
 * @returns {{from: number, to: number, insert: string}|null}
 */
export function colourChange(target, newHex) {
  const insert = writeColour(target.text, newHex);
  if (insert === null || insert === target.text) return null;
  return { from: target.from, to: target.to, insert };
}