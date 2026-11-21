import { StateEffect, StateField } from '@codemirror/state';
import { ensureSyntaxTree } from '@codemirror/language';
import { linter } from '@codemirror/lint';
import { EditorView } from '@codemirror/view';
import { compileDiagnostics, syntaxDiagnostics } from '../../engine/scriptDiagnostics';

/**
 * Inline errors for the Script Editor (ticket 02).
 *
 *  - Syntax errors: found while typing from the editor's PARSER (nothing is
 *    executed), underlined and explained on hover.
 *  - Compile errors: after a failed save, underlined at the reported spot.
 *
 * The ranges and messages come from engine/scriptDiagnostics.js (pure, tested);
 * this file only connects them to CodeMirror.
 */

/** Effect: the compile error to show inline ({ message, scriptName } or null). */
export const setCompileErrorEffect = StateEffect.define();

// A compile error belongs to the text that was compiled, so any edit clears it
// (the red line numbers follow the same rule through the modal).
const compileErrorField = StateField.define({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setCompileErrorEffect)) return e.value;
    return tr.docChanged ? null : value;
  },
});

/** Error ranges the parser found. Bounded wait so a huge file never blocks typing. */
function parserErrorRanges(state) {
  const tree = ensureSyntaxTree(state, state.doc.length, 200);
  const ranges = [];
  if (!tree) return ranges;
  tree.iterate({
    enter(node) {
      if (node.type.isError) ranges.push({ from: node.from, to: node.to });
    },
  });
  return ranges;
}

function lintSource(view) {
  const { state } = view;
  const text = state.doc.toString();
  const found = [
    ...syntaxDiagnostics(text, parserErrorRanges(state)),
    ...(() => {
      const c = state.field(compileErrorField);
      return c ? compileDiagnostics(c.message, c.scriptName, text) : [];
    })(),
  ];
  return found.map((d) => ({
    from: d.from,
    to: d.to,
    severity: 'error',
    source: d.source === 'compile' ? 'Compile' : 'Syntax',
    message: d.message,
  }));
}

const lintTheme = EditorView.theme({
  '.cm-tooltip.cm-tooltip-lint': {
    backgroundColor: 'var(--unity-dark)',
    border: '1px solid var(--unity-border-light)',
    color: '#e5e7eb',
    fontSize: '12px',
    maxWidth: '420px',
  },
  '.cm-diagnostic': { padding: '4px 8px', whiteSpace: 'pre-wrap' },
  '.cm-diagnostic-error': { borderLeft: '3px solid #ef4444' },
  '.cm-diagnosticSource': { color: 'var(--unity-text-muted)', marginRight: '4px' },
});

export function scriptDiagnostics() {
  return [
    compileErrorField,
    linter(lintSource, {
      delay: 250,
      // Re-run at once when a compile error is shown or cleared (no edit needed).
      needsRefresh: (update) =>
        update.transactions.some((tr) => tr.effects.some((e) => e.is(setCompileErrorEffect))),
    }),
    lintTheme,
  ];
}

/** Show (or clear, with null) the compile error inline. */
export function showCompileError(view, compileError) {
  view.dispatch({ effects: setCompileErrorEffect.of(compileError) });
}