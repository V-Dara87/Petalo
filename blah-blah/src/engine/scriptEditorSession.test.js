import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SCRUB_SAVE_INTERVAL_MS as GAP,
  createSession,
  createWorkspace,
  dockTabs,
  isDirty,
  modalScriptId,
  minimalChange,
  reduceSession,
  reduceWorkspace,
} from './scriptEditorSession.js';

const run = (state, ...events) => {
  const actions = [];
  let s = state;
  for (const e of events) {
    const r = reduceSession(s, e);
    s = r.state;
    actions.push(r.action);
  }
  return { state: s, actions };
};

// ── external change, no unsaved edits ──────────────────────────────────────

test('external change with no unsaved edits reloads silently', () => {
  const { state, actions } = run(createSession({ code: 'a' }), { type: 'external', diskCode: 'b' });
  assert.deepEqual(actions[0], { type: 'reload', code: 'b' });
  assert.equal(state.baselineCode, 'b');
  assert.equal(state.code, 'b');
  assert.equal(isDirty(state), false);
});

test('the file equal to what we know is ignored', () => {
  const { actions } = run(createSession({ code: 'a' }), { type: 'external', diskCode: 'a' });
  assert.deepEqual(actions[0], { type: 'none' });
});

test('repeated external changes each reload while the author is not editing', () => {
  const { actions, state } = run(
    createSession({ code: 'a' }),
    { type: 'external', diskCode: 'b' },
    { type: 'external', diskCode: 'c' },
  );
  assert.deepEqual(actions[1], { type: 'reload', code: 'c' });
  assert.equal(state.baselineCode, 'c');
});

// ── external change with unsaved edits ─────────────────────────────────────

test('external change with unsaved edits asks instead of reloading', () => {
  const { state, actions } = run(
    createSession({ code: 'a' }),
    { type: 'edit', code: 'mine' },
    { type: 'external', diskCode: 'theirs' },
  );
  assert.deepEqual(actions[1], { type: 'prompt', diskCode: 'theirs' });
  assert.deepEqual(state.conflict, { diskCode: 'theirs' });
  assert.equal(state.code, 'mine');
});

test('a rename alone counts as unsaved edits', () => {
  const { actions } = run(
    createSession({ code: 'a' }),
    { type: 'edit', nameDirty: true },
    { type: 'external', diskCode: 'theirs' },
  );
  assert.equal(actions[1].type, 'prompt');
});

test('repeated external changes ask only once and keep the latest disk text', () => {
  const { state, actions } = run(
    createSession({ code: 'a' }),
    { type: 'edit', code: 'mine' },
    { type: 'external', diskCode: 'v1' },
    { type: 'external', diskCode: 'v2' },
  );
  assert.equal(actions[1].type, 'prompt');
  assert.deepEqual(actions[2], { type: 'none' });
  assert.deepEqual(state.conflict, { diskCode: 'v2' });
});

test('choosing reload shows the disk version and drops my edits', () => {
  const { state, actions } = run(
    createSession({ code: 'a' }),
    { type: 'edit', code: 'mine' },
    { type: 'external', diskCode: 'theirs' },
    { type: 'resolve', choice: 'reload' },
  );
  assert.deepEqual(actions[2], { type: 'reload', code: 'theirs' });
  assert.equal(state.code, 'theirs');
  assert.equal(state.conflict, null);
  assert.equal(isDirty(state), false);
});

test('choosing overwrite asks for a save and keeps my text', () => {
  const { state, actions } = run(
    createSession({ code: 'a' }),
    { type: 'edit', code: 'mine' },
    { type: 'external', diskCode: 'theirs' },
    { type: 'resolve', choice: 'overwrite' },
  );
  assert.deepEqual(actions[2], { type: 'save' });
  assert.equal(state.code, 'mine');
  assert.equal(state.conflict, null);
});

test('resolve with nothing pending does nothing', () => {
  const { actions } = run(createSession({ code: 'a' }), { type: 'resolve', choice: 'reload' });
  assert.deepEqual(actions[0], { type: 'none' });
});

test('undoing every edit while a disk change waits reloads it without asking', () => {
  const { state, actions } = run(
    createSession({ code: 'a' }),
    { type: 'edit', code: 'mine' },
    { type: 'external', diskCode: 'theirs' },
    { type: 'edit', code: 'a' },
  );
  assert.deepEqual(actions[2], { type: 'reload', code: 'theirs' });
  assert.equal(state.conflict, null);
});

test('the file returning to the known text closes the question', () => {
  const { state, actions } = run(
    createSession({ code: 'a' }),
    { type: 'edit', code: 'mine' },
    { type: 'external', diskCode: 'theirs' },
    { type: 'external', diskCode: 'a' },
  );
  assert.deepEqual(actions[2], { type: 'none' });
  assert.equal(state.conflict, null);
});

// ── save around an external change ─────────────────────────────────────────

test('save after an external change settles the question and moves the baseline', () => {
  const { state } = run(
    createSession({ code: 'a' }),
    { type: 'edit', code: 'mine' },
    { type: 'external', diskCode: 'theirs' },
    { type: 'save-start', code: 'mine' },
    { type: 'saved', code: 'mine' },
  );
  assert.equal(state.baselineCode, 'mine');
  assert.equal(state.conflict, null);
  assert.equal(state.pendingSave, null);
  assert.equal(isDirty(state), false);
});

test('the echo of my own save is not an external change', () => {
  const { actions } = run(
    createSession({ code: 'a' }),
    { type: 'edit', code: 'mine' },
    { type: 'save-start', code: 'mine' },
    { type: 'external', diskCode: 'mine' },
  );
  assert.deepEqual(actions[2], { type: 'none' });
});

test('an external change that equals what I am showing is adopted quietly', () => {
  const { state, actions } = run(
    createSession({ code: 'a' }),
    { type: 'edit', code: 'same' },
    { type: 'external', diskCode: 'same' },
  );
  assert.equal(actions[1].type, 'reload');
  assert.equal(state.baselineCode, 'same');
  assert.equal(isDirty(state), false);
});

test('a failed write keeps the edits unsaved', () => {
  const { state } = run(
    createSession({ code: 'a' }),
    { type: 'edit', code: 'mine' },
    { type: 'save-start', code: 'mine' },
    { type: 'save-failed' },
  );
  assert.equal(state.pendingSave, null);
  assert.equal(isDirty(state), true);
});

test('a different external change during a save still asks', () => {
  const { actions } = run(
    createSession({ code: 'a' }),
    { type: 'edit', code: 'mine' },
    { type: 'save-start', code: 'mine' },
    { type: 'external', diskCode: 'theirs' },
  );
  assert.equal(actions[2].type, 'prompt');
});

// ── minimalChange ──────────────────────────────────────────────────────────

test('minimalChange replaces only the part that differs', () => {
  assert.deepEqual(minimalChange('hello world', 'hello brave world'), { from: 6, to: 6, insert: 'brave ' });
  assert.deepEqual(minimalChange('abcdef', 'abXef'), { from: 2, to: 4, insert: 'X' });
  assert.deepEqual(minimalChange('abc', ''), { from: 0, to: 3, insert: '' });
  assert.deepEqual(minimalChange('', 'abc'), { from: 0, to: 0, insert: 'abc' });
  assert.equal(minimalChange('same', 'same'), null);
});

test('minimalChange applied to the old text gives the new text', () => {
  const cases = [['aaa', 'aaaa'], ['abab', 'ab'], ['x\ny\nz', 'x\nQ\nz'], ['日本語', '日本の語']];
  for (const [o, n] of cases) {
    const c = minimalChange(o, n);
    assert.equal(o.slice(0, c.from) + c.insert + o.slice(c.to), n);
  }
});

// ── Scrub auto-save throttle ───────────────────────────────────────────────

const types = (actions) => actions.map((a) => a.type);

test('the first tick of a drag saves at once', () => {
  const { actions } = run(createSession({ code: 'a' }), { type: 'scrub-start' }, { type: 'scrub-tick', code: 'b', now: 1000 });
  assert.deepEqual(types(actions), ['none', 'autosave']);
});

test('ticks inside the interval wait for one trailing save', () => {
  const { actions } = run(
    createSession({ code: 'a' }),
    { type: 'scrub-start' },
    { type: 'scrub-tick', code: 'b', now: 1000 },
    { type: 'scrub-tick', code: 'c', now: 1020 },
    { type: 'scrub-tick', code: 'd', now: 1040 },
  );
  assert.deepEqual(types(actions), ['none', 'autosave', 'autosave-later', 'none']);
  assert.equal(actions[2].delay, GAP - 20);
});

test('the timer saves the latest value once the interval has passed', () => {
  const { actions, state } = run(
    createSession({ code: 'a' }),
    { type: 'scrub-start' },
    { type: 'scrub-tick', code: 'b', now: 1000 },
    { type: 'scrub-tick', code: 'c', now: 1020 },
    { type: 'scrub-timer', now: 1000 + GAP },
  );
  assert.equal(actions[3].type, 'autosave');
  assert.equal(state.code, 'c');
  assert.equal(state.scrub.pending, false);
});

test('a timer that fires early re-arms for the rest of the interval', () => {
  const { actions } = run(
    createSession({ code: 'a' }),
    { type: 'scrub-start' },
    { type: 'scrub-tick', code: 'b', now: 1000 },
    { type: 'scrub-tick', code: 'c', now: 1020 },
    { type: 'scrub-timer', now: 1060 },
  );
  assert.equal(actions[3].type, 'autosave-later');
  assert.equal(actions[3].delay, GAP - 60);
});

test('writes are about one per interval however many ticks arrive', () => {
  let s = reduceSession(createSession({ code: 'a' }), { type: 'scrub-start' }).state;
  let writes = 0;
  let timer = null; // the time a 'scrub-timer' is due
  for (let now = 1000; now <= 2000; now += 5) {
    if (timer !== null && now >= timer) {
      const r = reduceSession(s, { type: 'scrub-timer', now });
      s = r.state;
      timer = r.action.type === 'autosave-later' ? now + r.action.delay : null;
      if (r.action.type === 'autosave') writes += 1;
    }
    const r = reduceSession(s, { type: 'scrub-tick', code: `v${now}`, now });
    s = r.state;
    if (r.action.type === 'autosave') writes += 1;
    if (r.action.type === 'autosave-later') timer = now + r.action.delay;
  }
  assert.ok(writes >= 9 && writes <= 11, `writes=${writes}`);
});

test('release saves the final value once more', () => {
  const { actions, state } = run(
    createSession({ code: 'a' }),
    { type: 'scrub-start' },
    { type: 'scrub-tick', code: 'b', now: 1000 },
    { type: 'saved', code: 'b' },
    { type: 'scrub-tick', code: 'c', now: 1010 },
    { type: 'scrub-end', now: 1015 },
  );
  assert.equal(actions[4].type, 'autosave');
  assert.equal(state.scrub, null);
});

test('release does not save again when the value is already saved', () => {
  const { actions } = run(
    createSession({ code: 'a' }),
    { type: 'scrub-start' },
    { type: 'scrub-tick', code: 'b', now: 1000 },
    { type: 'save-start', code: 'b' },
    { type: 'scrub-end', now: 1010 },
  );
  assert.equal(actions[3].type, 'none');
});

test('a timer after release does nothing', () => {
  const { actions } = run(
    createSession({ code: 'a' }),
    { type: 'scrub-start' },
    { type: 'scrub-tick', code: 'b', now: 1000 },
    { type: 'scrub-tick', code: 'c', now: 1010 },
    { type: 'scrub-end', now: 1020 },
    { type: 'scrub-timer', now: 1100 },
  );
  assert.equal(actions[4].type, 'none');
});

test('own saves during a drag are not external changes', () => {
  const { actions } = run(
    createSession({ code: 'a' }),
    { type: 'scrub-start' },
    { type: 'scrub-tick', code: 'b', now: 1000 },
    { type: 'save-start', code: 'b' },
    { type: 'scrub-tick', code: 'c', now: 1010 },
    { type: 'external', diskCode: 'b' },
  );
  assert.equal(actions[4].type, 'none');
});

test('an external change during a drag stops auto-save and asks after release', () => {
  const { actions, state } = run(
    createSession({ code: 'a' }),
    { type: 'scrub-start' },
    { type: 'scrub-tick', code: 'b', now: 1000 },
    { type: 'external', diskCode: 'theirs' },
    { type: 'scrub-tick', code: 'c', now: 1200 },
    { type: 'scrub-timer', now: 1300 },
    { type: 'scrub-end', now: 1400 },
  );
  assert.equal(actions[2].type, 'none'); // no question during the drag
  assert.equal(actions[3].type, 'none'); // and no save over their file
  assert.equal(actions[4].type, 'none');
  assert.deepEqual(actions[5], { type: 'prompt', diskCode: 'theirs' });
  assert.deepEqual(state.conflict, { diskCode: 'theirs' });
  assert.equal(state.code, 'c');
});

test('after that question, reload and overwrite work as for any conflict', () => {
  const base = [
    { type: 'scrub-start' },
    { type: 'scrub-tick', code: 'b', now: 1000 },
    { type: 'external', diskCode: 'theirs' },
    { type: 'scrub-end', now: 1400 },
  ];
  const reload = run(createSession({ code: 'a' }), ...base, { type: 'resolve', choice: 'reload' });
  assert.deepEqual(reload.actions[4], { type: 'reload', code: 'theirs' });
  const over = run(createSession({ code: 'a' }), ...base, { type: 'resolve', choice: 'overwrite' });
  assert.deepEqual(over.actions[4], { type: 'save' });
});

test('ticks and timers without a drag are ignored', () => {
  const { actions } = run(createSession({ code: 'a' }), { type: 'scrub-tick', code: 'b', now: 1 }, { type: 'scrub-timer', now: 2 }, { type: 'scrub-end', now: 3 });
  assert.deepEqual(types(actions), ['none', 'none', 'none']);
});

test('an external change during a drag is held back even when nothing is unsaved', () => {
  const { state, actions } = run(
    createSession({ code: 'a' }),
    { type: 'scrub-start' },
    { type: 'scrub-tick', code: 'b', now: 1000 },
    { type: 'saved', code: 'b' },
    { type: 'external', diskCode: 'theirs' },
  );
  assert.deepEqual(actions[3], { type: 'none' }); // no silent reload under the pointer
  assert.equal(state.scrub.externalDisk, 'theirs');
});

// ── Workspace: open Scripts, one place each ──────────────────────────────────

const runWs = (ws, ...events) => {
  const actions = [];
  let s = ws;
  for (const e of events) {
    const r = reduceWorkspace(s, e);
    s = r.state;
    actions.push(r.action);
  }
  return { state: s, actions };
};
const ids = (ws) => dockTabs(ws).map((t) => t.scriptId);

test('opening a Script shows it as a dock tab by default', () => {
  const { state, actions } = runWs(createWorkspace(), { type: 'open', scriptId: 'a' });
  assert.deepEqual(ids(state), ['a']);
  assert.equal(state.activeDock, 'a');
  assert.equal(modalScriptId(state), null);
  assert.deepEqual(actions[0], { type: 'focus', scriptId: 'a', place: 'dock', opened: true });
});

test('several Scripts can be open as tabs, the newest is selected', () => {
  const { state } = runWs(createWorkspace(), { type: 'open', scriptId: 'a' }, { type: 'open', scriptId: 'b' });
  assert.deepEqual(ids(state), ['a', 'b']);
  assert.equal(state.activeDock, 'b');
});

test('a second open focuses the first instead of opening a copy', () => {
  const { state, actions } = runWs(
    createWorkspace(),
    { type: 'open', scriptId: 'a' },
    { type: 'open', scriptId: 'b' },
    { type: 'open', scriptId: 'a' },
  );
  assert.equal(state.tabs.length, 2);
  assert.equal(state.activeDock, 'a');
  assert.deepEqual(actions[2], { type: 'focus', scriptId: 'a', place: 'dock', opened: false });
});

test('opening a Script that is in the modal focuses the modal', () => {
  const { state, actions } = runWs(
    createWorkspace(),
    { type: 'open', scriptId: 'a', place: 'modal' },
    { type: 'open', scriptId: 'a' },
  );
  assert.equal(state.tabs.length, 1);
  assert.equal(modalScriptId(state), 'a');
  assert.deepEqual(actions[1], { type: 'focus', scriptId: 'a', place: 'modal', opened: false });
});

test('moving to the modal and back keeps unsaved edits', () => {
  const { state, actions } = runWs(
    createWorkspace(),
    { type: 'open', scriptId: 'a' },
    { type: 'dirty', scriptId: 'a', dirty: true },
    { type: 'move', scriptId: 'a', to: 'modal' },
  );
  assert.equal(modalScriptId(state), 'a');
  assert.deepEqual(ids(state), []);
  assert.equal(state.activeDock, null);
  assert.equal(state.tabs[0].dirty, true);
  assert.deepEqual(actions[2], { type: 'focus', scriptId: 'a', place: 'modal', opened: false });

  const back = reduceWorkspace(state, { type: 'move', scriptId: 'a', to: 'dock' }).state;
  assert.deepEqual(ids(back), ['a']);
  assert.equal(back.activeDock, 'a');
  assert.equal(back.tabs[0].dirty, true);
});

test('the modal holds one Script: moving another there sends the first back to the dock', () => {
  const { state } = runWs(
    createWorkspace(),
    { type: 'open', scriptId: 'a' },
    { type: 'open', scriptId: 'b' },
    { type: 'move', scriptId: 'a', to: 'modal' },
    { type: 'move', scriptId: 'b', to: 'modal' },
  );
  assert.equal(modalScriptId(state), 'b');
  assert.deepEqual(ids(state), ['a']);
  assert.equal(state.activeDock, 'a');
});

test('moving to where it already is, or an unknown Script, does nothing', () => {
  const base = runWs(createWorkspace(), { type: 'open', scriptId: 'a' }).state;
  const r1 = reduceWorkspace(base, { type: 'move', scriptId: 'a', to: 'dock' });
  assert.equal(r1.state, base);
  assert.equal(r1.action.type, 'none');
  assert.equal(reduceWorkspace(base, { type: 'move', scriptId: 'zzz', to: 'modal' }).action.type, 'none');
});

test('closing a clean tab closes it at once and selects a neighbour', () => {
  const { state, actions } = runWs(
    createWorkspace(),
    { type: 'open', scriptId: 'a' },
    { type: 'open', scriptId: 'b' },
    { type: 'close', scriptId: 'b' },
  );
  assert.deepEqual(ids(state), ['a']);
  assert.equal(state.activeDock, 'a');
  assert.deepEqual(actions[2], { type: 'closed', scriptId: 'b' });
});

test('closing a tab with unsaved changes asks first', () => {
  const { state, actions } = runWs(
    createWorkspace(),
    { type: 'open', scriptId: 'a' },
    { type: 'dirty', scriptId: 'a', dirty: true },
    { type: 'close', scriptId: 'a' },
  );
  assert.equal(state.tabs.length, 1);
  assert.equal(state.closing, 'a');
  assert.deepEqual(actions[2], { type: 'confirm-close', scriptId: 'a' });
});

test('keeping the edits cancels the close; discarding (force) closes it', () => {
  const asked = runWs(
    createWorkspace(),
    { type: 'open', scriptId: 'a' },
    { type: 'dirty', scriptId: 'a', dirty: true },
    { type: 'close', scriptId: 'a' },
  ).state;
  const kept = reduceWorkspace(asked, { type: 'cancel-close' }).state;
  assert.equal(kept.closing, null);
  assert.equal(kept.tabs.length, 1);

  const r = reduceWorkspace(asked, { type: 'close', scriptId: 'a', force: true });
  assert.equal(r.state.tabs.length, 0);
  assert.equal(r.state.closing, null);
  assert.deepEqual(r.action, { type: 'closed', scriptId: 'a' });
});

test('closing the selected tab picks the last remaining dock tab', () => {
  const { state } = runWs(
    createWorkspace(),
    { type: 'open', scriptId: 'a' },
    { type: 'open', scriptId: 'b' },
    { type: 'open', scriptId: 'c' },
    { type: 'select', scriptId: 'b' },
    { type: 'close', scriptId: 'b' },
  );
  assert.deepEqual(ids(state), ['a', 'c']);
  assert.equal(state.activeDock, 'c');
});

test('closing a background tab keeps the selected one', () => {
  const { state } = runWs(
    createWorkspace(),
    { type: 'open', scriptId: 'a' },
    { type: 'open', scriptId: 'b' },
    { type: 'close', scriptId: 'a' },
  );
  assert.equal(state.activeDock, 'b');
});

test('closing the modal Script removes it and leaves the dock tabs alone', () => {
  const { state } = runWs(
    createWorkspace(),
    { type: 'open', scriptId: 'a' },
    { type: 'open', scriptId: 'b', place: 'modal' },
    { type: 'close', scriptId: 'b' },
  );
  assert.equal(modalScriptId(state), null);
  assert.deepEqual(ids(state), ['a']);
});

test('select only works on dock tabs; dirty reports update one tab', () => {
  const base = runWs(
    createWorkspace(),
    { type: 'open', scriptId: 'a' },
    { type: 'open', scriptId: 'b', place: 'modal' },
  ).state;
  assert.equal(reduceWorkspace(base, { type: 'select', scriptId: 'b' }).state, base);
  const d = reduceWorkspace(base, { type: 'dirty', scriptId: 'a', dirty: true }).state;
  assert.equal(d.tabs.find((t) => t.scriptId === 'a').dirty, true);
  assert.equal(d.tabs.find((t) => t.scriptId === 'b').dirty, false);
  assert.equal(reduceWorkspace(d, { type: 'dirty', scriptId: 'a', dirty: true }).state, d);
});

test('a Script removed from the project closes without asking', () => {
  const { state, actions } = runWs(
    createWorkspace(),
    { type: 'open', scriptId: 'a' },
    { type: 'dirty', scriptId: 'a', dirty: true },
    { type: 'script-removed', scriptId: 'a' },
  );
  assert.equal(state.tabs.length, 0);
  assert.deepEqual(actions[2], { type: 'closed', scriptId: 'a' });
});