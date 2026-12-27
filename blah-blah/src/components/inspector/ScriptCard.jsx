import { confirmDialog } from '../../utils/confirmDialog';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, Clock, Trash2, FileCode, Check, Copy, ClipboardPaste, RotateCcw } from 'lucide-react';
import {
  extractScriptProps,
  getScriptError,
  getScriptPropsWarnings,
  detectScriptKind,
  isScriptBundlePending,
  isScriptDisabled,
  resetScriptDisabled,
} from '../../engine/scriptRunner';
import { invokeScriptAction } from '../../engine/scriptActions';
import { requestConsoleFocus } from '../../engine/scriptConsole';
import { summarizeScriptError } from '../../engine/scriptErrorInfo';
import { InspectorFieldList, getFieldDefault } from './InspectorField';
import { InspectorCardHeader } from './InspectorCardHeader';
import './script-card.css';
 
// Every script is shown to the user simply as a "Script" — the runtime kind
// (react / canvas / motion / shader) is detected from the code by
// detectScriptKind and used for LOGIC only, never surfaced in the UI.
const SCRIPT_META = { icon: FileCode, className: 'text-emerald', label: 'Script' };
export const scriptKindMeta = () => SCRIPT_META;
 
const cloneValue = (v) => (v !== null && typeof v === 'object' ? JSON.parse(JSON.stringify(v)) : v);
 
// Module-level so a copy survives selecting another clip / another script card.
// Holds { props, types } for the last "Copy properties".
let scriptPropsClipboard = null;
 
/** How long a button's result / error stays on screen, in ms. */
const ACTION_FEEDBACK_MS = 2500;
 
/**
 * One card per attached ScriptComponent (there can be several on the same
 * entity). Pulled out of UnityInspector.jsx (Step 9) — Add Component lists
 * every script once (tagged with its kind); the runtime dispatches each
 * attached script by its detected contract, so a script written as a React
 * component, a Canvas component, or a motion script always runs correctly,
 * and a half-written script ('unknown') is never hidden while being written.
 *
 * The card also hosts script *actions*: a prop declared as
 * `{ type: 'button', action: 'bake' }` (or any field carrying a `button`
 * attribute) calls that method on the script — see engine/scriptActions.js for
 * which object the method runs on, and the ScriptDocs modal for the attribute
 * reference.
 */
export function ScriptCard({
  scriptComp,
  scripts,
  isOpen,
  onToggle,
  dragOverCompType,
  handleCardDragStart,
  handleCardDragOver,
  handleCardDrop,
  handleCardDragEnd,
  removeComponent,
  onOpenScriptEditor,
  resolveComponentValues,
  updateScriptProps,
  setScriptProps,
  updateScriptComp,
  selectedEntity,
  currentTime,
  onUpdateEntity,
  entities,
  mediaAssets,
  tracks = [],
  // Project framerate, passed down from UnityInspector. Used for the timing
  // context a script action receives; falls back to 30 only if a caller
  // doesn't provide it (older integrations/tests).
  fps = 30,
}) {
  const scriptDef = scripts.find(
    (s) =>
      s.id === scriptComp.scriptId ||
      s.name === scriptComp.scriptName ||
      s.name === `${scriptComp.scriptName}.jsx` ||
      s.id === `script-${scriptComp.scriptName}`
  );
  const dragKey = `script:${scriptComp.scriptId}`;
 
  // A background compile finishing does NOT change the `scripts` array, so
  // without this the "Compiling…" badge (and a fresh error) could linger
  // until some unrelated re-render. Tick on the engine's recompiled event and
  // recompute the derived schema/error/pending state from it.
  const [recompiledTick, setRecompiledTick] = useState(0);
  useEffect(() => {
    const handler = () => setRecompiledTick((t) => t + 1);
    window.addEventListener('blahblah:scripts-recompiled', handler);
    return () => window.removeEventListener('blahblah:scripts-recompiled', handler);
  }, []);
 
  const { kind, fields, scriptError, bundlePending, propsWarnings, paused } = useMemo(() => ({
    kind: scriptDef ? detectScriptKind(scriptDef.code) : 'unknown',
    fields: scriptDef ? extractScriptProps(scriptDef.code) : [],
    scriptError: scriptDef ? getScriptError(scriptDef.code) : null,
    bundlePending: scriptDef ? isScriptBundlePending(scriptDef.code) : false,
    propsWarnings: scriptDef ? getScriptPropsWarnings(scriptDef.code) : [],
    // The freeze guard disables a script that repeatedly blows its per-method
    // time budget; the card is where the user un-pauses it.
    paused: scriptDef ? isScriptDisabled(scriptDef.code) : false,
  }), [scriptDef, recompiledTick]);
  const Meta = scriptKindMeta(kind);
  const isEnabled = scriptComp.enabled !== false;
  // Buttons are actions, not values, so they don't count as "properties".
  const propCount = fields.filter((f) => f.type !== 'button').length;
 
  // The raw error can be many lines of compiler output — far too much for a
  // narrow Inspector. The badge shows a one-line summary and leaves the full
  // text to the Console.
  const errorSummary = useMemo(
    () => (scriptError ? summarizeScriptError(scriptError) : null),
    [scriptError],
  );
  const handleViewError = useCallback(() => {
    requestConsoleFocus({ scriptName: scriptDef?.name || scriptComp.scriptName });
  }, [scriptDef, scriptComp.scriptName]);
 
  // Re-enable = clear the disabled flag and its strike counters, then re-render
  // through the same event the engine uses when a compile lands.
  const handleReenable = useCallback(() => {
    if (!scriptDef) return;
    resetScriptDisabled(scriptDef.code);
    window.dispatchEvent(new CustomEvent('blahblah:scripts-recompiled'));
  }, [scriptDef]);
 
  // Resolved once, for the fields and for the action context: a button must see
  // exactly the values the fields show (refs resolved, defaults applied).
  const values = resolveComponentValues(`script:${scriptComp.scriptId}`, scriptComp.props);
 
  // Copy / Paste / Reset for the script's whole prop set (header buttons, same
  // idea as the Transform card). Buttons are actions, not values, so they are
  // never copied or reset. Writes go through setScriptProps (a static write,
  // like a button action): pasting or resetting is not an edit at the playhead,
  // so it must not author keyframes.
  const valueFields = useMemo(() => fields.filter((f) => f.type !== 'button'), [fields]);
 
  const handleCopyProps = () => {
    const props = {};
    const types = {};
    valueFields.forEach((f) => {
      props[f.name] = cloneValue(values?.[f.name] ?? getFieldDefault(f));
      types[f.name] = f.type;
    });
    scriptPropsClipboard = { props, types };
    navigator.clipboard?.writeText(JSON.stringify(props, null, 2)).catch(() => {});
  };
 
  // Only props that exist here with the SAME type are applied, so pasting
  // from a different script copies the overlap instead of corrupting values.
  const handlePasteProps = () => {
    if (!scriptPropsClipboard) return;
    const patch = {};
    valueFields.forEach((f) => {
      const { props, types } = scriptPropsClipboard;
      if (f.name in props && types[f.name] === f.type) patch[f.name] = cloneValue(props[f.name]);
    });
    if (Object.keys(patch).length > 0) setScriptProps?.(scriptComp.scriptId, patch);
  };
 
  const handleResetProps = async () => {
    if (valueFields.length === 0) return;
    const label = scriptComp.scriptName || 'this script';
    if (!(await confirmDialog(`Reset all properties of "${label}" to their defaults?`, { okLabel: 'Reset' }))) return;
    const patch = {};
    valueFields.forEach((f) => { patch[f.name] = getFieldDefault(f); });
    setScriptProps?.(scriptComp.scriptId, patch);
  };
 
  const [feedback, setFeedback] = useState(null);
  const feedbackTimer = useRef(null);
 
  const showFeedback = useCallback((next) => {
    setFeedback(next);
    if (feedbackTimer.current) clearTimeout(feedbackTimer.current);
    if (next) feedbackTimer.current = setTimeout(() => setFeedback(null), ACTION_FEEDBACK_MS);
  }, []);
 
  useEffect(() => () => {
    if (feedbackTimer.current) clearTimeout(feedbackTimer.current);
  }, []);
 
  /**
   * Run one script action. Props written by the action go through
   * `setScriptProps` (a static write), not `updateScriptProps` — a click is not
   * an edit at the playhead, so it must not author a keyframe.
   */
  const handleAction = useCallback((action) => {
    if (!scriptDef || scriptError) {
      showFeedback({ action, ok: false, error: scriptError || 'script is not available' });
      return;
    }
 
    const localTime = Math.max(0, currentTime - (selectedEntity?.startTime || 0));
    showFeedback({ action, ok: true, pending: true });
 
    invokeScriptAction({
      scriptCode: scriptDef.code,
      action,
      props: values,
      entityId: selectedEntity?.id,
      scriptId: scriptComp.scriptId,
      entity: selectedEntity,
      setProp: (name, value) => setScriptProps?.(scriptComp.scriptId, { [name]: value }),
      setProps: (patch) => setScriptProps?.(scriptComp.scriptId, patch),
      timing: {
        time: localTime,
        frame: Math.round(localTime * fps),
        fps,
        duration: scriptComp.duration ?? selectedEntity?.duration,
      },
    }).then((result) => {
      showFeedback({
        action,
        ok: result.ok,
        error: result.ok ? null : result.error,
      });
    });
  }, [
    scriptDef, scriptError, values, scriptComp.scriptId, scriptComp.duration,
    selectedEntity, currentTime, setScriptProps, showFeedback, fps,
  ]);
 
  return (
    <div className="inspector-card script-highlight">
      <InspectorCardHeader
        icon={<Meta.icon size={13} className={Meta.className} />}
        title={scriptComp.scriptName || Meta.label}
        isOpen={isOpen}
        onToggle={onToggle}
        draggable
        isDragOver={dragOverCompType === dragKey}
        onDragStart={handleCardDragStart(dragKey)}
        onDragOver={handleCardDragOver(dragKey)}
        onDrop={handleCardDrop(dragKey)}
        onDragEnd={handleCardDragEnd}
        actions={
          <>
            <button
              type="button"
              className="card-icon-btn"
              title="Copy property values"
              aria-label="Copy property values"
              disabled={valueFields.length === 0}
              onClick={handleCopyProps}
            >
              <Copy size={12} />
            </button>
            <button
              type="button"
              className="card-icon-btn"
              title="Paste property values (matching names and types)"
              aria-label="Paste property values"
              disabled={valueFields.length === 0}
              onClick={handlePasteProps}
            >
              <ClipboardPaste size={12} />
            </button>
            <button
              type="button"
              className="card-icon-btn"
              title="Reset all properties to defaults"
              aria-label="Reset all properties to defaults"
              disabled={valueFields.length === 0}
              onClick={handleResetProps}
            >
              <RotateCcw size={12} />
            </button>
            <button
              type="button"
              className="edit-cs-btn"
              title="Open this script in the editor"
              onClick={() => scriptDef && onOpenScriptEditor(scriptDef)}
            >
              Edit
            </button>
            <button
              type="button"
              className="del-btn-sm"
              title="Remove this script from the clip"
              aria-label="Remove this script from the clip"
              onClick={async () => {
                const label = scriptComp.scriptName || 'this script';
                if (await confirmDialog(`Remove "${label}" from this clip?\n\nThe script file itself is kept.`, { okLabel: 'Remove' })) {
                  removeComponent('ScriptComponent', scriptComp.scriptId);
                }
              }}
            >
              <Trash2 size={11} />
            </button>
          </>
        }
      />
 
      {isOpen && (
        <div className="inspector-card-body script-card-body">
          {scriptError && errorSummary && (
            <div className="script-error-badge" title={scriptError}>
              <AlertCircle size={12} className="script-error-badge-icon" />
              <div className="script-error-badge-text">
                <span className="script-error-badge-title">{errorSummary.hint || errorSummary.headline}</span>
                <span className="script-error-badge-meta">
                  {errorSummary.count > 1 ? `${errorSummary.count} errors` : 'Error'}
                  {errorSummary.location ? ` · ${errorSummary.location}` : ''}
                </span>
              </div>
              <button type="button" className="script-error-badge-btn" onClick={handleViewError}>
                Details
              </button>
            </div>
          )}
          {paused && (
            <div className="script-paused-badge">
              <AlertCircle size={12} />
              <span>Script paused: too slow</span>
              <button className="script-reenable-btn" onClick={handleReenable}>
                Re-enable
              </button>
            </div>
          )}
          {!scriptError && bundlePending && (
            <div className="script-pending-badge">
              <Clock size={12} />
              <span>Compiling…</span>
            </div>
          )}
          {propsWarnings.length > 0 && (
            <div className="script-warning-badge">
              <AlertCircle size={12} />
              <ul>
                {propsWarnings.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            </div>
          )}
 
          {/* Script-level settings: the two ScriptComponent fields
              (not script props), kept apart from the props below. */}
          <div className="script-settings">
            <div className="script-setting">
              <label className="script-switch-label" title="Run this script on the clip">
                <span>Enabled</span>
                <input
                  type="checkbox"
                  className="inspector-switch"
                  checked={isEnabled}
                  onChange={(e) => updateScriptComp(scriptComp.scriptId, { enabled: e.target.checked })}
                />
              </label>
            </div>
 
            {/* Motion-kind scripts follow the Transform's Speed (clip-level
                rate) by default. ignoreParentSpeed is the per-script opt-out:
                when checked, this script's localTime stays on raw timeline
                time while media and sibling scripts run sped up. A
                ScriptComponent-level field (like Enabled), NOT a script prop
                — saved with the component, no migration needed (absent =
                false). Only meaningful for motion kind; react/canvas kinds
                are visual outputs driven by the caller and unaffected. */}
            {kind === 'motion' && (
              <label
                className="script-setting script-switch-label"
                title="Keep this script on raw timeline time instead of the clip's Speed"
              >
                <span>Ignore Parent Speed</span>
                <input
                  type="checkbox"
                  className="inspector-switch"
                  checked={scriptComp.ignoreParentSpeed === true}
                  onChange={(e) => updateScriptComp(scriptComp.scriptId, { ignoreParentSpeed: e.target.checked })}
                />
              </label>
            )}
          </div>
 
          <div className={`script-props${isEnabled ? '' : ' is-off'}`}>
            {fields.length > 0 && (
              <div className="script-props-header">
                <span className="script-props-title">Properties</span>
                {propCount > 0 && <span className="script-props-count">{propCount}</span>}
              </div>
            )}
            <InspectorFieldList
              fields={fields}
              values={values}
              onFieldChange={(name, v) => updateScriptProps(scriptComp.scriptId, name, v)}
              emptyHint={<>No exposed props. Add <code>static props = &#123; ... &#125;</code> to the script.</>}
              trackKey={`script:${scriptComp.scriptId}`}
              selectedEntity={selectedEntity}
              currentTime={currentTime}
              onUpdateEntity={onUpdateEntity}
              entities={entities}
              mediaAssets={mediaAssets}
              tracks={tracks}
              onAction={handleAction}
            />
          </div>
 
          {feedback && (
            <div className={`script-action-feedback ${feedback.ok ? 'is-ok' : 'is-error'}`}>
              {feedback.ok ? <Check size={11} /> : <AlertCircle size={11} />}
              <span>
                {feedback.pending
                  ? `${feedback.action}()…`
                  : feedback.ok
                    ? `${feedback.action}() ran`
                    : `${feedback.action}(): ${feedback.error}`}
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}