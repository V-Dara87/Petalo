import { memo, useCallback, useMemo } from 'react';
import { FileCode, X } from 'lucide-react';
import { ScriptEditorPane } from '../components/modals/ScriptEditorPane';
import '../components/modals/script-editor-modal.css';
import { useEditorSelector } from '../hooks/editorStore';
import { useScriptEditorWorkspaceContext } from './ScriptEditorWorkspaceContext';

/** One tab of the strip. Its own component so its callbacks can carry the Script id. */
const ScriptTab = memo(function ScriptTab({ scriptId, name, dirty, active, onSelect, onClose }) {
  return (
    <div
      className={`script-tab${active ? ' active' : ''}`}
      role="tab"
      aria-selected={active}
      onClick={() => onSelect(scriptId)}
      onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); onClose(scriptId); } }}
      title={name}
    >
      <FileCode size={12} />
      <span className="script-tab-name">{name}</span>
      {dirty && <span className="script-dirty-dot" title="Unsaved changes">●</span>}
      <button
        type="button"
        className="script-tab-close"
        title="Close"
        onClick={(e) => { e.stopPropagation(); onClose(scriptId); }}
      >
        <X size={11} />
      </button>
    </div>
  );
});

/**
 * The Script Editor as a dock tab: a strip of the Scripts open in the dock and
 * the editor of the selected one. Everything about which Script is open where
 * comes from the workspace (App-level), so this panel can be closed and reopened
 * without losing the open tabs.
 */
export const ScriptEditorDockPanel = memo(function ScriptEditorDockPanel() {
  const ws = useScriptEditorWorkspaceContext();
  const scripts = useEditorSelector((s) => s.scripts);
  const onSaveScript = ws?.onSaveScript;
  const byId = useMemo(() => new Map((scripts || []).map((s) => [s.id, s])), [scripts]);

  const { moveScript, setDirty } = ws ?? {};
  const activeId = ws?.workspace.activeDock ?? null;
  const handleMove = useCallback(() => moveScript?.(activeId, 'modal'), [moveScript, activeId]);
  const handleDirty = useCallback((dirty) => setDirty?.(activeId, dirty), [setDirty, activeId]);
  const handleForceClose = useCallback(() => ws?.forceClose(activeId), [ws, activeId]);

  if (!ws) return null;
  const tabs = ws.dockTabs;
  const active = activeId ? byId.get(activeId) : null;
  const closing = ws.workspace.closing;
  const closingName = closing ? byId.get(closing)?.name : null;

  if (tabs.length === 0) {
    return (
      <div className="dock-panel-root script-dock-empty">
        <FileCode size={22} />
        <div>No Script is open.</div>
        <div className="script-dock-empty-hint">Open one from the Project panel or the Inspector.</div>
      </div>
    );
  }

  return (
    <div className="dock-panel-root script-dock-root">
      <div className="script-tabs" role="tablist">
        {tabs.map((t) => (
          <ScriptTab
            key={t.scriptId}
            scriptId={t.scriptId}
            name={byId.get(t.scriptId)?.name || 'Script'}
            dirty={t.dirty}
            active={t.scriptId === activeId}
            onSelect={ws.selectTab}
            onClose={ws.requestClose}
          />
        ))}
      </div>

      {closing && (
        <div className="script-discard-bar script-dock-close-bar">
          <span>Discard unsaved changes to {closingName || 'this Script'}?</span>
          <div className="script-discard-actions">
            <button className="unity-btn unity-btn-secondary" onClick={ws.cancelClose}>
              Keep editing
            </button>
            <button className="unity-btn unity-btn-danger-text" onClick={() => ws.forceClose(closing)}>
              Discard
            </button>
          </div>
        </div>
      )}

      {active && (
        <ScriptEditorPane
          // Switching tabs gives the next Script its own editor (and draft).
          key={active.id}
          variant="dock"
          script={active}
          diskCode={active.code}
          onSaveScript={onSaveScript}
          drafts={ws.drafts}
          onMove={handleMove}
          onDirtyChange={handleDirty}
          onClose={handleForceClose}
        />
      )}
    </div>
  );
});