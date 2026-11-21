/**
 * scriptEditorSession.js — the rules of one open Script Editor, as a pure
 * state machine: `reduceSession(state, event) → { state, action }`.
 *
 * No DOM, no React, no engine imports. The editor feeds it events and carries
 * out the returned action. It covers dirty state, external file changes and the
 * auto-save of Scrub.
 *
 * The second half of the file is the WORKSPACE: which Scripts are open as
 * editor tabs and where each one is shown (dock tab or modal). It enforces
 * one place per Script. See `reduceWorkspace` below.
 *
 * State:
 *   baselineCode  the code last known to match the file (loaded or saved)
 *   code          the code in the editor right now
 *   nameDirty     the rename field differs from the saved name
 *   pendingSave   code being written right now, or null
 *   conflict      { diskCode } while the file changed on disk AND the author
 *                 has unsaved edits; the author is being asked what to do
 *   scrub         null, or while a Scrub drag lasts:
 *                 { lastSaveAt, timerArmed, pending, externalDisk }
 *
 * Events:
 *   { type: 'edit', code?, nameDirty? }   the author changed the code or name
 *   { type: 'save-start', code }          a save began
 *   { type: 'saved', code }               the file is written (compile may still fail)
 *   { type: 'save-failed' }               the write failed
 *   { type: 'external', diskCode }        the file's content, as seen in the project
 *   { type: 'resolve', choice }           'reload' (discard mine) | 'overwrite' (keep mine)
 *   { type: 'scrub-start' }               a Scrub drag began
 *   { type: 'scrub-tick', code, now }     the drag changed the code (`now` in ms)
 *   { type: 'scrub-timer', now }          a timer the session asked for fired
 *   { type: 'scrub-end', now }            the drag was released
 *
 * Actions (what the editor must do):
 *   { type: 'none' }
 *   { type: 'reload', code }              show `code` as the new text
 *   { type: 'prompt', diskCode }          ask: reload or overwrite
 *   { type: 'save' }                      save the current text now
 *   { type: 'autosave' }                  Scrub: save the current text now
 *   { type: 'autosave-later', delay }     Scrub: send 'scrub-timer' after `delay` ms
 */

/** Scrub saves at most about once per this many ms while dragging (+ once on release). */
export const SCRUB_SAVE_INTERVAL_MS = 100;

export function createSession({ code }) {
  return {
    baselineCode: code,
    code,
    nameDirty: false,
    pendingSave: null,
    conflict: null,
    scrub: null,
  };
}

export function isDirty(state) {
  return state.code !== state.baselineCode || state.nameDirty;
}

const NONE = { type: 'none' };

/** Adopt the disk text as the new baseline and show it. */
function reloadTo(state, diskCode) {
  return {
    state: { ...state, baselineCode: diskCode, code: diskCode, conflict: null },
    action: { type: 'reload', code: diskCode },
  };
}

export function reduceSession(state, event) {
  switch (event.type) {
    case 'edit': {
      const next = {
        ...state,
        code: typeof event.code === 'string' ? event.code : state.code,
        nameDirty: typeof event.nameDirty === 'boolean' ? event.nameDirty : state.nameDirty,
      };
      // The author undid every edit while a disk change was waiting: nothing
      // is at risk any more, so show the disk version without asking.
      if (next.conflict && !isDirty(next)) return reloadTo(next, next.conflict.diskCode);
      return { state: next, action: NONE };
    }

    case 'save-start':
      return { state: { ...state, pendingSave: event.code }, action: NONE };

    case 'saved':
      // A save settles everything: the file now holds our text, so any
      // pending disk-change question is answered (this is "overwrite").
      return {
        state: { ...state, baselineCode: event.code, pendingSave: null, conflict: null },
        action: NONE,
      };

    case 'save-failed':
      return { state: { ...state, pendingSave: null }, action: NONE };

    case 'external': {
      const disk = event.diskCode;
      if (typeof disk !== 'string') return { state, action: NONE };

      // The file is back to what we already know: any open question is moot.
      if (disk === state.baselineCode) {
        return { state: { ...state, conflict: null }, action: NONE };
      }
      // The echo of our own save (the project copy updates before the write ends).
      if (state.pendingSave !== null && disk === state.pendingSave) {
        return { state, action: NONE };
      }
      // During a Scrub drag nothing is shown to the author yet: auto-save
      // stops (we must not overwrite it) and the question comes after release.
      if (state.scrub) {
        return {
          state: { ...state, scrub: { ...state.scrub, externalDisk: disk } },
          action: NONE,
        };
      }

      // Someone saved exactly what we are showing: just accept it as the baseline.
      if (disk === state.code) {
        return reloadTo(state, disk);
      }
      if (!isDirty(state)) return reloadTo(state, disk);

      // Unsaved edits: ask once; later changes only update what "reload" shows.
      const alreadyAsked = state.conflict !== null;
      return {
        state: { ...state, conflict: { diskCode: disk } },
        action: alreadyAsked ? NONE : { type: 'prompt', diskCode: disk },
      };
    }

    case 'resolve': {
      if (!state.conflict) return { state, action: NONE };
      if (event.choice === 'reload') return reloadTo(state, state.conflict.diskCode);
      if (event.choice === 'overwrite') {
        return { state: { ...state, conflict: null }, action: { type: 'save' } };
      }
      return { state, action: NONE };
    }

    case 'scrub-start':
      return {
        state: {
          ...state,
          scrub: { lastSaveAt: -Infinity, timerArmed: false, pending: false, externalDisk: null },
        },
        action: NONE,
      };

    case 'scrub-tick': {
      const s = state.scrub;
      const next = { ...state, code: typeof event.code === 'string' ? event.code : state.code };
      if (!s || s.externalDisk !== null) return { state: next, action: NONE };
      const wait = s.lastSaveAt + SCRUB_SAVE_INTERVAL_MS - event.now;
      if (wait <= 0) {
        return {
          state: { ...next, scrub: { ...s, lastSaveAt: event.now, pending: false } },
          action: { type: 'autosave' },
        };
      }
      if (s.timerArmed) return { state: { ...next, scrub: { ...s, pending: true } }, action: NONE };
      return {
        state: { ...next, scrub: { ...s, pending: true, timerArmed: true } },
        action: { type: 'autosave-later', delay: wait },
      };
    }

    case 'scrub-timer': {
      const s = state.scrub;
      if (!s) return { state, action: NONE };
      const disarmed = { ...s, timerArmed: false };
      if (!s.pending || s.externalDisk !== null) return { state: { ...state, scrub: disarmed }, action: NONE };
      const wait = s.lastSaveAt + SCRUB_SAVE_INTERVAL_MS - event.now;
      if (wait > 0) {
        return {
          state: { ...state, scrub: { ...s, timerArmed: true } },
          action: { type: 'autosave-later', delay: wait },
        };
      }
      return {
        state: { ...state, scrub: { ...disarmed, lastSaveAt: event.now, pending: false } },
        action: { type: 'autosave' },
      };
    }

    case 'scrub-end': {
      const s = state.scrub;
      if (!s) return { state, action: NONE };
      const done = { ...state, scrub: null };
      // The file changed under the drag: do not save over it, ask now.
      if (s.externalDisk !== null) {
        return {
          state: { ...done, conflict: { diskCode: s.externalDisk } },
          action: { type: 'prompt', diskCode: s.externalDisk },
        };
      }
      // One last save with the final value (unless it is saved or being saved).
      if (state.code !== state.baselineCode && state.code !== state.pendingSave) {
        return { state: done, action: { type: 'autosave' } };
      }
      return { state: done, action: NONE };
    }

    default:
      return { state, action: NONE };
  }
}

/**
 * The smallest single edit that turns `oldText` into `newText`, or null when
 * they are equal. Replacing only the part that changed lets the editor keep
 * the cursor and scroll position wherever the edit does not touch them.
 *
 * @returns {{from: number, to: number, insert: string}|null}
 */
export function minimalChange(oldText, newText) {
  if (oldText === newText) return null;
  const maxPrefix = Math.min(oldText.length, newText.length);
  let start = 0;
  while (start < maxPrefix && oldText.charCodeAt(start) === newText.charCodeAt(start)) start += 1;
  let oldEnd = oldText.length;
  let newEnd = newText.length;
  while (
    oldEnd > start &&
    newEnd > start &&
    oldText.charCodeAt(oldEnd - 1) === newText.charCodeAt(newEnd - 1)
  ) {
    oldEnd -= 1;
    newEnd -= 1;
  }
  return { from: start, to: oldEnd, insert: newText.slice(start, newEnd) };
}

// ─────────────────────────────────────────────────────────────────────────────
// Workspace: the open Scripts and where each is shown.
//
// State:
//   tabs        [{ scriptId, place, dirty }] in tab order. `place` is 'dock'
//               (a tab in the dock panel) or 'modal'. A Script appears once.
//   activeDock  scriptId of the selected dock tab, or null
//   closing     scriptId waiting for "discard unsaved changes?", or null
//
// Events:
//   { type: 'open', scriptId, place? }       show a Script (default: dock tab)
//   { type: 'move', scriptId, to }           'dock' | 'modal'
//   { type: 'select', scriptId }             pick a dock tab
//   { type: 'dirty', scriptId, dirty }       the editor reports unsaved edits
//   { type: 'close', scriptId, force? }      close; asks first when dirty
//   { type: 'cancel-close' }                 "keep editing"
//   { type: 'script-removed', scriptId }     the Script left the project
//
// Actions:
//   { type: 'none' }
//   { type: 'focus', scriptId, place, opened }  bring it to the front
//                                               (`opened`: it was not open before)
//   { type: 'confirm-close', scriptId }         ask before discarding
//   { type: 'closed', scriptId }                its edits are gone: drop any draft
// ─────────────────────────────────────────────────────────────────────────────

export function createWorkspace() {
  return { tabs: [], activeDock: null, closing: null };
}

/** The tabs shown in the dock panel, in order. */
export function dockTabs(ws) {
  return ws.tabs.filter((t) => t.place === 'dock');
}

/** The Script shown in the modal, or null. */
export function modalScriptId(ws) {
  return ws.tabs.find((t) => t.place === 'modal')?.scriptId ?? null;
}

const NO_ACTION = { type: 'none' };

/** After the dock tabs changed, keep `activeDock` pointing at a real dock tab. */
function fixActive(ws, preferred) {
  const docks = dockTabs(ws);
  const keep = preferred ?? ws.activeDock;
  const activeDock = docks.some((t) => t.scriptId === keep)
    ? keep
    : docks.length > 0 ? docks[docks.length - 1].scriptId : null;
  return { ...ws, activeDock };
}

/** Put `scriptId` in `place`. The modal holds one Script: a previous one goes back to the dock. */
function place(ws, scriptId, to) {
  const tabs = ws.tabs.map((t) => {
    if (t.scriptId === scriptId) return { ...t, place: to };
    if (to === 'modal' && t.place === 'modal') return { ...t, place: 'dock' };
    return t;
  });
  return fixActive({ ...ws, tabs }, to === 'dock' ? scriptId : null);
}

export function reduceWorkspace(ws, event) {
  const find = (id) => ws.tabs.find((t) => t.scriptId === id);
  switch (event.type) {
    case 'open': {
      const existing = find(event.scriptId);
      // Already open somewhere: focus it there, never a second copy.
      if (existing) {
        const next = existing.place === 'dock' ? fixActive(ws, existing.scriptId) : ws;
        return {
          state: next,
          action: { type: 'focus', scriptId: existing.scriptId, place: existing.place, opened: false },
        };
      }
      const to = event.place === 'modal' ? 'modal' : 'dock';
      const added = { ...ws, tabs: [...ws.tabs, { scriptId: event.scriptId, place: 'dock', dirty: false }] };
      return {
        state: place(added, event.scriptId, to),
        action: { type: 'focus', scriptId: event.scriptId, place: to, opened: true },
      };
    }

    case 'move': {
      const tab = find(event.scriptId);
      const to = event.to === 'modal' ? 'modal' : 'dock';
      if (!tab || tab.place === to) return { state: ws, action: NO_ACTION };
      // `dirty` stays on the tab, so unsaved edits survive the move.
      return {
        state: place(ws, event.scriptId, to),
        action: { type: 'focus', scriptId: event.scriptId, place: to, opened: false },
      };
    }

    case 'select': {
      const tab = find(event.scriptId);
      if (!tab || tab.place !== 'dock') return { state: ws, action: NO_ACTION };
      return { state: { ...ws, activeDock: tab.scriptId }, action: NO_ACTION };
    }

    case 'dirty': {
      const tab = find(event.scriptId);
      const dirty = Boolean(event.dirty);
      if (!tab || tab.dirty === dirty) return { state: ws, action: NO_ACTION };
      return {
        state: { ...ws, tabs: ws.tabs.map((t) => (t.scriptId === tab.scriptId ? { ...t, dirty } : t)) },
        action: NO_ACTION,
      };
    }

    case 'close': {
      const tab = find(event.scriptId);
      if (!tab) return { state: ws, action: NO_ACTION };
      if (tab.dirty && !event.force) {
        return { state: { ...ws, closing: tab.scriptId }, action: { type: 'confirm-close', scriptId: tab.scriptId } };
      }
      return removeTab(ws, tab.scriptId);
    }

    case 'cancel-close':
      return { state: { ...ws, closing: null }, action: NO_ACTION };

    case 'script-removed': {
      if (!find(event.scriptId)) return { state: ws, action: NO_ACTION };
      return removeTab(ws, event.scriptId);
    }

    default:
      return { state: ws, action: NO_ACTION };
  }
}

function removeTab(ws, scriptId) {
  const tabs = ws.tabs.filter((t) => t.scriptId !== scriptId);
  const closing = ws.closing === scriptId ? null : ws.closing;
  return {
    state: fixActive({ ...ws, tabs, closing }, ws.activeDock === scriptId ? null : ws.activeDock),
    action: { type: 'closed', scriptId },
  };
}