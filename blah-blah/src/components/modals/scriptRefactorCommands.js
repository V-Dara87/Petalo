import { ChangeSet } from '@codemirror/state';
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import { indentSelection } from '@codemirror/commands';
import { minimalChange } from '../../engine/scriptEditorSession';
import { organizeImports, cleanWhitespaceChanges } from './scriptFormat';
import { prettifyScript } from './scriptPrettier';

/**
 * The ONE format command of the Script Editor (right-click "Format Document"
 * and Shift+Alt+F): organize imports, then let Prettier lay the whole file out
 * (wrapping, indentation, whitespace). The text rules live in scriptFormat.js
 * and scriptPrettier.js; this file only connects them to the editor.
 *
 * If Prettier cannot read the file (a syntax error while typing), it falls back
 * to the simple steps: organize imports, clean up whitespace, fix indentation.
 *
 * It is a normal CodeMirror command `(view) => boolean`. Everything lands as
 * ONE change, so Undo reverses the whole format at once.
 */

// Text inside these may be whitespace-sensitive, so Clean Up leaves it alone.
const WHITESPACE_SENSITIVE = new Set(['TemplateString', 'BlockComment']);

// How long (ms) we may spend parsing a big file before formatting it.
const PARSE_BUDGET_MS = 2000;

/** Does the line break at `pos` fall inside a template string or block comment? */
function sensitiveAt(state) {
  const tree = syntaxTree(state);
  return (pos) => {
    let hit = false;
    tree.iterate({
      from: pos,
      to: pos,
      enter(node) {
        if (WHITESPACE_SENSITIVE.has(node.name) && node.from < pos && node.to > pos) hit = true;
      },
    });
    return hit;
  };
}

// ─── steps: (state) => edits | null, all against that state's document ───────

const importsStep = (state) => organizeImports(state.doc.toString());

const whitespaceStep = (state) => {
  const edits = cleanWhitespaceChanges(state.doc.toString(), sensitiveAt(state));
  return edits.length ? edits : null;
};

/** Re-indent the whole file with the language's own rules. */
const indentStep = (state) => {
  const base = state.update({ selection: { anchor: 0, head: state.doc.length } }).state;
  let captured = null;
  indentSelection({ state: base, dispatch: (tr) => { captured = tr; } });
  return captured ? captured.changes : null;
};

/** Run steps one after another and apply their combined effect as one change. */
function runSteps(view, steps) {
  let current = view.state;
  let total = ChangeSet.empty(current.doc.length);
  for (const step of steps) {
    // On a big file the syntax tree is only partly parsed. Indenting and the
    // string/comment check both read it, so finish the parse first, otherwise
    // only the top of the file gets formatted.
    ensureSyntaxTree(current, current.doc.length, PARSE_BUDGET_MS);
    const spec = step(current);
    if (!spec) continue;
    const changes = current.changes(spec);
    if (changes.empty) continue;
    total = total.compose(changes);
    current = current.update({ changes }).state;
  }
  if (!total.empty) view.dispatch({ changes: total, userEvent: 'format' });
  return true;
}

/** The text after applying one { from, to, insert } edit (or unchanged for null). */
const applyEdit = (text, edit) => (edit ? text.slice(0, edit.from) + edit.insert + text.slice(edit.to) : text);

const isWord = (ch) => /[\w$]/.test(ch);

/** Where the caret should go after the text was reflowed from `before` to `after`. */
function mapCaret(before, caret, after) {
  // Formatting only moves spaces, line breaks and punctuation: the letters and
  // digits keep their order. So count them from the END of the file (an import
  // clean-up at the top cannot disturb that) and stand at the same count.
  let wordsAfter = 0;
  for (let i = caret; i < before.length; i += 1) if (isWord(before[i])) wordsAfter += 1;
  let pos = after.length;
  let seen = 0;
  while (pos > 0 && seen < wordsAfter) {
    pos -= 1;
    if (isWord(after[pos])) seen += 1;
  }
  // Hug the word before it, then keep any spaces the caret had after that word.
  while (pos > 0 && !isWord(after[pos - 1]) && /\s/.test(after[pos - 1])) pos -= 1;
  let spaces = 0;
  while (caret - spaces > 0 && /[ \t]/.test(before[caret - spaces - 1])) spaces += 1;
  while (spaces > 0 && /[ \t]/.test(after[pos] || '')) {
    pos += 1;
    spaces -= 1;
  }
  return pos;
}

/**
 * Format the whole file: organize imports, then Prettier. The caret stays on
 * the same piece of code even though lines move around it.
 */
export const formatDocument = (view) => {
  const before = view.state.doc.toString();
  const caret = view.state.selection.main.head;

  (async () => {
    const pretty = await prettifyScript(applyEdit(before, organizeImports(before)));
    if (view.state.doc.toString() !== before) return; // typed meanwhile: leave it alone
    if (pretty === null) {
      runSteps(view, [importsStep, whitespaceStep, indentStep]);
      return;
    }
    const change = minimalChange(before, pretty);
    if (!change) return;
    const anchor = mapCaret(before, caret, pretty);
    view.dispatch({ changes: change, selection: { anchor }, scrollIntoView: true, userEvent: 'format' });
  })();

  return true;
};