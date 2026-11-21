import { Transaction } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { isolateHistory } from '@codemirror/commands';
import { findScrubTarget } from '../../engine/scriptScrubTargets';
import { moveScrub, scrubGesture, startScrub } from '../../engine/scriptScrub';

/**
 * Scrub for the Script Editor (tickets 05 and 06): drag a number to change it.
 * Alt+drag always scrubs; while Scrub Mode is on, a plain drag scrubs too.
 *
 * The text logic is engine/scriptScrub.js, the "which number" logic is
 * engine/scriptScrubTargets.js (syntax tree). This file only connects pointer
 * events to them. `callbacks()` returns { start, tick, end }: `start` when the
 * first change of a drag is made, `tick` after every change, `end` when the
 * drag is released. A press that never changes anything (a plain click) calls
 * none of them, so a click can never trigger an auto-save.
 *
 * `options()` returns { scrubMode } and is read on every press, so the switch
 * can change without rebuilding the editor.
 *
 * In Scrub Mode a plain press on a number is a click until the pointer has
 * actually moved a step: if it is released without a change, the caret is put
 * where the press was, like any click.
 *
 * Undo: a whole drag is ONE undo step. See createScrubChanges.
 */

const READY_CLASS = 'cm-scrub-ready';

/**
 * Makes every change of one scrub (a drag, or a colour pick) ONE undo step.
 * The history joins changes that are a "typing" user event and close in time,
 * so every change is marked `input.type.scrub` and stamped with the time the
 * scrub began; the first one is isolated from earlier typing, and `finish`
 * isolates the scrub from later typing.
 *
 * Shared with the colour swatches (scriptColourExtension.js).
 */
export function createScrubChanges(view) {
  const startedAt = Date.now();
  let first = true;
  return {
    /** Dispatch one change ({from, to, insert}) as part of this scrub. */
    apply(change) {
      const annotations = [Transaction.userEvent.of('input.type.scrub'), Transaction.time.of(startedAt)];
      if (first) annotations.push(isolateHistory.of('before'));
      view.dispatch({ changes: change, annotations });
      first = false;
    },
    /** Close the undo group: typing after the scrub starts a new step. */
    finish() {
      if (!first) view.dispatch({ annotations: isolateHistory.of('full') });
    },
  };
}

/** Is the pointer really on the number, not just on the empty end of its line? */
function isOverTarget(view, target, x, y) {
  const a = view.coordsAtPos(target.from, 1);
  const b = view.coordsAtPos(target.to, -1);
  if (!a || !b) return false;
  return (
    y >= Math.min(a.top, b.top) - 1 &&
    y <= Math.max(a.bottom, b.bottom) + 1 &&
    x >= a.left - 2 &&
    x <= b.right + 2
  );
}

export function scriptScrub(callbacks, options = () => ({})) {
  let hover = null; // last pointer position over the editor, for the scrub cursor
  let dragging = false;

  /** The number under (x, y), or null. */
  const targetAtPoint = (view, x, y) => {
    const pos = view.posAtCoords({ x, y });
    if (pos === null) return null;
    const target = findScrubTarget(view.state, pos);
    return target && isOverTarget(view, target, x, y) ? target : null;
  };

  /** Show the scrub cursor while Alt is held (or Scrub Mode is on) over a number. */
  const updateCursor = (view, altKey) => {
    let ready = false;
    if ((altKey || options().scrubMode) && hover && !dragging) {
      ready = targetAtPoint(view, hover.x, hover.y) !== null;
    }
    view.contentDOM.classList.toggle(READY_CLASS, ready);
  };

  const beginDrag = (view, event, target, gesture, pressPos) => {
    let scrub = startScrub(target.text);
    if (!scrub) return;
    let range = { from: target.from, to: target.to };
    let current = target.text;
    let lastX = event.clientX;
    const changes = createScrubChanges(view);
    let began = false; // true from the first change on
    dragging = true;
    view.contentDOM.classList.remove(READY_CLASS);

    const stop = () => {
      document.removeEventListener('mousemove', onMove, true);
      document.removeEventListener('mouseup', onUp, true);
      document.body.style.cursor = '';
      dragging = false;
    };

    const onMove = (e) => {
      // The text under the drag was changed from outside (a reload): the saved
      // range no longer points at our number. Stop rather than edit elsewhere.
      if (view.state.sliceDoc(range.from, range.to) !== current) {
        stop();
        if (began) {
          changes.finish();
          callbacks().end?.();
        }
        return;
      }
      const dx = e.clientX - lastX;
      lastX = e.clientX;
      const result = moveScrub(scrub, dx, { shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey });
      scrub = result.state;
      if (result.text === current) return;
      if (!began) {
        began = true;
        document.body.style.cursor = 'ew-resize';
        callbacks().start?.();
      }
      changes.apply({ from: range.from, to: range.to, insert: result.text });
      range = { from: range.from, to: range.from + result.text.length };
      current = result.text;
      callbacks().tick?.();
    };

    const onUp = () => {
      stop();
      if (began) {
        changes.finish();
        callbacks().end?.();
      } else if (gesture === 'plain') {
        // Never moved a step: this was a click. Put the caret where it landed.
        view.dispatch({ selection: { anchor: pressPos }, userEvent: 'select.pointer' });
      }
    };

    document.addEventListener('mousemove', onMove, true);
    document.addEventListener('mouseup', onUp, true);
  };

  return [
    EditorView.domEventHandlers({
      mousedown(event, view) {
        const gesture = scrubGesture(event, !!options().scrubMode);
        if (!gesture) return false;
        const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
        if (pos === null) return false;
        const target = targetAtPoint(view, event.clientX, event.clientY);
        if (!target) return false;
        event.preventDefault(); // no text selection, no multi-cursor
        if (gesture === 'plain') view.focus(); // preventDefault also skips the focus
        beginDrag(view, event, target, gesture, pos);
        return true;
      },
      mousemove(event, view) {
        hover = { x: event.clientX, y: event.clientY };
        updateCursor(view, event.altKey);
        return false;
      },
      mouseleave(event, view) {
        hover = null;
        updateCursor(view, false);
        return false;
      },
      keydown(event, view) {
        if (event.key === 'Alt') updateCursor(view, true);
        return false;
      },
      keyup(event, view) {
        if (event.key === 'Alt') updateCursor(view, false);
        return false;
      },
    }),
    EditorView.theme({
      [`.cm-content.${READY_CLASS}`]: { cursor: 'ew-resize' },
      [`.cm-content.${READY_CLASS} .cm-line`]: { cursor: 'ew-resize' },
    }),
  ];
}