import { ScriptEditorPane } from './ScriptEditorPane';

/**
 * The Script Editor as a modal. The editing itself lives in ScriptEditorPane,
 * shared with the dock tab (dock/ScriptEditorDockPanel.jsx).
 */
export function ScriptEditorModal({
  isOpen,
  onClose,
  onMove,
  onDirtyChange,
  drafts,
  script,
  onSaveScript,
  diskCode
}) {
  if (!isOpen || !script) return null;

  return (
    <ScriptEditorPane
      // One pane per Script: a different Script gets a fresh editor.
      key={script.id}
      variant="modal"
      onClose={onClose}
      onMove={onMove}
      onDirtyChange={onDirtyChange}
      drafts={drafts}
      script={script}
      onSaveScript={onSaveScript}
      diskCode={diskCode}
    />
  );
}