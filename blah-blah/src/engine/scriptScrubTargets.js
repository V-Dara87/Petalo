/**
 * scriptScrubTargets.js — which number under the pointer can Scrub change?
 *
 * Found with the SYNTAX TREE of the editor's parser, never with text patterns
 * alone: a number inside a comment or a string is not a `Number` node, so it
 * can never be a target. On top of that the number must stand alone as a
 * VALUE, so Scrub never edits part of a computation:
 *
 *   scrubbed      speed: 2.5   num(2.5)   [1, -2]   const x = 3   x = 3
 *                 class field `x = 3`    JSX `w={12}`      (and a leading `-`)
 *   not scrubbed  a * 2   a + 3   a - -3   c ? 1 : 2   (7)   `${9}`
 *                 `b += 6`   `{ [3]: 1 }` (a key)   1e3  0x10  1_000  10n  .5
 *                 values that come through a variable (there is no literal)
 *
 * Needs only `@codemirror/language`; no DOM, so it runs in plain node tests.
 */
import { syntaxTree } from '@codemirror/language';
import { isScrubbable } from './scriptScrub.js';

/** Containers whose direct Number children are plain values. */
const VALUE_CONTAINERS = new Set(['ArgList', 'ArrayExpression', 'JSXEscape']);
/** Containers where the value follows an `=`. */
const ASSIGN_CONTAINERS = new Set(['VariableDeclaration', 'AssignmentExpression', 'PropertyDeclaration']);

function isValueSlot(node) {
  const parent = node.parent;
  if (!parent) return false;
  if (VALUE_CONTAINERS.has(parent.name)) return true;
  const prev = node.prevSibling;
  if (parent.name === 'Property') return prev?.name === ':'; // the value, not a computed key
  if (ASSIGN_CONTAINERS.has(parent.name)) return prev?.name === 'Equals'; // `=`, not `+=`
  return false;
}

/** `-<Number>` as one node: the unary minus and its number, nothing else. */
function isNegation(unary, state) {
  const op = unary.firstChild;
  const num = unary.lastChild;
  // Tree nodes are fresh objects on every access, so compare positions.
  return (
    !!op &&
    !!num &&
    num.name === 'Number' &&
    op.name === 'ArithOp' &&
    state.sliceDoc(op.from, op.to) === '-' &&
    op.to === num.from
  );
}

/**
 * @param {import('@codemirror/state').EditorState} state
 * @param {number} pos  document offset (a caret position next to or inside the number)
 * @returns {{from: number, to: number, text: string}|null}
 */
export function findScrubTarget(state, pos) {
  const tree = syntaxTree(state);
  for (const side of [1, -1]) {
    let node = tree.resolveInner(pos, side);
    // The pointer may be on the minus sign of `-3`.
    if (node.name === 'ArithOp' && node.parent?.name === 'UnaryExpression') {
      node = node.parent.lastChild || node;
    }
    if (node.name !== 'Number') continue;

    let slot = node;
    if (node.parent?.name === 'UnaryExpression') {
      if (!isNegation(node.parent, state)) return null; // `+3`, `-(…)` …
      slot = node.parent;
    }
    if (!isValueSlot(slot)) return null;
    const text = state.sliceDoc(slot.from, slot.to);
    if (!isScrubbable(text)) return null;
    return { from: slot.from, to: slot.to, text };
  }
  return null;
}