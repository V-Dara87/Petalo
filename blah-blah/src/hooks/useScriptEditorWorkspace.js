import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  createWorkspace,
  dockTabs,
  modalScriptId,
  reduceWorkspace,
} from '../engine/scriptEditorSession';

/**
 * useScriptEditorWorkspace — which Scripts are open in the Script Editor and
 * where (dock tab or modal). The rules are the pure `reduceWorkspace`
 * (engine/scriptEditorSession.js); this hook only holds the state and carries
 * out the actions: showing the dock panel, and keeping unsaved edits.
 *
 * It lives in App, outside the dock tree, so open tabs survive closing the dock
 * panel, resetting the layout, or any other layout change.
 *
 * @param {object}   opts
 * @param {Array}    opts.scripts          the project's Scripts
 * @param {Function} opts.showDockPanel    make the Script Editor dock panel visible
 */
export function useScriptEditorWorkspace({ scripts, showDockPanel }) {
  const [workspace, setWorkspace] = useState(createWorkspace);
  // Mirrors `workspace` so a handler sees the newest rules state even when it
  // runs twice before React re-renders.
  const wsRef = useRef(workspace);

  // Unsaved edits of Scripts whose editor is not on screen right now (the other
  // place, or an inactive dock tab). Only open Scripts may keep a draft, so an
  // editor that unmounts because its tab was discarded cannot bring it back.
  const draftsRef = useRef(new Map());
  const drafts = useMemo(() => ({
    get: (id) => draftsRef.current.get(id) ?? null,
    set: (id, draft) => {
      if (wsRef.current.tabs.some((t) => t.scriptId === id)) draftsRef.current.set(id, draft);
    },
    delete: (id) => { draftsRef.current.delete(id); },
  }), []);

  const dispatch = useCallback((event) => {
    const { state, action } = reduceWorkspace(wsRef.current, event);
    wsRef.current = state;
    setWorkspace(state);
    if (action.type === 'closed') draftsRef.current.delete(action.scriptId);
    // A Script that was not open starts from the file, not from an old draft.
    if (action.type === 'focus' && action.opened) draftsRef.current.delete(action.scriptId);
    if (action.type === 'focus' && action.place === 'dock') showDockPanel?.();
    return action;
  }, [showDockPanel]);

  const openScript = useCallback((script, place) => {
    if (script?.id) dispatch({ type: 'open', scriptId: script.id, place });
  }, [dispatch]);
  const moveScript = useCallback((scriptId, to) => dispatch({ type: 'move', scriptId, to }), [dispatch]);
  const selectTab = useCallback((scriptId) => dispatch({ type: 'select', scriptId }), [dispatch]);
  const setDirty = useCallback((scriptId, dirty) => dispatch({ type: 'dirty', scriptId, dirty }), [dispatch]);
  /** Ask first when the Script has unsaved edits. */
  const requestClose = useCallback((scriptId) => dispatch({ type: 'close', scriptId }), [dispatch]);
  /** Close now (the editor already asked, or the author chose Discard). */
  const forceClose = useCallback((scriptId) => dispatch({ type: 'close', scriptId, force: true }), [dispatch]);
  const cancelClose = useCallback(() => dispatch({ type: 'cancel-close' }), [dispatch]);

  // A Script that left the project closes its editor without asking.
  const scriptIds = useMemo(() => new Set((scripts || []).map((s) => s.id)), [scripts]);
  useEffect(() => {
    for (const tab of wsRef.current.tabs) {
      if (!scriptIds.has(tab.scriptId)) dispatch({ type: 'script-removed', scriptId: tab.scriptId });
    }
  }, [scriptIds, dispatch]);

  const tabsInDock = useMemo(() => dockTabs(workspace), [workspace]);
  const modalId = modalScriptId(workspace);
  // One object that keeps its identity until the workspace changes, so the
  // context it feeds does not re-render the dock panel for unrelated renders.
  return useMemo(() => ({
    workspace,
    dockTabs: tabsInDock,
    modalScriptId: modalId,
    drafts,
    openScript,
    moveScript,
    selectTab,
    setDirty,
    requestClose,
    forceClose,
    cancelClose,
  }), [workspace, tabsInDock, modalId, drafts, openScript, moveScript, selectTab, setDirty, requestClose, forceClose, cancelClose]);
}