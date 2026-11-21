import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { X, Check, Save, FileCode, AlertCircle, ArrowLeftRight, PanelBottom, Maximize2 } from 'lucide-react';
import { getScriptError, isScriptBundlePending } from '../../engine/scriptRunner';
import {
  countScriptErrors,
  errorLinesForScript,
  explainErrorText,
  parseErrorBlocks,
} from '../../engine/scriptErrorInfo';
import { saveAndCompile } from '../../engine/scriptSave';
import { createSession, reduceSession } from '../../engine/scriptEditorSession';
import { getDefaultBinding, loadKeybindSettings, normalizeKeyEvent } from '../../services/keybindSettings';
import { ScriptCodeEditor } from './ScriptCodeEditor';
import './script-editor-modal.css';
 
// The header badge always reads "Script" — the detected runtime kind is
// internal (see detectScriptKind) and is not shown to the user.
const SCRIPT_BADGE_LABEL = 'Script';
 
// The compile caches the shared save flow reads (see engine/scriptSave.js).
const COMPILE_DEPS = { getScriptError, isScriptBundlePending };

// Long explanation of the script contracts; shown as a tooltip on the toolbar hint.
const SCRIPT_HINT_FULL =
  'Define static props = { speed: num(2.5) } (or speed: 2.5) to auto-expose interactive controls in the Inspector. '
  + 'num, bool, color, text, select, asset, font, button, group, row and Presets are always in scope. '
  + 'Motion scripts use onStart/onUpdate with a transform; React components export a function returning JSX; '
  + 'canvas components export a class with onMount/onUpdate. JSX, TypeScript, and real import statements are all supported.';

// The Scrub Mode shortcut is rebindable (Settings -> Keyboard Shortcuts).
const SCRUB_MODE_ACTION = 'toggleScrubMode';

/** Does this key press match `binding`? Cmd counts as Ctrl, like Ctrl+S here. */
function matchesBinding(e, binding) {
  if (!binding) return false;
  if (normalizeKeyEvent(e) === binding) return true;
  if (e.metaKey && !e.ctrlKey) {
    return normalizeKeyEvent({ key: e.key, ctrlKey: true, altKey: e.altKey, shiftKey: e.shiftKey, metaKey: false }) === binding;
  }
  return false;
}
 
/**
 * One Script being edited: name, code editor, errors, save. It is shown either
 * inside the modal (`variant="modal"`) or inside a dock tab (`variant="dock"`);
 * the two share everything below. Which Script is shown where is decided by the
 * workspace rules (engine/scriptEditorSession.js), not here.
 *
 * Unsaved edits live in `drafts` while the pane is not mounted: moving a Script
 * between the dock tab and the modal, or switching dock tabs, unmounts the pane
 * and the next mount picks the draft up again.
 */
export function ScriptEditorPane({
  variant = 'modal',
  onClose,
  onMove,
  onDirtyChange,
  drafts,
  script,
  onSaveScript,
  diskCode
}) {
  const isDock = variant === 'dock';
  const rootRef = useRef(null);
  // Start from the draft of an earlier mount (unsaved edits), or from the Script.
  const [draft] = useState(() => drafts?.get(script.id) ?? null);
  const [baseline, setBaseline] = useState(() => draft?.baseline ?? ({
    code: script.code || '',
    name: script.name || 'NewScript.jsx',
  }));
  const [code, setCode] = useState(draft ? draft.code : baseline.code);
  const [name, setName] = useState(draft ? draft.name : baseline.name);
  // The editor view is created once, from the text it should start with.
  const [startCode] = useState(code);
 
  // 'idle' | 'saving' | 'ok' | { error: string }
  const [saveStatus, setSaveStatus] = useState('idle');
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const editorRef = useRef(null);

  // Scrub Mode: a plain drag on a number scrubs it (Alt+drag always does).
  // It lives here, so it is remembered for as long as the editor stays open.
  const [scrubMode, setScrubMode] = useState(false);
  const [scrubBinding, setScrubBinding] = useState(
    () => loadKeybindSettings()[SCRUB_MODE_ACTION] || getDefaultBinding(SCRUB_MODE_ACTION),
  );
  useEffect(() => {
    const onRebind = (e) => {
      const bindings = e.detail || loadKeybindSettings();
      setScrubBinding(bindings[SCRUB_MODE_ACTION] || getDefaultBinding(SCRUB_MODE_ACTION));
    };
    window.addEventListener('blahblah:keybinds-changed', onRebind);
    return () => window.removeEventListener('blahblah:keybinds-changed', onRebind);
  }, []);
 
  // Dirty = the working copy differs from the last saved values. Backdrop, X,
  // Cancel and Esc all route through requestClose, which only closes
  // immediately when nothing would be lost.
  const dirty = code !== baseline.code || name !== baseline.name;

  // Tell the workspace (tab dots, close questions) and keep the draft fresh.
  useEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);
  const draftRef = useRef(null);
  draftRef.current = { code, name, baseline, dirty };
  useEffect(() => () => {
    const d = draftRef.current;
    if (!drafts) return;
    if (d.dirty) drafts.set(script.id, { code: d.code, name: d.name, baseline: d.baseline });
    else drafts.delete(script.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
 
  // Mirrors the current working copy so an in-flight save can tell whether the
  // user kept typing while it compiled (see handleSave). It is written from the
  // change handlers below — the only places code/name change — rather than
  // during render.
  const latestRef = useRef({ code, name });
 
  // The session rules (engine/scriptEditorSession.js) decide what an external
  // file change means; this component only carries out the action. `conflict`
  // is the question shown to the author while edits and a disk change collide.
  const sessionRef = useRef(null);
  if (sessionRef.current === null) {
    let session = createSession({ code: baseline.code });
    // A draft comes back as unsaved edits on top of the saved baseline.
    if (draft) {
      session = reduceSession(session, { type: 'edit', code: draft.code, nameDirty: draft.name !== draft.baseline.name }).state;
    }
    sessionRef.current = session;
  }
  const [conflict, setConflict] = useState(null);
  const handleSaveRef = useRef(null);
  const autosaveRef = useRef(null);
  const feedSessionRef = useRef(null);
  const feedSession = useCallback((event) => {
    const { state, action } = reduceSession(sessionRef.current, event);
    sessionRef.current = state;
    setConflict(state.conflict);
    if (action.type === 'reload') {
      // Adopt the disk text: it becomes the saved baseline AND the shown text.
      setBaseline((b) => ({ ...b, code: action.code }));
      editorRef.current?.replaceText(action.code);
    } else if (action.type === 'save') {
      handleSaveRef.current?.();
    } else if (action.type === 'autosave') {
      autosaveRef.current?.();
    } else if (action.type === 'autosave-later') {
      setTimeout(() => feedSessionRef.current?.({ type: 'scrub-timer', now: Date.now() }), action.delay);
    }
  }, []);
  feedSessionRef.current = feedSession;
 
  // Any edit clears the previous save outcome: the button goes back to
  // "Save & Compile Code" and the stale red compile box is hidden.
  const baselineNameRef = useRef(baseline.name);
  const handleCodeChange = useCallback((value) => {
    latestRef.current = { ...latestRef.current, code: value };
    setCode(value);
    setSaveStatus('idle');
    feedSession({ type: 'edit', code: value });
  }, [feedSession]);
  const handleNameChange = useCallback((value) => {
    latestRef.current = { ...latestRef.current, name: value };
    setName(value);
    setSaveStatus('idle');
    feedSession({ type: 'edit', nameDirty: value !== baselineNameRef.current });
  }, [feedSession]);
 
  const requestClose = useCallback(() => {
    if (dirty) {
      setConfirmDiscard(true);
      return;
    }
    onClose();
  }, [dirty, onClose]);
 
  // Save = write the file, then compile (shared flow: engine/scriptSave.js).
  const handleSave = useCallback(async () => {
    setSaveStatus('saving');
    const saved = { code, name };
    feedSession({ type: 'save-start', code });
    const result = await saveAndCompile({
      scriptId: script.id,
      name,
      code,
      onSaveScript,
      // The file is on disk once the write resolves. Move the baseline NOW,
      // even when the compile fails, so closing does not ask "Discard unsaved
      // changes?" for code that WAS saved. A compile error is still shown in
      // the red box below.
      onWritten: () => {
        baselineNameRef.current = saved.name;
        setBaseline(saved);
        feedSession({ type: 'saved', code: saved.code });
      },
      deps: COMPILE_DEPS,
    });
    if (!result.written) {
      // The disk write failed, so the working copy really is still unsaved.
      feedSession({ type: 'save-failed' });
      setSaveStatus({ error: result.error });
      return;
    }
    // If the user kept editing while the compile ran, the status stays 'idle'
    // and the next save decides.
    if (latestRef.current.code !== saved.code || latestRef.current.name !== saved.name) return;
    const { outcome } = result;
    setSaveStatus(outcome.ok ? 'ok' : { error: outcome.error });
  }, [onSaveScript, script.id, name, code, feedSession]);
  handleSaveRef.current = handleSave;
 
  // Scrub auto-save: write + compile so the preview follows the drag, using
  // the SAVED name (an unsaved rename must not happen mid-drag). One save runs
  // at a time; ticks that arrive meanwhile are folded into one more save of
  // the latest text. The outcome is not shown: a number edit cannot create a
  // syntax error, and the Save button keeps meaning "my own save".
  const autosaveBusyRef = useRef(false);
  const autosaveAgainRef = useRef(false);
  autosaveRef.current = async () => {
    if (autosaveBusyRef.current) {
      autosaveAgainRef.current = true;
      return;
    }
    autosaveBusyRef.current = true;
    try {
      do {
        autosaveAgainRef.current = false;
        const toSave = latestRef.current.code;
        const savedName = baselineNameRef.current;
        feedSession({ type: 'save-start', code: toSave });
        const result = await saveAndCompile({
          scriptId: script.id,
          name: savedName,
          code: toSave,
          onSaveScript,
          onWritten: () => {
            setBaseline((b) => ({ ...b, code: toSave }));
            feedSession({ type: 'saved', code: toSave });
          },
          deps: COMPILE_DEPS,
        });
        if (!result.written) feedSession({ type: 'save-failed' });
      } while (autosaveAgainRef.current);
    } finally {
      autosaveBusyRef.current = false;
    }
  };
 
  const handleScrub = useCallback((phase) => {
    if (phase === 'start') feedSession({ type: 'scrub-start' });
    else if (phase === 'tick') feedSession({ type: 'scrub-tick', code: latestRef.current.code, now: Date.now() });
    else feedSession({ type: 'scrub-end', now: Date.now() });
  }, [feedSession]);
 
  // The file as the project sees it (hot-reload from VS Code, AI tools). Every
  // change goes through the session rules: silent reload, or ask.
  useEffect(() => {
    if (typeof diskCode === 'string') feedSession({ type: 'external', diskCode });
  }, [diskCode, feedSession]);
 
  // Keyboard: Ctrl/Cmd+S saves, Esc closes the modal (through the dirty check),
  // the Scrub Mode shortcut flips the switch. The modal listens on the document
  // so the shortcuts work whichever control inside it has focus. A dock tab
  // listens only inside itself, so it never grabs keys meant for other panels,
  // and Esc does nothing there.
  useEffect(() => {
    const target = isDock ? rootRef.current : document;
    if (!target) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        if (isDock) return;
        // Esc while an IME is composing cancels the composition, not the modal.
        if (e.isComposing) return;
        e.preventDefault();
        e.stopPropagation();
        requestClose();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S')) {
        e.preventDefault();
        e.stopPropagation();
        handleSave();
        return;
      }
      if (!e.isComposing && !e.repeat && matchesBinding(e, scrubBinding)) {
        e.preventDefault();
        e.stopPropagation();
        setScrubMode((on) => !on);
      }
    };
    target.addEventListener('keydown', onKeyDown, true);
    return () => target.removeEventListener('keydown', onKeyDown, true);
  }, [requestClose, handleSave, scrubBinding, isDock]);
 
  const errorMessage = saveStatus && typeof saveStatus === 'object' ? saveStatus.error : null;
  const errorCount = errorMessage ? countScriptErrors(errorMessage) : 0;
 
  // What to show in the red box and gutter. A save's result wins; otherwise a
  // script that already had an error when the editor opened shows it right
  // away, for as long as the text is still the code that error belongs to.
  const shownError = errorMessage || (code === baseline.code ? getScriptError(code) : null);
 
  // Lines the error points at (1-based line → messages), for the gutter. The
  // name used to match is the SAVED one: a rename that has not been saved yet
  // does not change what the compiler reported.
  const errorLines = useMemo(
    () => errorLinesForScript(shownError, baseline.name),
    [shownError, baseline.name],
  );
  const errorHint = useMemo(() => {
    if (!shownError) return null;
    return explainErrorText(parseErrorBlocks(shownError)[0]?.text) || explainErrorText(shownError);
  }, [shownError]);
 
  /** Put the caret at the start of a line and scroll it into view. */
  const jumpToLine = useCallback((line) => editorRef.current?.focusLine(line), []);
 
  // After a save that failed, take the user straight to the first bad line.
  const firstErrorLine = errorMessage && errorLines.size > 0 ? Math.min(...errorLines.keys()) : null;
  useEffect(() => {
    if (firstErrorLine !== null) jumpToLine(firstErrorLine);
    // Only when a new failed save lands — not on every keystroke/scroll.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [errorMessage]);
 
  const moveButton = onMove ? (
    <button
      type="button"
      className="script-move-btn"
      onClick={onMove}
      title={isDock ? 'Open in a large window (keeps unsaved edits)' : 'Move to the dock tab, next to the preview (keeps unsaved edits)'}
    >
      {isDock ? <Maximize2 size={12} /> : <PanelBottom size={12} />}
      <span>{isDock ? 'Move to window' : 'Move to dock'}</span>
    </button>
  ) : null;

  const titleEdit = (
    <div className="script-title-edit">
      <input
        type="text"
        className="script-name-input"
        value={name}
        style={{ width: `${Math.min(40, Math.max(14, name.length + 2))}ch` }}
        spellCheck={false}
        onChange={(e) => handleNameChange(e.target.value)}
        placeholder="MyComponent.jsx"
      />
      <span className="script-badge">{SCRIPT_BADGE_LABEL}</span>
      {dirty && <span className="script-dirty-dot" title="Unsaved changes">●</span>}
    </div>
  );

  const saveLabel =
    saveStatus === 'saving'
      ? 'Compiling…'
      : saveStatus === 'ok'
        ? 'Saved'
        : errorMessage
          ? `Saved · ${errorCount} error${errorCount === 1 ? '' : 's'}`
          : 'Save & Compile';

  const saveButton = (
    <button
      type="button"
      className={`script-save-btn${saveStatus === 'ok' ? ' ok' : ''}${errorMessage ? ' has-error' : ''}`}
      onClick={handleSave}
      disabled={saveStatus === 'saving'}
      title="Save and compile (Ctrl+S)"
    >
      {saveStatus === 'ok' ? <Check size={13} /> : <Save size={13} />}
      <span>{saveLabel}</span>
      <kbd>Ctrl S</kbd>
    </button>
  );

  const paneBody = (
    <div className={`modal-body script-modal-body${isDock ? ' script-dock-body' : ''}`}>
      {isDock && (
        <div className="script-dock-titlebar">
          <FileCode size={14} className="text-emerald" />
          {titleEdit}
          {moveButton}
        </div>
      )}

      <div className="script-toolbar">
        <span className="script-hint" title={SCRIPT_HINT_FULL}>
          <code>static props = &#123; speed: num(2.5) &#125;</code> adds controls to the Inspector
        </span>
        <div className="script-toolbar-actions">
          <button
            type="button"
            className={`script-scrub-toggle${scrubMode ? ' on' : ''}`}
            aria-pressed={scrubMode}
            onClick={() => setScrubMode((on) => !on)}
            title={`Scrub Mode (${scrubBinding}): while it is on, a plain drag on a number changes it. Alt+drag always does, in both modes. With it off, a plain drag selects text.`}
          >
            <ArrowLeftRight size={12} />
            <span>Scrub</span>
            <span className="script-scrub-state">{scrubMode ? 'ON' : 'OFF'}</span>
          </button>
          {saveButton}
        </div>
      </div>

      {conflict && (
        <div className="script-discard-bar script-conflict-bar">
          <span>This file was changed outside the app. Reload it (your edits are lost) or overwrite it with your version?</span>
          <div className="script-discard-actions">
            <button className="unity-btn unity-btn-secondary" onClick={() => feedSession({ type: 'resolve', choice: 'reload' })}>
              Reload (discard mine)
            </button>
            <button className="unity-btn unity-btn-primary" onClick={() => feedSession({ type: 'resolve', choice: 'overwrite' })}>
              Overwrite (keep mine)
            </button>
          </div>
        </div>
      )}

      {confirmDiscard && (
        <div className="script-discard-bar">
          <span>Discard unsaved changes?</span>
          <div className="script-discard-actions">
            <button className="unity-btn unity-btn-secondary" onClick={() => setConfirmDiscard(false)}>
              Keep editing
            </button>
            <button className="unity-btn unity-btn-danger-text" onClick={onClose}>
              Discard
            </button>
          </div>
        </div>
      )}

      <div className={`script-editor-wrap${scrubMode ? ' scrub-on' : ''}`}>
        <ScriptCodeEditor
          ref={editorRef}
          initialCode={startCode}
          errorLines={errorLines}
          compileError={shownError}
          scriptName={baseline.name}
          scrubMode={scrubMode}
          onChange={handleCodeChange}
          onScrub={handleScrub}
        />
      </div>

      {shownError && (
        <div className="script-compile-error">
          <div className="script-problems-head">
            <AlertCircle size={12} />
            <span>Problems</span>
            <span className="script-problems-count">{countScriptErrors(shownError) || 1}</span>
          </div>
          <div className="script-compile-error-body">
            {errorHint && <div className="script-compile-error-hint">💡 {errorHint}</div>}
            <pre>{shownError}</pre>
          </div>
        </div>
      )}
    </div>
  );

  if (isDock) {
    return <div className="script-dock-pane" ref={rootRef}>{paneBody}</div>;
  }
  return (
    <div className="modal-backdrop" onClick={requestClose} ref={rootRef}>
      <div className="modal-card script-modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="modal-title-group">
            <FileCode size={18} className="text-emerald" />
            {titleEdit}
            {moveButton}
          </div>
          <button className="close-btn" onClick={requestClose}>
            <X size={16} />
          </button>
        </div>
        {paneBody}
      </div>
    </div>
  );
}