import { useCallback, useEffect, useMemo, useRef } from 'react';
import { getAutosaveMaxWaitMs } from '../services/autosaveSettings';
import { subscribeDocumentChange } from '../utils/documentChange';
import { confirmDialog } from '../utils/confirmDialog';

const RETRY_DELAYS_MS = [5000, 10000, 20000, 60000];
 
/**
 * useProjectAutosave — decides WHEN the project is written to disk.
 * (HOW a save runs — one at a time, coalesced follow-ups, status badge — is
 * useProjectPersistence's `requestSave`.)
 *
 * Called from App.jsx AFTER `projectState` exists, unlike useProjectPersistence
 * which has to be called before it (see that hook's header). That ordering is
 * the point of this hook being separate: it can depend on the real document
 * data instead of a getter function.
 *
 * Why it depends on the individual document slices, not on a getter:
 * the autosave effect used to depend on `getProjectState`, an inline arrow
 * `() => projectState` created anew on EVERY App render. So any re-render —
 * selecting a clip, opening a modal, focusing a panel — restarted the debounce
 * and ended in a full save even though nothing in the document had changed.
 * Here the effect depends only on the pieces that are actually written to
 * disk (projectName, resolution, tracks, entities, scripts, prefabs), whose
 * identities change only when the document does. `mediaAssets` is left out on
 * purpose: it is never written to project.json, so an asset finishing its
 * thumbnail/duration probe shouldn't cause a save.
 *
 * Behaviors (each driven by the Settings > Autosave tab):
 *  - enabled       master switch; off = only manual saves touch the disk.
 *  - delayMs       debounce: save this long after the LAST change.
 *  - max wait      a burst of edits can't postpone a save forever: it is forced
 *                  at most getAutosaveMaxWaitMs(delayMs) after the burst began.
 *  - saveOnBlur    flush a pending change immediately when the window loses
 *                  focus / is hidden / is closing (best effort on close: the OS
 *                  may end the process before async file writes complete).
 *  - a failed save is tried again by itself (RETRY_DELAYS_MS), so a file that
 *    was locked for a moment does not leave the last edits only in memory.
 *  - skipUnchanged forwarded to the save (don't rewrite identical project.json
 *                  / prefab files).
 *
 * The first document snapshot seen after a folder is opened or created is
 * treated as "what is on disk" and is not saved: opening a project no longer
 * rewrites it, only real edits do.
 *
 * Returns `settleBeforeLeaving`: call it before the project goes away (window
 * closing, another project opening); it saves, or asks when it cannot. Resolves
 * to false when the person wants to stay.
 *
 * @param {object} args
 * @param {FileSystemDirectoryHandle|null} args.projectFolderHandle
 * @param {object}   args.projectState  { projectName, resolution, tracks, entities, scripts, prefabs, ... }
 * @param {Function} args.requestSave   from useProjectPersistence
 * @param {string}   args.saveStatus    current status (only used to skip redundant updates)
 * @param {Function} args.setSaveStatus from useProjectPersistence
 * @param {{ enabled: boolean, delayMs: number, saveOnBlur: boolean, skipUnchanged: boolean }} args.settings
 */
export function useProjectAutosave({
  projectFolderHandle,
  projectState,
  requestSave,
  saveAndSettle,
  savedSnapshotAtRef,
  isSaving,
  saveStatus,
  setSaveStatus,
  settings,
}) {
  const { enabled, delayMs, saveOnBlur, skipUnchanged } = settings;
  const maxWaitMs = getAutosaveMaxWaitMs(delayMs);
  const { projectName, resolution, tracks, entities, scripts, prefabs, mediaAssets } = projectState;
  // Imported, moved and renamed media is part of project.json; a duration or
  // thumbnail that was just probed is not.
  const mediaFiles = useMemo(
    () => (mediaAssets || []).map((a) => `${a.id}|${a.folder || ''}|${a.name}`).join('\n'),
    [mediaAssets],
  );
 
  const timerRef = useRef(null);
  // 0 = nothing pending; otherwise when the current burst of unsaved edits began.
  const dirtySinceRef = useRef(0);
  const lastEditAtRef = useRef(0);
  const failedSavesRef = useRef(0);
  const baselineHandleRef = useRef(null);
  const skipUnchangedRef = useRef(skipUnchanged);
  skipUnchangedRef.current = skipUnchanged;
  const setSaveStatusRef = useRef(setSaveStatus);
  setSaveStatusRef.current = setSaveStatus;
  // Current status, so marking dirty twice in a row doesn't schedule a second
  // (cascading) App render. Written through markUnsaved as well, so two edits
  // in the same tick still only ask for one update.
  const statusRef = useRef(saveStatus);
  statusRef.current = saveStatus;

  /** Mark the document dirty, unless it already is. */
  const markUnsaved = useCallback(() => {
    if (statusRef.current === 'unsaved') return;
    statusRef.current = 'unsaved';
    setSaveStatusRef.current?.('unsaved');
  }, []);
 
  const clearTimer = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);
 
  // Save right now (used by the debounce timer and by the blur/close flush).
  const saveNow = useCallback(() => {
    clearTimer();
    dirtySinceRef.current = 0;
    return requestSave({ skipUnchanged: skipUnchangedRef.current }).then((ok) => {
      if (!ok && baselineHandleRef.current) {
        // Still unsaved: keep it marked (blur and close flush it) and retry.
        if (!dirtySinceRef.current) dirtySinceRef.current = Date.now();
        const delay = RETRY_DELAYS_MS[Math.min(failedSavesRef.current, RETRY_DELAYS_MS.length - 1)];
        failedSavesRef.current += 1;
        if (!timerRef.current) timerRef.current = setTimeout(() => saveNowRef.current?.(), delay);
        return;
      }
      failedSavesRef.current = 0;
      // Edits that landed while this save was running are still unsaved.
      if (dirtySinceRef.current) setSaveStatusRef.current?.('unsaved');
    });
  }, [clearTimer, requestSave]);
  const saveNowRef = useRef(saveNow);
  saveNowRef.current = saveNow;
 
  // 1) Note that the document changed. Declared before the scheduler effect so
  //    that, within one commit, the flag is set before the scheduler reads it.
  useEffect(() => {
    if (!projectFolderHandle) {
      baselineHandleRef.current = null;
      dirtySinceRef.current = 0;
      lastEditAtRef.current = 0;
      return;
    }
    if (baselineHandleRef.current !== projectFolderHandle) {
      // First snapshot for this folder = what was just loaded/created.
      baselineHandleRef.current = projectFolderHandle;
      dirtySinceRef.current = 0;
      lastEditAtRef.current = 0;
      failedSavesRef.current = 0;
      return;
    }
    lastEditAtRef.current = Date.now();
    if (!dirtySinceRef.current) dirtySinceRef.current = Date.now();
    markUnsaved();
  }, [projectFolderHandle, projectName, resolution, tracks, entities, scripts, prefabs, mediaFiles, markUnsaved]);

  // 1b) Mark dirty from the edit itself. useUndoableState announces every
  //     commit here while the originating event handler is still running, so
  //     this status change batches with the edit into ONE render pass. The
  //     effect above stays as the fallback for edits that don't go through
  //     that history stack (and for the folder/baseline bookkeeping);
  //     markUnsaved() is a no-op when this already ran.
  useEffect(() => subscribeDocumentChange(() => {
    if (!projectFolderHandle) return;
    // Wait for the baseline snapshot of a freshly opened project, so loading
    // never marks it dirty.
    if (baselineHandleRef.current !== projectFolderHandle) return;
    lastEditAtRef.current = Date.now();
    if (!dirtySinceRef.current) dirtySinceRef.current = Date.now();
    markUnsaved();
    // An update that turns out to change nothing never reaches the effect
    // below, and would leave the badge on "unsaved".
    if (enabled && !timerRef.current) timerRef.current = setTimeout(() => saveNowRef.current?.(), delayMs);
  }), [projectFolderHandle, markUnsaved, enabled, delayMs]);
 
  // 2) Debounce: (re)arm the timer whenever the document or a setting changes.
  useEffect(() => {
    if (!enabled || !projectFolderHandle || !dirtySinceRef.current) return undefined;
 
    clearTimer(); // the one armed by the edit itself, or a pending retry
    const elapsed = Date.now() - dirtySinceRef.current;
    const wait = Math.max(0, Math.min(delayMs, maxWaitMs - elapsed));
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      saveNow();
    }, wait);
    return clearTimer;
  }, [
    enabled, projectFolderHandle, delayMs, maxWaitMs,
    projectName, resolution, tracks, entities, scripts, prefabs, mediaFiles,
    saveNow, clearTimer,
  ]);
 
  // 3) Flush a pending change when the user leaves the window or it closes.
  useEffect(() => {
    if (!enabled || !saveOnBlur || !projectFolderHandle) return undefined;
 
    const flush = () => {
      if (dirtySinceRef.current) saveNow();
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') flush();
    };
 
    window.addEventListener('blur', flush);
    window.addEventListener('pagehide', flush);
    window.addEventListener('beforeunload', flush);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener('blur', flush);
      window.removeEventListener('pagehide', flush);
      window.removeEventListener('beforeunload', flush);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [enabled, saveOnBlur, projectFolderHandle, saveNow]);

  // 4) The project is about to go away.
  return useCallback(async () => {
    if (!projectFolderHandle || baselineHandleRef.current !== projectFolderHandle) return true;
    const isUnsaved = () => lastEditAtRef.current > savedSnapshotAtRef.current;
    if (!isUnsaved() && !isSaving()) return true;
    if (!enabled && !isSaving()) {
      const wantsSave = await confirmDialog('This project has unsaved changes.', { okLabel: 'Save', cancelLabel: "Don't save" });
      if (!wantsSave) return true;
    }
    clearTimer();
    dirtySinceRef.current = 0;
    if (await saveAndSettle({ skipUnchanged: skipUnchangedRef.current })) return true;
    dirtySinceRef.current = Date.now();
    return confirmDialog('The last changes could not be saved. Continue and lose them?', {
      okLabel: 'Lose the changes', cancelLabel: 'Go back', danger: true,
    });
  }, [projectFolderHandle, enabled, clearTimer, saveAndSettle, savedSnapshotAtRef, isSaving]);
}
