import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { EditorState, StateEffect, StateField, RangeSet, RangeSetBuilder } from '@codemirror/state';
import {
  EditorView,
  Decoration,
  ViewPlugin,
  keymap,
  lineNumbers,
  lineNumberMarkers,
  GutterMarker,
  drawSelection,
  dropCursor,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  scrollPastEnd,
  showPanel,
} from '@codemirror/view';
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
  undo,
  redo,
  undoDepth,
  redoDepth,
  selectAll,
  toggleComment,
  indentMore,
  indentLess,
} from '@codemirror/commands';
import {
  HighlightStyle,
  syntaxHighlighting,
  indentOnInput,
  indentUnit,
  bracketMatching,
  foldGutter,
  foldKeymap,
  foldCode,
  unfoldCode,
} from '@codemirror/language';
import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import { javascript } from '@codemirror/lang-javascript';
import { tags as t } from '@lezer/highlight';
import { scriptDiagnostics, showCompileError } from './scriptDiagnosticsExtension';
import { scriptScrub } from './scriptScrubExtension';
import { scriptColourSwatches } from './scriptColourExtension';
import { scriptSdkLanguage } from './scriptSdkLanguageExtension';
import { minimalChange } from '../../engine/scriptEditorSession';
import { SCRIPT_PRESET_GROUPS, presetInsertion } from './scriptPresets';
import { formatDocument } from './scriptRefactorCommands';

/**
 * ScriptCodeEditor — CodeMirror 6 core of the Script Editor (ADR 0005).
 *
 * Kept thin on purpose: every app-specific feature (Scrub, swatches,
 * diagnostics, completion) is added as our own extension, so the core
 * stays replaceable. This component only owns:
 *   - the editor view (JS/JSX colours, line numbers, Tab indents, undo),
 *   - the everyday code-editor comforts: auto-closing brackets and quotes,
 *     code folding (gutter arrows + Ctrl+Shift+[ / ]), indent guides,
 *     active-line highlight in the gutter, multiple cursors (Ctrl/Cmd+click),
 *     scroll past the last line, Alt+Z word wrap, and a status bar
 *     (line, column, selection, line count),
 *   - red line numbers for lines a compile error points at,
 *   - inline wavy underlines: syntax errors while typing (parser only) and
 *     compile errors after a save (scriptDiagnosticsExtension.js),
 *   - Scrub: Alt+drag a number, or a plain drag while `scrubMode` is on
 *     (scriptScrubExtension.js),
 *   - colour swatches next to every `#rrggbb` string (scriptColourExtension.js);
 *     picking a colour is a Scrub too. `onScrub` is called with
 *     'start' | 'tick' | 'end' for both,
 *   - SDK completion and hover from a TypeScript worker
 *     (scriptSdkLanguageExtension.js),
 *   - a right-click menu (insert preset code, ONE Format Document button,
 *     undo/redo, cut/copy/paste, select all, comment, indent, fold, word wrap).
 *     The presets live in scriptPresets.js; the format command in
 *     scriptRefactorCommands.js (text rules: scriptFormat.js),
 *   - a small imperative API: focusLine(n), replaceText(code).
 *
 * The text is uncontrolled: the editor owns it and reports every change
 * through `onChange`. (External file changes arrive through replaceText.)
 *
 * Alt+drag is reserved for Scrub, so rectangular selection (also Alt+drag in
 * CodeMirror) is deliberately not enabled.
 */

const INDENT_SIZE = 2;

// ─── red line numbers ────────────────────────────────────────────────────────

class ErrorLineMarker extends GutterMarker {
  elementClass = 'cm-error-line';
  eq(other) {
    return other instanceof ErrorLineMarker;
  }
}
const ERROR_MARKER = new ErrorLineMarker();

/** Effect carrying the set of 1-based line numbers that have an error. */
const setErrorLinesEffect = StateEffect.define();

function buildMarkers(doc, lines) {
  const ranges = [];
  for (const n of [...lines].sort((a, b) => a - b)) {
    if (n >= 1 && n <= doc.lines) ranges.push(ERROR_MARKER.range(doc.line(n).from));
  }
  return RangeSet.of(ranges);
}

const errorLinesField = StateField.define({
  create: () => ({ lines: [], markers: RangeSet.empty }),
  update(value, tr) {
    let lines = value.lines;
    for (const e of tr.effects) if (e.is(setErrorLinesEffect)) lines = e.value;
    // Re-anchor on every doc change so the marker follows its line number.
    if (lines !== value.lines || tr.docChanged) {
      return { lines, markers: buildMarkers(tr.state.doc, lines) };
    }
    return value;
  },
  provide: (f) => lineNumberMarkers.from(f, (v) => v.markers),
});

// ─── word wrap (Alt+Z) ───────────────────────────────────────────────────────

const setWrapEffect = StateEffect.define();

/** Whether long lines wrap. Kept in state so the status bar can show it. */
const wrapField = StateField.define({
  create: () => false,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setWrapEffect)) return e.value;
    return value;
  },
  // Same attribute EditorView.lineWrapping adds, switched by the field.
  provide: (f) => EditorView.contentAttributes.from(f, (on) => (on ? { class: 'cm-lineWrapping' } : {})),
});

function toggleWrap(view) {
  view.dispatch({ effects: setWrapEffect.of(!view.state.field(wrapField)) });
  return true;
}

// ─── indent guides ───────────────────────────────────────────────────────────

/** Faint vertical lines at every indent step of a line's leading whitespace. */
function buildIndentGuides(view) {
  const builder = new RangeSetBuilder();
  const { doc, tabSize } = view.state;
  let last = 0;
  for (const { from, to } of view.visibleRanges) {
    let pos = from;
    while (pos <= to) {
      const line = doc.lineAt(pos);
      pos = line.to + 1;
      if (line.number <= last) continue; // visible ranges can share a line
      last = line.number;
      if (line.text.trim() === '') continue;
      let cols = 0;
      for (const ch of line.text) {
        if (ch === ' ') cols += 1;
        else if (ch === '\t') cols += tabSize;
        else break;
      }
      if (cols < INDENT_SIZE) continue;
      builder.add(
        line.from,
        line.from,
        Decoration.line({ attributes: { class: 'cm-indent-guides', style: `--indent-cols:${cols}` } }),
      );
    }
  }
  return builder.finish();
}

const indentGuides = ViewPlugin.fromClass(
  class {
    constructor(view) {
      this.decorations = buildIndentGuides(view);
    }
    update(update) {
      if (update.docChanged || update.viewportChanged) this.decorations = buildIndentGuides(update.view);
    }
  },
  { decorations: (v) => v.decorations },
);

// ─── status bar ──────────────────────────────────────────────────────────────

function statusBar() {
  return showPanel.of((view) => {
    const dom = document.createElement('div');
    dom.className = 'cm-status';
    const left = document.createElement('span');
    const right = document.createElement('span');
    dom.append(left, right);

    const render = (state) => {
      const sel = state.selection.main;
      const line = state.doc.lineAt(sel.head);
      let text = `Ln ${line.number}, Col ${sel.head - line.from + 1}`;
      if (state.selection.ranges.length > 1) text += `  ·  ${state.selection.ranges.length} cursors`;
      else if (!sel.empty) text += `  ·  ${sel.to - sel.from} selected`;
      left.textContent = text;
      right.textContent =
        `${state.doc.lines} lines  ·  Spaces: ${INDENT_SIZE}` +
        (state.field(wrapField) ? '  ·  Wrap' : '') +
        '  ·  JSX';
    };
    render(view.state);

    return {
      dom,
      bottom: true,
      update(update) {
        if (update.docChanged || update.selectionSet || update.startState.field(wrapField) !== update.state.field(wrapField)) {
          render(update.state);
        }
      },
    };
  });
}

// ─── look ────────────────────────────────────────────────────────────────────

const highlightStyle = HighlightStyle.define([
  { tag: [t.keyword, t.controlKeyword, t.moduleKeyword, t.operatorKeyword], color: '#c084fc' },
  { tag: [t.definitionKeyword, t.modifier], color: '#c084fc' },
  { tag: [t.string, t.special(t.string), t.regexp], color: '#86efac' },
  { tag: [t.number, t.bool, t.null, t.atom], color: '#fbbf24' },
  { tag: [t.comment, t.lineComment, t.blockComment], color: '#6b7280', fontStyle: 'italic' },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: '#60a5fa' },
  { tag: [t.definition(t.variableName), t.definition(t.propertyName)], color: '#e5e7eb' },
  { tag: [t.typeName, t.className], color: '#e5c07b' },
  { tag: t.tagName, color: '#f87171' },
  { tag: [t.propertyName, t.attributeName], color: '#7dd3fc' },
  { tag: [t.operator, t.punctuation, t.bracket], color: '#9ca3af' },
  { tag: t.invalid, color: '#fecaca' },
]);

const theme = EditorView.theme(
  {
    '&': {
      height: '100%',
      backgroundColor: 'var(--unity-darkest)',
      color: '#e5e7eb',
      fontSize: '13px',
    },
    '&.cm-focused': { outline: 'none' },
    '.cm-scroller': {
      fontFamily: 'var(--font-mono)',
      lineHeight: '1.65',
      overflow: 'auto',
    },
    '.cm-content': { padding: '12px 0', caretColor: '#fff' },
    '.cm-line': { padding: '0 16px' },
    '.cm-cursor, .cm-dropCursor': { borderLeftColor: '#fff', borderLeftWidth: '2px' },
    '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, ::selection': {
      backgroundColor: 'rgba(96, 165, 250, 0.35)',
    },
    '.cm-activeLine': { backgroundColor: 'rgba(255, 255, 255, 0.035)' },
    '.cm-specialChar': { color: '#f87171' },

    // gutters
    '.cm-gutters': {
      backgroundColor: 'transparent',
      color: '#5b6270',
      border: 'none',
      userSelect: 'none',
    },
    '.cm-lineNumbers .cm-gutterElement': { padding: '0 8px 0 14px', minWidth: '40px', textAlign: 'right' },
    '.cm-activeLineGutter': { backgroundColor: 'rgba(255, 255, 255, 0.035)', color: '#c9d1d9' },
    '.cm-lineNumbers .cm-gutterElement.cm-error-line': {
      color: '#fecaca',
      fontWeight: '700',
      backgroundColor: 'rgba(239, 68, 68, 0.35)',
      boxShadow: 'inset 3px 0 0 #ef4444',
      cursor: 'pointer',
    },

    // folding: arrows show while the pointer is over the gutter; folded ones always
    '.cm-foldGutter .cm-gutterElement': { padding: '0 4px', cursor: 'pointer' },
    '.cm-foldGutter span': { opacity: '0', transition: 'opacity 120ms' },
    '.cm-gutters:hover .cm-foldGutter span, .cm-foldGutter span.cm-fold-closed': { opacity: '1' },
    '.cm-foldPlaceholder': {
      backgroundColor: 'rgba(255, 255, 255, 0.08)',
      border: 'none',
      color: '#9ca3af',
      padding: '0 6px',
      margin: '0 2px',
      borderRadius: '3px',
    },

    // brackets and indent guides
    '.cm-matchingBracket': { backgroundColor: 'rgba(255, 255, 255, 0.15)', outline: 'none' },
    '.cm-nonmatchingBracket': { backgroundColor: 'rgba(239, 68, 68, 0.3)', outline: 'none' },
    '.cm-indent-guides': {
      backgroundImage:
        'repeating-linear-gradient(to right, rgba(255, 255, 255, 0.08) 0, rgba(255, 255, 255, 0.08) 1px, transparent 1px, transparent 2ch)',
      backgroundSize: 'calc(var(--indent-cols) * 1ch) 100%',
      backgroundRepeat: 'no-repeat',
      backgroundPosition: '16px 0',
    },

    // status bar
    '.cm-panels': { backgroundColor: 'var(--unity-dark)', color: 'var(--unity-text-muted)' },
    '.cm-panels-bottom': { borderTop: '1px solid var(--unity-border-light)' },
    '.cm-scroller::-webkit-scrollbar': { width: '12px', height: '12px' },
    '.cm-scroller::-webkit-scrollbar-track': { background: 'transparent' },
    '.cm-scroller::-webkit-scrollbar-corner': { background: 'transparent' },
    '.cm-scroller::-webkit-scrollbar-thumb': {
      backgroundColor: 'rgba(255, 255, 255, 0.12)',
      border: '3px solid transparent',
      backgroundClip: 'content-box',
      borderRadius: '6px',
    },
    '.cm-scroller::-webkit-scrollbar-thumb:hover': { backgroundColor: 'rgba(255, 255, 255, 0.24)' },
    '.cm-status': {
      display: 'flex',
      justifyContent: 'space-between',
      gap: '12px',
      padding: '3px 14px',
      fontFamily: 'var(--font-mono)',
      fontSize: '11px',
      userSelect: 'none',
      whiteSpace: 'pre',
    },
  },
  { dark: true },
);

/** Fold arrow: our own element so the CSS above can keep folded ones visible. */
function foldMarker(open) {
  const el = document.createElement('span');
  el.className = open ? 'cm-fold-open' : 'cm-fold-closed';
  el.textContent = open ? '⌄' : '›';
  el.title = open ? 'Fold' : 'Unfold';
  return el;
}

// ─── right-click menu ────────────────────────────────────────────────────────

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || '');
const MOD = IS_MAC ? '⌘' : 'Ctrl+';

function selectedText(state) {
  return state.selection.ranges
    .filter((r) => !r.empty)
    .map((r) => state.sliceDoc(r.from, r.to))
    .join('\n');
}

async function writeClipboard(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // Older webviews: fall back to the browser's own copy of the selection.
    document.execCommand?.('copy');
  }
}

/** The menu rows for the current editor state. 'sep' draws a divider. */
function buildMenuItems(view, wrapOn) {
  const state = view.state;
  const hasSel = state.selection.ranges.some((r) => !r.empty);
  return [
    {
      id: 'presets',
      label: 'Insert Preset',
      sub: SCRIPT_PRESET_GROUPS.map((g) => ({
        title: g.title,
        items: g.items.map((p) => ({ id: p.id, label: p.label, hint: p.hint, preset: p })),
      })),
    },
    { id: 'format', label: 'Format Document', keys: 'Shift+Alt+F' },
    'sep',
    { id: 'undo', label: 'Undo', keys: `${MOD}Z`, disabled: undoDepth(state) === 0 },
    { id: 'redo', label: 'Redo', keys: `${MOD}Y`, disabled: redoDepth(state) === 0 },
    'sep',
    { id: 'cut', label: 'Cut', keys: `${MOD}X`, disabled: !hasSel },
    { id: 'copy', label: 'Copy', keys: `${MOD}C`, disabled: !hasSel },
    { id: 'paste', label: 'Paste', keys: `${MOD}V` },
    { id: 'selectAll', label: 'Select All', keys: `${MOD}A` },
    'sep',
    { id: 'comment', label: 'Toggle Comment', keys: `${MOD}/` },
    { id: 'indent', label: 'Indent', keys: `${MOD}]` },
    { id: 'outdent', label: 'Outdent', keys: `${MOD}[` },
    'sep',
    { id: 'fold', label: 'Fold', keys: `${MOD}Shift+[` },
    { id: 'unfold', label: 'Unfold', keys: `${MOD}Shift+]` },
    { id: 'wrap', label: `${wrapOn ? '✓ ' : ''}Word Wrap`, keys: 'Alt+Z' },
  ];
}

/** Insert a preset's code at the caret (or over the selection). */
function insertPreset(view, preset) {
  const sel = view.state.selection.main;
  const r = presetInsertion({ doc: view.state.doc.toString(), from: sel.from, to: sel.to }, preset);
  view.dispatch({
    changes: { from: r.from, to: r.to, insert: r.insert },
    selection: { anchor: r.cursor },
    scrollIntoView: true,
    userEvent: 'input.paste',
  });
  return true;
}

/** Keep a flyout on screen: open it to the left or higher up when it would not fit. */
function placeFlyout(e) {
  const item = e.currentTarget;
  const sub = item.querySelector(':scope > .script-context-sub');
  if (!sub) return;
  sub.classList.remove('left');
  sub.style.top = '-5px';
  const ir = item.getBoundingClientRect();
  const sr = sub.getBoundingClientRect();
  sub.classList.toggle('left', ir.right + sr.width > window.innerWidth - 4);
  const top = Math.max(4, Math.min(ir.top - 5, window.innerHeight - 4 - sr.height));
  sub.style.top = `${top - ir.top}px`;
}

/** Run one menu row. Async only because Cut/Paste talk to the clipboard. */
async function runMenuItem(view, id) {
  switch (id) {
    case 'undo': return undo(view);
    case 'redo': return redo(view);
    case 'cut': {
      const text = selectedText(view.state);
      if (!text) return false;
      await writeClipboard(text);
      view.dispatch({ ...view.state.replaceSelection(''), scrollIntoView: true, userEvent: 'delete.cut' });
      return true;
    }
    case 'copy': {
      const text = selectedText(view.state);
      if (text) await writeClipboard(text);
      return true;
    }
    case 'paste': {
      let text = '';
      try {
        text = await navigator.clipboard.readText();
      } catch {
        return false; // clipboard access refused: Ctrl+V still works
      }
      if (!text) return false;
      view.dispatch({ ...view.state.replaceSelection(text), scrollIntoView: true, userEvent: 'input.paste' });
      return true;
    }
    case 'selectAll': return selectAll(view);
    case 'comment': return toggleComment(view);
    case 'indent': return indentMore(view);
    case 'outdent': return indentLess(view);
    case 'fold': return foldCode(view);
    case 'unfold': return unfoldCode(view);
    case 'wrap': return toggleWrap(view);
    case 'format': return formatDocument(view);
    default: return false;
  }
}

// ─── component ───────────────────────────────────────────────────────────────

export const ScriptCodeEditor = forwardRef(function ScriptCodeEditor(
  { initialCode, errorLines, compileError, scriptName, scrubMode, onChange, onScrub },
  ref,
) {
  const hostRef = useRef(null);
  const viewRef = useRef(null);
  // Callbacks live in a ref so the view is created once and never rebuilt.
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onScrubRef = useRef(onScrub);
  onScrubRef.current = onScrub;
  // Read on every mouse press, so the switch never rebuilds the view.
  const scrubModeRef = useRef(!!scrubMode);
  scrubModeRef.current = !!scrubMode;
  const errorLinesRef = useRef(errorLines);
  errorLinesRef.current = errorLines;

  // Right-click menu: { x, y, items } while open, null otherwise.
  const [menu, setMenu] = useState(null);
  const menuRef = useRef(null);
  const openMenuRef = useRef(null);
  openMenuRef.current = (x, y) => {
    const view = viewRef.current;
    if (view) setMenu({ x, y, items: buildMenuItems(view, view.state.field(wrapField)) });
  };

  const focusLine = (line) => {
    const view = viewRef.current;
    if (!view) return;
    const doc = view.state.doc;
    const target = Math.min(Math.max(1, line), doc.lines);
    const pos = doc.line(target).from;
    // Caret only (no selection): the next keystroke must not replace the line.
    view.dispatch({
      selection: { anchor: pos },
      effects: EditorView.scrollIntoView(pos, { y: 'center' }),
    });
    view.focus();
  };

  // Swap the whole text for `code` (an external file change). Only the part
  // that differs is replaced, so the cursor and scroll stay where they were
  // whenever the edit does not touch them. Undo history is kept.
  const replaceText = (code) => {
    const view = viewRef.current;
    if (!view) return;
    const change = minimalChange(view.state.doc.toString(), code);
    if (change) view.dispatch({ changes: change });
  };

  useImperativeHandle(ref, () => ({ focusLine, replaceText }), []);

  useEffect(() => {
    // Scrub drags and colour picks report through the same three callbacks.
    const scrubCallbacks = () => ({
      start: () => onScrubRef.current?.('start'),
      tick: () => onScrubRef.current?.('tick'),
      end: () => onScrubRef.current?.('end'),
    });
    const view = new EditorView({
      parent: hostRef.current,
      state: EditorState.create({
        doc: initialCode,
        extensions: [
          errorLinesField,
          wrapField,
          scriptDiagnostics(),
          scriptScrub(scrubCallbacks, () => ({ scrubMode: scrubModeRef.current })),
          scriptColourSwatches(scrubCallbacks),
          scriptSdkLanguage(),
          lineNumbers({
            domEventHandlers: {
              // Clicking a red line number jumps the caret to that line.
              mousedown(v, block) {
                const line = v.state.doc.lineAt(block.from).number;
                if (errorLinesRef.current?.has(line)) {
                  focusLine(line);
                  return true;
                }
                return false;
              },
            },
          }),
          EditorView.domEventHandlers({
            contextmenu(event, v) {
              if (event.target?.closest?.('.cm-colour-swatch')) return false;
              // Right-click outside the selection moves the caret there first.
              const pos = v.posAtCoords({ x: event.clientX, y: event.clientY });
              if (pos != null && !v.state.selection.ranges.some((r) => !r.empty && pos >= r.from && pos <= r.to)) {
                v.dispatch({ selection: { anchor: pos } });
              }
              event.preventDefault();
              openMenuRef.current?.(event.clientX, event.clientY);
              return true;
            },
          }),
          highlightActiveLineGutter(),
          foldGutter({ markerDOM: foldMarker }),
          history(),
          drawSelection(),
          dropCursor(),
          highlightActiveLine(),
          highlightSpecialChars(),
          indentOnInput(),
          bracketMatching(),
          closeBrackets(),
          scrollPastEnd(),
          indentGuides,
          statusBar(),
          EditorState.allowMultipleSelections.of(true),
          EditorState.tabSize.of(INDENT_SIZE),
          indentUnit.of(' '.repeat(INDENT_SIZE)),
          keymap.of([
            ...closeBracketsKeymap,
            ...defaultKeymap,
            ...historyKeymap,
            ...foldKeymap,
            indentWithTab,
            { key: 'Alt-z', run: toggleWrap },
            { key: 'Shift-Alt-f', run: formatDocument },
          ]),
          javascript({ jsx: true, typescript: true }),
          syntaxHighlighting(highlightStyle),
          theme,
          EditorView.contentAttributes.of({ spellcheck: 'false', autocorrect: 'off', autocapitalize: 'off' }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) onChangeRef.current?.(update.state.doc.toString());
          }),
        ],
      }),
    });
    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // The view is created once; `initialCode` is only the starting text.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keep the menu on screen once its size is known.
  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!menu || !el) return;
    const r = el.getBoundingClientRect();
    el.style.left = `${Math.max(4, Math.min(menu.x, window.innerWidth - r.width - 4))}px`;
    el.style.top = `${Math.max(4, Math.min(menu.y, window.innerHeight - r.height - 4))}px`;
  }, [menu]);

  // Close on a click elsewhere, Esc, scroll, resize or losing the window.
  // Esc is caught on the window in the capture phase, so it closes only the
  // menu and never reaches the modal's own Esc handler.
  useEffect(() => {
    if (!menu) return undefined;
    const close = () => setMenu(null);
    const onMouseDown = (e) => {
      if (!menuRef.current?.contains(e.target)) close();
    };
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        close();
      }
    };
    window.addEventListener('mousedown', onMouseDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
    window.addEventListener('wheel', close, { passive: true });
    return () => {
      window.removeEventListener('mousedown', onMouseDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('blur', close);
      window.removeEventListener('wheel', close);
    };
  }, [menu]);

  const pickMenuItem = async (item) => {
    setMenu(null);
    const view = viewRef.current;
    if (!view) return;
    await runMenuItem(view, item.id);
    view.focus();
  };

  const pickPreset = (preset) => {
    setMenu(null);
    const view = viewRef.current;
    if (!view) return;
    insertPreset(view, preset);
    view.focus();
  };

  // Push the set of error lines into the editor whenever it changes.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({ effects: setErrorLinesEffect.of(errorLines ? [...errorLines.keys()] : []) });
  }, [errorLines]);

  // Underline the compile error inline (null clears it). It is tied to the text
  // that was compiled, so the extension drops it on the next edit by itself.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    showCompileError(view, compileError ? { message: compileError, scriptName } : null);
  }, [compileError, scriptName]);

  return (
    <>
      <div className="script-cm-host" ref={hostRef} />
      {menu &&
        // In <body>: the modal's blurred backdrop would otherwise offset a fixed menu.
        createPortal(
          <div
            ref={menuRef}
            className="script-context-menu"
            style={{ left: menu.x, top: menu.y }}
            onMouseDown={(e) => e.preventDefault()}
            onContextMenu={(e) => e.preventDefault()}
          >
            {menu.items.map((item, i) =>
              item === 'sep' ? (
                <div key={`sep-${i}`} className="script-context-sep" />
              ) : (
                <div
                  key={item.id}
                  className={`script-context-item${item.disabled ? ' disabled' : ''}${item.sub ? ' has-sub' : ''}`}
                  onClick={item.sub ? undefined : () => !item.disabled && pickMenuItem(item)}
                  onMouseEnter={item.sub ? placeFlyout : undefined}
                >
                  <span>{item.label}</span>
                  <span className="script-context-key">{item.sub ? '▸' : item.keys}</span>
                  {item.sub && (
                    <div className="script-context-sub">
                      {item.sub.map((group) => (
                        <div key={group.title}>
                          <div className="script-context-group">{group.title}</div>
                          {group.items.map((sub) => (
                            <div
                              key={sub.id}
                              className={`script-context-item${sub.disabled ? ' disabled' : ''}`}
                              onClick={() => {
                                if (sub.disabled) return;
                                if (sub.preset) pickPreset(sub.preset);
                                else pickMenuItem(sub);
                              }}
                            >
                              <span>{sub.label}</span>
                              <span className="script-context-key">{sub.hint}</span>
                            </div>
                          ))}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ),
            )}
          </div>,
          document.body,
        )}
    </>
  );
});