import { RangeSetBuilder } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType } from '@codemirror/view';
import { syntaxTree } from '@codemirror/language';
import { colourChange, findColourTargetAt, findColourTargets } from '../../engine/scriptColours';
import { createScrubChanges } from './scriptScrubExtension';

/**
 * Colour swatches for the Script Editor (ticket 07): a small swatch before
 * every `#rrggbb` string. Clicking it opens the colour picker the rest of the
 * app uses (a native colour input); picking a colour rewrites the six digits
 * in the text and the preview follows, auto-saved exactly like a Scrub.
 *
 * WHICH strings get a swatch, and how a colour is written, is
 * engine/scriptColours.js (syntax tree). This file only draws the swatch and
 * connects the picker to it. `callbacks()` returns { start, tick, end }, the
 * same ones the Scrub extension uses, so the editor's auto-save is shared.
 *
 * One picking session = one undo step. The picker reports every move while it
 * is open; a session ends when the picker commits (change), the swatch loses
 * focus, or no move has come for IDLE_END_MS. A move after that starts a new
 * session.
 */

/** A session with no new colour for this long is over (the picker may stay open). */
const IDLE_END_MS = 400;

class SwatchWidget extends WidgetType {
  constructor(hex, controller) {
    super();
    this.hex = hex.toLowerCase();
    this.controller = controller;
  }

  // Same colour = same DOM. While the picker is open the text (and so the
  // colour) changes under it; the widget must keep its input alive or the
  // picker would close in the author's face.
  eq(other) {
    return other.hex === this.hex;
  }

  toDOM(view) {
    const input = document.createElement('input');
    input.type = 'color';
    input.className = 'cm-colour-swatch';
    input.value = this.hex;
    input.title = this.hex;
    input.setAttribute('aria-label', 'Pick colour');
    const { onInput, onEnd } = this.controller;
    input.addEventListener('input', () => onInput(view, input));
    input.addEventListener('change', () => onEnd());
    input.addEventListener('blur', () => onEnd());
    return input;
  }

  updateDOM(dom) {
    dom.value = this.hex;
    dom.title = this.hex;
    return true;
  }

  // Clicks, drags and keys on the swatch belong to the swatch, not the editor.
  ignoreEvent() {
    return true;
  }
}

function buildSwatches(view, controller) {
  const builder = new RangeSetBuilder();
  let last = -1;
  for (const { from, to } of view.visibleRanges) {
    for (const target of findColourTargets(view.state, from, to)) {
      if (target.at <= last) continue; // visible ranges may touch
      last = target.at;
      builder.add(target.at, target.at, Decoration.widget({ widget: new SwatchWidget(target.text, controller), side: -1 }));
    }
  }
  return builder.finish();
}

export function scriptColourSwatches(callbacks) {
  // One picking session at a time per editor.
  let session = null; // the scrub-changes of the session in progress
  let idleTimer = null;

  const onEnd = () => {
    clearTimeout(idleTimer);
    idleTimer = null;
    if (!session) return;
    const done = session;
    session = null;
    done.finish();
    callbacks().end?.();
  };

  const onInput = (view, input) => {
    const target = findColourTargetAt(view.state, view.posAtDOM(input));
    if (!target) return;
    const change = colourChange(target, input.value);
    if (!change) return;
    if (!session) {
      session = createScrubChanges(view);
      callbacks().start?.();
    }
    session.apply(change);
    callbacks().tick?.();
    clearTimeout(idleTimer);
    idleTimer = setTimeout(onEnd, IDLE_END_MS);
  };

  const controller = { onInput, onEnd };

  const plugin = ViewPlugin.fromClass(
    class {
      constructor(view) {
        this.decorations = buildSwatches(view, controller);
      }
      update(update) {
        if (update.docChanged || update.viewportChanged || syntaxTree(update.startState) !== syntaxTree(update.state)) {
          this.decorations = buildSwatches(update.view, controller);
        }
      }
      destroy() {
        clearTimeout(idleTimer);
      }
    },
    { decorations: (v) => v.decorations },
  );

  return [
    plugin,
    EditorView.baseTheme({
      '.cm-colour-swatch': {
        width: '12px',
        height: '12px',
        padding: '0',
        margin: '0 4px 0 0',
        border: '1px solid rgba(255, 255, 255, 0.45)',
        borderRadius: '3px',
        background: 'none',
        cursor: 'pointer',
        verticalAlign: '-1px',
      },
      '.cm-colour-swatch::-webkit-color-swatch-wrapper': { padding: '0' },
      '.cm-colour-swatch::-webkit-color-swatch': { border: 'none', borderRadius: '2px' },
      '.cm-colour-swatch::-moz-color-swatch': { border: 'none', borderRadius: '2px' },
    }),
  ];
}