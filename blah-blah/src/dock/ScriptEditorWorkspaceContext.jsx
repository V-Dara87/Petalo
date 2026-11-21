import { createContext, useContext } from 'react';

/**
 * The Script Editor workspace (see hooks/useScriptEditorWorkspace.js), provided
 * by App so the dock panel can show the open Scripts. Dockview mounts panels
 * itself, so like the editor contexts this is read from context, not props.
 */
export const ScriptEditorWorkspaceContext = createContext(null);

export function useScriptEditorWorkspaceContext() {
  return useContext(ScriptEditorWorkspaceContext);
}