import { useState, useEffect, useLayoutEffect, useMemo, useCallback, useRef } from 'react';
import { useProjectStore } from './hooks/useProjectStore';
import { usePlaybackController } from './hooks/usePlaybackController';
import { useMediaAssets } from './hooks/useMediaAssets';
import { useSharedLibrary } from './hooks/useSharedLibrary';
import { useSharedLibraryActions } from './hooks/useSharedLibraryActions';
import { useDockPanels } from './hooks/useDockPanels';
import { useScriptEditorWorkspace } from './hooks/useScriptEditorWorkspace';
import { ScriptEditorWorkspaceContext } from './dock/ScriptEditorWorkspaceContext';
import { useProjectPersistence } from './hooks/useProjectPersistence';
import { useProjectAutosave } from './hooks/useProjectAutosave';
import { useAiBridgeListener } from './hooks/useAiBridgeListener';
import { useAsrSettings } from './hooks/useAsrSettings';
import { useAutosaveSettings } from './hooks/useAutosaveSettings';
import { useEditorSettings } from './hooks/useEditorSettings';
import { useExportSettings } from './hooks/useExportSettings';
import { useThemeSettings } from './hooks/useThemeSettings';
import { usePieSettings } from './hooks/usePieSettings';
import { useAudioRecording } from './hooks/useAudioRecording';
import { createEditorStore, EditorStoreContext } from './hooks/editorStore';
import { setSilencePreview } from './hooks/silencePreview';
import { usePrefabEditing } from './hooks/usePrefabEditing';
import { useOsFileDrop } from './hooks/useOsFileDrop';
import { useMenuBarConfig } from './hooks/useMenuBarConfig';
import { registerDevTestHook } from './utils/devTestHooks';
import { useEditorPlaybackHandlers } from './hooks/useEditorPlaybackHandlers';
import { MenuBar } from './components/shell/MenuBar';
import { ProjectJsonModal } from './components/modals/ProjectJsonModal';
import { ScriptEditorModal } from './components/modals/ScriptEditorModal';
import { ScriptDocsModal } from './components/modals/ScriptDocsModal';
import { ExportModal } from './components/modals/ExportModal';
import { NewProjectModal } from './components/modals/NewProjectModal';
import { SettingsModal } from './components/modals/SettingsModal';
import { memoWhenClosed } from './components/modals/memoWhenClosed';
import { HubScreen } from './components/shell/HubScreen';
import { DockLayout } from './dock/DockLayout';
import { EditorContext, EditorActionsContext, EditorDataContext } from './dock/EditorContext';
import { TimelineViewProvider } from './dock/TimelineViewContext';
import { PlaybackProvider } from './hooks/PlaybackContext';
import { EditorHeader } from './components/shell/EditorHeader';
import { EditorPlaybackShortcuts } from './components/shell/EditorPlaybackShortcuts';
import { PieMenu } from './components/pie/PieMenu';
import { PlaybackStoreBridge } from './components/shell/PlaybackStoreBridge';
import { INITIAL_TRACKS, DEFAULT_RESOLUTION } from './types';
import { loadKeybindSettings } from './services/keybindSettings';
import { loadAudioSettings } from './services/audioSettings';
import { useTrackFx } from './hooks/useTrackFx';
import { useScriptSounds } from './hooks/useScriptSounds';
import { precompileAllProjectScripts } from './engine/scriptRunner';
import { isTauri } from './services/tauriFsAdapter';
import { WindowControls } from './components/shell/WindowControls';
import { toggleWindowMaximize } from './services/windowChrome';
import { ErrorBoundary } from './components/shared/ErrorBoundary';
import { ScriptErrorToast } from './components/shared/ScriptErrorToast';
import { OPEN_CONSOLE_EVENT } from './engine/scriptConsole';
import { captureAndExportScreenPng, captureAndExportThumbnail } from './services/frameSnapshot';
import { useParentWindowWarning } from './hooks/useParentWindowWarning';
import './App.css';
import './app-shell.css';
import './styles/shared.css';

// These modals stay mounted while closed; the wrappers skip re-rendering them
// while they are closed (see components/modals/memoWhenClosed.js).
const NewProjectModalMemo = memoWhenClosed(NewProjectModal);
const ExportModalMemo = memoWhenClosed(ExportModal);
 
/**
 * App — composition shell.
 *
 * This file is deliberately thin after the split:
 *   - useProjectStore   → entities/tracks/scripts/prefabs + undo + all
 *                         entity/track/script/prefab ops + the three
 *                         project-swap load paths (hooks/useProjectStore.js)
 *   - useMediaAssets    → mediaAssets state + import/remove
 *                         (hooks/useMediaAssets.js)
 *   - usePlaybackController → playbackStoreRef + getPlaybackTime; actual
 *                         playback state lives in PlaybackProvider
 *                         (hooks/PlaybackContext.jsx) — see that hook's
 *                         header for why
 *   - useDockPanels     → dock API ref, open/focus/popout/float panel
 *                         handlers, layout reset, Alt+P/Alt+F hotkeys
 *                         (hooks/useDockPanels.js)
 *   - useProjectPersistence → disk folder handle, save status/schema
 *                         warning, manual save + the one-at-a-time save
 *                         queue (hooks/useProjectPersistence.js)
 *   - useProjectAutosave → WHEN to autosave: debounce on real document
 *                         changes, blur/close flush, driven by the
 *                         Settings > Autosave values (useAutosaveSettings)
 *                         (hooks/useProjectAutosave.js)
 *   - useEditorSettings / useExportSettings → live copies of the global
 *                         Settings > Timeline / Export defaults, owned here
 *                         so the modal and their consumers share one state
 *                         (hooks/useEditorSettings.js, useExportSettings.js)
 *   - useThemeSettings → live copy of the global Settings > Appearance accent
 *                         theme; writes the derived palette onto <html> so one
 *                         state change re-colours every stylesheet
 *                         (hooks/useThemeSettings.js)
 *   - useAudioRecording → mic capture for per-track voice recording,
 *                         arm/stop/finalize, stop-on-pause sync
 *                         (hooks/useAudioRecording.js)
 *   - usePrefabEditing  → prefab edit-mode state + its own entity actions
 *                         (enter/save/sync/exit) (hooks/usePrefabEditing.js)
 *   - useSharedLibraryActions → share/remove/move/import handlers wrapping
 *                         useSharedLibrary (hooks/useSharedLibraryActions.js)
 *   - useOsFileDrop     → global OS file drag-and-drop listener
 *                         (hooks/useOsFileDrop.js)
 *   - useMenuBarConfig  → File/Edit/View/Window menu definitions
 *                         (hooks/useMenuBarConfig.js)
 *   - useEditorPlaybackHandlers → isPrefabMode-branching handlers passed
 *                         to <EditorPlaybackShortcuts>
 *                         (hooks/useEditorPlaybackHandlers.js)
 *
 * What stays here (shell-only, intentionally NOT in the undo-scoped store):
 * screen/projectName/resolution, selection (selectedEntityId/Ids), UI
 * prefs (pixelsPerSecond/snapping/autoKey/exportRange/selectedKeyId), modal
 * open/close state, and derived values (calculatedDuration, projectState,
 * menuBarConfig). These are "editor around the document" concerns; the
 * undo-scoped document model itself lives in useProjectStore.
 *
 * ORDERING NOTE: useProjectPersistence is called early (right after
 * useDockPanels) purely for its `projectFolderHandle` state + setter,
 * which useMediaAssets and useProjectStore both need as inputs. It
 * doesn't get `projectState` itself until later, once useProjectStore and
 * useMediaAssets have produced the pieces `projectState` is built from —
 * see that hook's header for how the lazy `getProjectState` getter
 * resolves that circular dependency. useProjectAutosave is the opposite:
 * it is called AFTER `projectState` is built (it depends on the document
 * pieces themselves, not on a getter).
 */
export function App() {
  // Which top-level screen is showing. 'hub' is the landing screen (recent
  // projects + New/Open), shown on every app load before the editor mounts
  // — a separate screen from NewProjectModal, not a replacement for it.
  // Any successful create/open flips this to 'editor'.
  const [screen, setScreen] = useState('hub');
  const [projectName, setProjectName] = useState('new-project');
  // Live keybind state for the menu bar's right-aligned shortcut hints
  // (see menuBarConfig below) — Settings -> Keyboard Shortcuts dispatches
  // 'blahblah:keybinds-changed' on every rebind (see keybindSettings.js),
  // so a rebind is reflected in the menu immediately without a reload.
  // EditorPlaybackShortcuts listens to the same event for the actual key
  // handling; this is purely the display string shown next to each item.
  const [keybinds, setKeybinds] = useState(() => loadKeybindSettings());
  useEffect(() => {
    const handleKeybindsChanged = (e) => setKeybinds(e.detail || loadKeybindSettings());
    window.addEventListener('blahblah:keybinds-changed', handleKeybindsChanged);
    return () => window.removeEventListener('blahblah:keybinds-changed', handleKeybindsChanged);
  }, []);
  // Actual pixel dimensions the project renders/exports at (see
  // NewProjectModal's resolution picker + types.js RESOLUTION_PRESETS).
  // EntityRenderer's preview frame derives its aspect-ratio from this
  // instead of a hardcoded 16:9, so the Preview always matches
  // whatever the project was created at.
  const [resolution, setResolution] = useState(DEFAULT_RESOLUTION);
 
  const [selectedEntityId, setSelectedEntityId] = useState(null);
  const [selectedIds, setSelectedIds] = useState([]); // multi-select for timeline clips
  const [snappingEnabled, setSnappingEnabled] = useState(true);
  const [autoKeyEnabled, setAutoKeyEnabled] = useState(false);
 
  // Export range — in/out points on the timeline for selective rendering.
  // null means "export the whole project"; when set, only the range
  // [exportRange.in, exportRange.out] is rendered during export.
  const [exportRange, setExportRange] = useState(null);
 
  // Selected keyframe ID — shared between Dopesheet and Curve Editor
  const [selectedKeyId, setSelectedKeyId] = useState(null);
 
  const {
    setDockApi,
    setResetLayout,
    handleResetLayout,
    openOrFocusPanel,
    openScriptEditorPanel,
    addNewPanelInstance,
    popoutActivePanel,
    floatActivePanel,
    focusDockPanel,
  } = useDockPanels();
 
  // Anything that wants the user to look at a script error (the error toast,
  // the Inspector's error badge, a failed clip in the preview) fires
  // OPEN_CONSOLE_EVENT; the Console panel itself picks up which entry to
  // highlight from engine/scriptConsole.
  useEffect(() => {
    const onOpenConsole = () => openOrFocusPanel('console', 'Console');
    window.addEventListener(OPEN_CONSOLE_EVENT, onOpenConsole);
    return () => window.removeEventListener(OPEN_CONSOLE_EVENT, onOpenConsole);
  }, [openOrFocusPanel]);
 
  // Modals
  const [isNewProjectOpen, setIsNewProjectOpen] = useState(false);
  const [isProjectJsonOpen, setIsProjectJsonOpen] = useState(false);
  const [isScriptDocsOpen, setIsScriptDocsOpen] = useState(false);
  const [isExportOpen, setIsExportOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [settingsTabId, setSettingsTabId] = useState(null); // tab to open on, once
  const showAudioSettings = useCallback(() => {
    setSettingsTabId('audio');
    setIsSettingsOpen(true);
  }, []);
  const handleOpenPackageManager = useCallback((category = 'all') => {
    openOrFocusPanel('packageManager', 'Package Manager');
    window.dispatchEvent(new CustomEvent('blahblah:package-manager-tab', { detail: { category } }));
  }, [openOrFocusPanel]);
  // Global autosave preferences (Settings > Autosave). Shared with the modal below.
  const { autosaveSettings, updateAutosaveSettings } = useAutosaveSettings();
  // Speech-recognition interpreter (Settings > Speech Recognition). Read by the
  // Qwen3-ASR runner at spawn time; shared with the modal so the tab sees edits.
  const { asrSettings, updateAsrSettings } = useAsrSettings();
  // Global editor + export defaults (Settings > Timeline / Export). Called before
  // useProjectStore on purpose: the store creates its undo history, which needs
  // the undo depth.
  const { editorSettings, updateEditorSettings } = useEditorSettings();
  const { exportSettings, updateExportSettings } = useExportSettings();
  // Global accent theme (Settings > Appearance). The hook writes the palette to
  // <html> as CSS custom properties; main.jsx applies the stored one before the
  // first render so there is no flash of the default blue.
  const { themeSettings, updateThemeSettings } = useThemeSettings();
  // Radial (pie) menu settings (Settings > Radial Menu). The wheel itself is
  // <PieMenu /> below; it reads the same persisted settings.
  const { pieSettings, updatePieSettings } = usePieSettings();
  const [silenceTarget, setSilenceTarget] = useState({ type: 'clip', id: null });
  // The Silence Remover's transient preview is NOT App state: it changes while
  // the panel's threshold is dragged, and it used to rebuild the whole editor
  // context on each tick. It lives in hooks/silencePreview.js now; only the
  // timeline panel subscribes to it.
 
  // Disk folder handle + save status + autosave (see ORDERING NOTE above
  // and useProjectPersistence's header for why this is called this early,
  // ahead of the hooks that produce projectState).
  const {
    projectFolderHandle,
    setProjectFolderHandle,
    saveStatus,
    setSaveStatus,
    saveError,
    clearSaveError,
    schemaWarning,
    setSchemaWarning,
    handleSaveProjectToDisk,
    requestSave,
  } = useProjectPersistence({
    getProjectState: () => projectState,
    onNeedNewProject: () => setIsNewProjectOpen(true),
  });
 
  // Playback: App owns no playback state (PlaybackProvider/playbackStore
  // do, so panels don't re-render every frame) — this hook just provides
  // the store ref bridge + synchronous playhead reader for handlers.
  const { playbackStoreRef, getPlaybackTime } = usePlaybackController();
 
  // Media library (out of undo scope by design — see hook header).
  // reconcileAssetUrlRef bridges a chicken-and-egg ordering problem: this
  // hook needs to notify "an asset's URL just changed from blob X to disk
  // URL Y, please fix any clip entity still pointing at X" but useEntities
  // (which owns setEntities) is initialized further below, using state
  // this hook itself provides. A ref lets the actual reconciliation
  // function be filled in after useProjectStore runs, while still being
  // callable from inside handleAddMediaAsset above at any time.
  const reconcileAssetUrlRef = useRef(null);
  const {
    mediaAssets, setMediaAssets, handleAddMediaAsset, handleRemoveMediaAsset,
    handleMoveMediaAsset, handleReplaceMediaAsset,
  } = useMediaAssets({
    projectFolderHandle,
    onReconcileAssetUrl: (oldUrl, newUrl) => reconcileAssetUrlRef.current?.(oldUrl, newUrl),
  });
 
  // The Library's saved items — prefabs/scripts that persist OUTSIDE any
  // single project folder (IndexedDB/localStorage) so they're available in
  // every project. Undo-independent by nature (not part of the document).
  const sharedLibrary = useSharedLibrary();
 
  // OS file drag-and-drop coexistence — see hooks/useOsFileDrop.js header
  // for why this has to be a window-level listener rather than something
  // scoped to a component.
  useOsFileDrop({ mediaAssets, handleAddMediaAsset });
 
  // Project document model + undo + load paths (the undo-scoped half).
  const {
    entities, tracks, scripts, prefabs,
    setEntities, setTracks, setPrefabs,
    undo, redo, canUndo, canRedo,
    handleUpdateEntity, handleUpdateClips, handleDuplicateClips,
    handleCopyClips, handlePasteClips,
    handleDeleteEntity, handleRippleTrimToPlayhead, handleSplitEntity,
    handleCutSilence,
    handleAddEmptyClip, handleAddTransitionClip,
    handleAddPrefabToTimeline, handleAddMediaToTimeline,
    handleSplitVideoAndAudio,
    handleDropItemOnTrack, handleAttachScriptToEntity,
    handleAddTrack, handleInsertTrack, handleUpdateTrack, handleDeleteTrack,
    handleSaveAsPrefab, handleUpdatePrefab, handleMovePrefab, handleMoveScript,
    handleRemovePrefab, handleCreateScript, handleRemoveScript, handleRenameScript, handleSaveScript,
    handleSetScriptOrigin,
    handleDetachPrefab, handleRevertToPrefab, handleApplyToPrefab,
    handleApplyProjectJson,
    handleProjectCreated,
    handleOpenProjectFolder, handleOpenRecentProject,
    reloadProjectFromDisk,
  } = useProjectStore({
    projectFolderHandle,
    setProjectFolderHandle,
    setProjectName,
    setResolution,
    setSelectedEntityId,
    selectedEntityId,
    saveStatus,
    setSaveStatus,
    setSchemaWarning,
    setScreen,
    setMediaAssets,
    mediaAssets,
    getPlaybackTime,
  });
 
  // Experimental VST3 inserts: live flag from Settings > Audio > Plugins.
  // The hook is mounted at App level so preview works even when the Mixer
  // panel is closed; it uses the playback store's frame loop, not React state.
  const [vstEnabled, setVstEnabled] = useState(() => loadAudioSettings().vstEnabled);
  useEffect(() => {
    const onChange = () => setVstEnabled(loadAudioSettings().vstEnabled);
    window.addEventListener('blahblah:audio-settings-changed', onChange);
    return () => window.removeEventListener('blahblah:audio-settings-changed', onChange);
  }, []);
  // Insert Chains also process the sounds scripts place on their track.
  const audibleEntities = useScriptSounds({ entities, tracks, scripts, mediaAssets });
  useTrackFx({
    tracks,
    entities: audibleEntities,
    mediaAssets,
    projectFolderHandle,
    vstEnabled,
    playbackStoreRef,
    onUpdateTrack: handleUpdateTrack,
  });

  // Populate reconcileAssetUrlRef (see its declaration above): re-point
  // any entity/component whose src still matches a stale blob: URL at
  // the fresh on-disk URL, the moment an asset finishes saving to disk —
  // not just on the next project reload, since by then the original blob
  // URL has already been revoked and is unrecoverable. This is what
  // actually fixes recorded clips losing their audio after a reload.
  useEffect(() => {
    reconcileAssetUrlRef.current = (oldUrl, newUrl) => {
      if (!oldUrl || !newUrl || oldUrl === newUrl) return;
      setEntities((prev) => prev.map((e) => {
        let changed = false;
        const nextEntity = { ...e };
        if (e.src === oldUrl) {
          nextEntity.src = newUrl;
          changed = true;
        }
        const comps = e.components;
        if (comps && comps.some((c) => ['VideoRenderer', 'AudioSource', 'ImageRenderer'].includes(c.type) && c.src === oldUrl)) {
          nextEntity.components = comps.map((c) =>
            ['VideoRenderer', 'AudioSource', 'ImageRenderer'].includes(c.type) && c.src === oldUrl
              ? { ...c, src: newUrl }
              : c
          );
          changed = true;
        }
        return changed ? nextEntity : e;
      }));
    };
  }, [setEntities]);
 
  const {
    recordingTrackId,
    recordingStartTime,
    handleToggleRecordTrack,
    canRedoTake,
    handleRedoTake,
    handleAudioSettingsChanged,
  } = useAudioRecording({
    playbackStoreRef,
    getPlaybackTime,
    mediaAssets,
    handleAddMediaAsset,
    handleAddMediaToTimeline,
    handleDeleteEntity,
    tracks,
    setTracks,
    entities,
    onMicProblem: showAudioSettings,
  });
 
  // useCallback so the stable half of the editor context (see the context
  // split below) keeps its identity across renders.
  // Script Editor workspace: which Scripts are open, as dock tabs or in the
  // modal (rules: engine/scriptEditorSession.js). A Script opens in the dock
  // tab next to the preview; opening one that is already open focuses it.
  const scriptEditor = useScriptEditorWorkspace({
    scripts,
    showDockPanel: openScriptEditorPanel,
  });
  const { openScript: openScriptInEditor } = scriptEditor;
  const handleOpenScriptEditor = useCallback((script) => {
    openScriptInEditor(script);
  }, [openScriptInEditor]);
  const scriptEditorWorkspaceValue = useMemo(
    () => ({ ...scriptEditor, onSaveScript: handleSaveScript }),
    [scriptEditor, handleSaveScript],
  );
  const modalScript = scriptEditor.modalScriptId
    ? (scripts || []).find((s) => s.id === scriptEditor.modalScriptId) || null
    : null;
  const { forceClose: closeScriptEditorTab, moveScript: moveScriptEditorTab, setDirty: setScriptEditorDirty } = scriptEditor;
  const handleCloseModalScript = useCallback(() => {
    if (scriptEditor.modalScriptId) closeScriptEditorTab(scriptEditor.modalScriptId);
  }, [scriptEditor.modalScriptId, closeScriptEditorTab]);
  const handleMoveModalScriptToDock = useCallback(() => {
    if (scriptEditor.modalScriptId) moveScriptEditorTab(scriptEditor.modalScriptId, 'dock');
  }, [scriptEditor.modalScriptId, moveScriptEditorTab]);
  const handleModalScriptDirty = useCallback((dirty) => {
    if (scriptEditor.modalScriptId) setScriptEditorDirty(scriptEditor.modalScriptId, dirty);
  }, [scriptEditor.modalScriptId, setScriptEditorDirty]);
 
  const handleOpenSilenceRemover = useCallback((clipId) => {
    setSilenceTarget({ type: 'clip', id: clipId });
    openOrFocusPanel('silenceRemover', 'Silence Remover');
  }, [openOrFocusPanel]);
 
  const handleOpenSilenceRemoverForTrack = useCallback((trackId) => {
    setSilenceTarget({ type: 'track', id: trackId });
    openOrFocusPanel('silenceRemover', 'Silence Remover');
  }, [openOrFocusPanel]);
 
  // Project explorer renames (Project panel context menu). Media/prefab
  // renames are in-memory record renames; scripts rename the record too
  // (the on-disk file follows on the next editor save of that script).
  const handleRenameMediaAsset = useCallback((assetId, name) => {
    setMediaAssets((prev) => prev.map((m) => (m.id === assetId ? { ...m, name } : m)));
  }, [setMediaAssets]);
  const handleRenamePrefab = useCallback((prefabId, name) => {
    setPrefabs((prev) => prev.map((p) => (p.id === prefabId ? { ...p, name } : p)));
  }, [setPrefabs]);
 
  const {
    handleSharePrefab,
    handleShareScript,
    handleShareMedia,
    handleRemoveSharedItem,
    handleMoveSharedItem,
    ensureSharedItemInProject,
    handleUpdateScriptFromLibrary,
    handleExportSharedLibrary,
    handleImportSharedLibrary,
  } = useSharedLibraryActions({
    sharedLibrary,
    scripts,
    prefabs,
    setPrefabs,
    handleCreateScript,
    handleSaveScript,
    handleSetScriptOrigin,
    onAddMediaAsset: handleAddMediaAsset,
    mediaAssets,
  });
 
  const {
    editingPrefabId,
    editingPrefab,
    isPrefabMode,
    prefabEntities,
    isPrefabSaved,
    isPrefabSynced,
    prefabEntityActions,
    handleEnterPrefabMode,
    handleSaveCurrentPrefab,
    handleSyncPrefabToSceneInstances,
    handleExitPrefabMode,
  } = usePrefabEditing({
    tracks,
    scripts,
    prefabs,
    mediaAssets,
    setTracks,
    handleUpdatePrefab,
    setEntities,
    selectedEntityId,
    setSelectedEntityId,
    setSelectedIds,
    getPlaybackTime,
  });
 
  // A Library card carries an item that may not be in this project yet, and
  // the timeline can only use what is: copy it in first (reusing a same-named
  // one), then place it like any project item.
  const copyFromLibrary = useCallback(async (dragged) => {
    // A drag payload is JSON, which loses a media file's bytes.
    const sharedItem = sharedLibrary.items.find((i) => i.id === dragged?.id) || dragged;
    try {
      return await ensureSharedItemInProject(sharedItem);
    } catch (err) {
      console.error('Could not copy from the Library:', err);
      window.alert(`Could not copy "${sharedItem?.name}" from the Library: ${err?.message || err}`);
      return null;
    }
  }, [sharedLibrary.items, ensureSharedItemInProject]);

  const handleDropItemOnTrackAnySource = useCallback(async (drop) => {
    const place = isPrefabMode
      ? prefabEntityActions.handleDropItemOnTrack
      : handleDropItemOnTrack;
    if (drop?.itemType !== 'shared') {
      place(drop);
      return;
    }
    const copied = await copyFromLibrary(drop.itemData);
    // Hand the object itself over: the project's own lists may not have
    // flushed yet, and the placement handler falls back to it.
    if (copied) place({ ...drop, itemType: copied.itemType, itemId: copied.item.id, itemData: copied.item });
  }, [isPrefabMode, prefabEntityActions, handleDropItemOnTrack, copyFromLibrary]);
 
  // Calculate timeline duration based on entity placements
  // BUG FIX -- this used to return a fabricated `30` when there were no
  // clips at all, which useTimelinePlayback then treated as a completely
  // real project end: pressing Play on an empty timeline would run for
  // 30s and then either stop dead or (with Loop on) silently snap the
  // playhead back to 0 and keep going, forever, on a timeline with nothing
  // on it. An empty project doesn't have a meaningful duration to play or
  // loop against, so this now returns 0 -- useTimelinePlayback below is
  // updated to treat totalDuration <= 0 as "nothing to play" and refuse to
  // start/continue the playback tick loop in that case.
  const calculatedDuration = useMemo(() => {
    // Always keep at least 5 minutes (300s) of timeline visible so users can
    // place clips well past the current content end, then grow as needed —
    // + 60s trailing buffer ensures there's always scrollable empty space
    // beyond the last clip (was +5s, which made it impossible to drag/drop
    // into empty space near the right edge).
    if (entities.length === 0) return 300;
    const maxEnd = Math.max(...entities.map((e) => e.startTime + e.duration));
    return Math.max(300, Math.ceil(maxEnd + 60));
  }, [entities]);
 
  const activeEntities = isPrefabMode ? prefabEntities : entities;
 
  // Handlers for <EditorPlaybackShortcuts> — see
  // hooks/useEditorPlaybackHandlers.js for the isPrefabMode branching
  // each of these needs.
  const editorPlaybackHandlers = useEditorPlaybackHandlers({
    isPrefabMode,
    prefabEntityActions,
    selectedIds,
    selectedEntityId,
    setSelectedIds,
    setSelectedEntityId,
    activeEntities,
    handleSplitEntity,
    handleDeleteEntity,
    handleRippleTrimToPlayhead,
    handleDuplicateClips,
    handleCopyClips,
    handlePasteClips,
    setSnappingEnabled,
  });
 
  const activeDuration = useMemo(() => {
    if (isPrefabMode) {
      if (prefabEntities.length === 0) return 0;
      const maxEnd = Math.max(...prefabEntities.map((e) => (e.startTime || 0) + (e.duration || 0)));
      return Math.max(10, Math.ceil(maxEnd + 2));
    }
    // For playback purposes, 0 on an empty project keeps the play() guard
    // in useTimelinePlayback working (it refuses to start if duration <= 0).
    // The timeline display width (calculatedDuration) uses 300s minimum
    // separately so the ruler always shows scrollable space.
    if (entities.length === 0) return 0;
    return calculatedDuration;
  }, [isPrefabMode, prefabEntities, calculatedDuration, entities]);
 
  // Current project state object
  const projectState = useMemo(() => ({
    projectName,
    fps: 30,
    resolution,
    width: resolution.width,
    height: resolution.height,
    tracks,
    scripts,
    prefabs,
    mediaAssets,
    entities
  }), [projectName, resolution, tracks, scripts, prefabs, mediaAssets, entities]);
 
  // Autosave — decides WHEN to write projectState to disk (debounce on real
  // document changes, flush on blur/close, honoring Settings > Autosave).
  // Must come after projectState; the save itself runs through requestSave.
  useProjectAutosave({
    projectFolderHandle,
    projectState,
    requestSave,
    saveStatus,
    setSaveStatus,
    settings: autosaveSettings,
  });

  // A child clip moved out of its parent's range is silently muted / hidden.
  useParentWindowWarning(entities, projectFolderHandle?.path ?? null);

  // AI Bridge — enables MCP and CLI tools to control playback, select entities,
  // reload scripts, and capture live composited frames through .aibridge IPC.
  useAiBridgeListener({
    projectFolderHandle,
    playbackStoreRef,
    setSelectedEntityId,
    reloadProjectFromDisk,
    entities: activeEntities,
    tracks,
    scripts,
    resolution,
    mediaAssets,
  });

 
  // Global keyboard shortcuts live in EditorPlaybackShortcuts (inside
  // PlaybackProvider) so App never re-renders on every playback frame.
 
  // Export current playhead frame as full-resolution screen PNG
  const handleExportCurrentFrame = useCallback(async () => {
    const time = getPlaybackTime?.() ?? 0;
    await captureAndExportScreenPng({
      time,
      entities: activeEntities,
      tracks,
      scripts,
      resolution,
      mediaAssets,
      projectName,
    });
  }, [getPlaybackTime, activeEntities, tracks, scripts, resolution, mediaAssets, projectName]);

  const handleExportThumbnail = useCallback(async () => {
    await captureAndExportThumbnail({
      time: getPlaybackTime?.() ?? 0,
      entities: activeEntities,
      tracks,
      scripts,
      resolution,
      mediaAssets,
      projectName,
    });
  }, [getPlaybackTime, activeEntities, tracks, scripts, resolution, mediaAssets, projectName]);

  // Menu bar configuration — Unity-style top menus (File/Edit/View/Window).
  // See hooks/useMenuBarConfig.js for the actual menu item definitions.
  const menuBarConfig = useMenuBarConfig({
    keybinds,
    isPrefabMode,
    selectedEntityId,
    projectFolderHandle,
    canUndo,
    canRedo,
    undo,
    redo,
    handleSplitEntity,
    handleDeleteEntity,
    handleAddTransitionClip,
    prefabEntityActions,
    handleOpenProjectFolder,
    handleSaveProjectToDisk,
    handleSaveCurrentPrefab,
    handleOpenSilenceRemover,
    openOrFocusPanel,
    addNewPanelInstance,
    popoutActivePanel,
    floatActivePanel,
    handleResetLayout,
    setIsNewProjectOpen,
    setIsExportOpen,
    setIsProjectJsonOpen,
    setIsScriptDocsOpen,
    setIsSettingsOpen,
    onOpenPackageManager: handleOpenPackageManager,
    onExportFrame: handleExportCurrentFrame,
    onExportThumbnail: handleExportThumbnail,
  });
 
  // window-controls chrome is environment-dependent but cheap to compute
  // per render; isTauri() reads a window flag synchronously.
 
  const framelessChrome = isTauri() && (
    <>
      {/* Drag fill: takes the whole remaining top-bar width so the window
          can be grabbed anywhere right of the menus. Double-click it to
          maximize. data-tauri-drag-region applies only to this exact
          element — the menu buttons beside it stay clickable. */}
      <div
        className="menubar-drag-fill"
        data-tauri-drag-region
        onDoubleClick={() => toggleWindowMaximize()}
      />
      <WindowControls />
    </>
  );
 
  // ── Editor context split (perf: phase 3) ───────────────────────────────
  // The dock panels used to receive ONE object literal built inline in the JSX
  // below. A fresh literal every App render meant every useEditorContext()
  // consumer re-rendered for any App state change at all — a modal opening, a
  // save-status flip, a clip edit — which is a large part of the drag/scrub
  // cost that was measured. The value is now two memoized halves:
  //
  //   actions — callbacks and state setters only. Everything in it keeps its
  //             identity across renders, so <EditorActionsContext> is stable.
  //   data    — project data + editor state. Still one object (per-field
  //             subscription would be the next step), but a render that only
  //             flips a modal or a save badge no longer reaches it.
  //
  // useEditorContext() still returns the merged object, so panels that have
  // not been migrated behave exactly as before.
  const editorActions = useMemo(() => ({
    // setters
    setSelectedEntityId,
    setAutoKeyEnabled,
    setSnappingEnabled,
    // handlers
    undo, redo,
    handleUpdateEntity: isPrefabMode ? prefabEntityActions.handleUpdateEntity : handleUpdateEntity,
    handleUpdateClips: isPrefabMode ? prefabEntityActions.handleUpdateClips : handleUpdateClips,
    handleDuplicateClips: isPrefabMode ? prefabEntityActions.handleDuplicateClips : handleDuplicateClips,
    // Copy / Cut / Paste for the Timeline right-click menus. These are
    // the SAME handlers the Ctrl+C / Ctrl+X / Ctrl+V shortcuts use
    // (they already handle prefab mode, multi-selection, children and
    // paste-at-playhead), so the menu and the keyboard can never drift.
    onCopySelected: editorPlaybackHandlers.onCopySelected,
    onCutSelected: editorPlaybackHandlers.onCutSelected,
    onPasteClips: editorPlaybackHandlers.onPasteClips,
    handleDeleteEntity: isPrefabMode ? prefabEntityActions.handleDeleteEntity : handleDeleteEntity,
    handleSplitEntity: isPrefabMode ? prefabEntityActions.handleSplitEntity : handleSplitEntity,
    handleSaveAsPrefab,
    handleUpdateTrack, handleDeleteTrack, handleAddTrack, handleInsertTrack,
    handleAddEmptyClip: isPrefabMode ? prefabEntityActions.handleAddEmptyClip : handleAddEmptyClip,
    handleAddTransitionClip: isPrefabMode ? prefabEntityActions.handleAddTransitionClip : handleAddTransitionClip,
    handleDropItemOnTrack: handleDropItemOnTrackAnySource,
    handleAttachScriptToEntity: isPrefabMode ? prefabEntityActions.handleAttachScriptToEntity : handleAttachScriptToEntity,
    onEnterPrefabMode: handleEnterPrefabMode,
    onExitPrefabMode: handleExitPrefabMode,
    onSaveCurrentPrefab: handleSaveCurrentPrefab,
    onSyncPrefabToSceneInstances: handleSyncPrefabToSceneInstances,
    onDetachPrefab: handleDetachPrefab,
    onRevertToPrefab: handleRevertToPrefab,
    onApplyToPrefab: handleApplyToPrefab,
    setSelectedKeyId,
    setSelectedIds,
    onToggleRecordTrack: handleToggleRecordTrack,
    onRedoTake: handleRedoTake,
    onAddMediaAsset: handleAddMediaAsset,
    onRemoveMediaAsset: handleRemoveMediaAsset,
    onMoveMediaAsset: handleMoveMediaAsset,
    onReplaceMediaAsset: handleReplaceMediaAsset,
    onMovePrefab: handleMovePrefab,
    onMoveScript: handleMoveScript,
    onRemovePrefab: handleRemovePrefab,
    onRenamePrefab: handleRenamePrefab,
    onCreateScript: handleCreateScript,
    onRemoveScript: handleRemoveScript,
    onRenameScript: handleRenameScript,
    onRenameMediaAsset: handleRenameMediaAsset,
    onOpenScriptEditor: handleOpenScriptEditor,
    onAddPrefabToTimeline: isPrefabMode ? prefabEntityActions.handleAddPrefabToTimeline : handleAddPrefabToTimeline,
    onAddMediaToTimeline: isPrefabMode ? prefabEntityActions.handleAddMediaToTimeline : handleAddMediaToTimeline,
    handleSplitVideoAndAudio: isPrefabMode ? prefabEntityActions.handleSplitVideoAndAudio : handleSplitVideoAndAudio,
    onSplitVideoAndAudio: isPrefabMode ? prefabEntityActions.handleSplitVideoAndAudio : handleSplitVideoAndAudio,
    onOpenSilenceRemover: handleOpenSilenceRemover,
    onOpenSilenceRemoverForTrack: handleOpenSilenceRemoverForTrack,
    handleCutSilence: isPrefabMode ? prefabEntityActions.handleCutSilence : handleCutSilence,
    setSilenceTarget,
    setSilencePreviewCuts: setSilencePreview,
    // The Library tab (saved items)
    onSharePrefab: handleSharePrefab,
    onShareScript: handleShareScript,
    onShareMedia: handleShareMedia,
    onRemoveSharedItem: handleRemoveSharedItem,
    onMoveSharedItem: handleMoveSharedItem,
    onImportSharedItem: copyFromLibrary,
    onUpdateScriptFromLibrary: handleUpdateScriptFromLibrary,
    onExportSharedLibrary: handleExportSharedLibrary,
    onImportSharedLibrary: handleImportSharedLibrary,
    setExportRange,
    setDockApi,
    setResetLayout,
    focusDockPanel,
    onOpenPackageManager: handleOpenPackageManager,
  }), [
    setSelectedEntityId, setAutoKeyEnabled, setSnappingEnabled, undo, redo,
    isPrefabMode, prefabEntityActions, handleUpdateEntity, handleUpdateClips, handleDuplicateClips,
    editorPlaybackHandlers, handleDeleteEntity, handleSplitEntity, handleSaveAsPrefab,
    handleUpdateTrack, handleDeleteTrack, handleAddTrack, handleInsertTrack, handleAddEmptyClip, handleAddTransitionClip,
    handleDropItemOnTrackAnySource, handleAttachScriptToEntity,
    handleEnterPrefabMode, handleExitPrefabMode, handleSaveCurrentPrefab,
    handleSyncPrefabToSceneInstances, handleDetachPrefab, handleRevertToPrefab, handleApplyToPrefab,
    setSelectedKeyId, setSelectedIds, handleToggleRecordTrack, handleRedoTake,
    handleAddMediaAsset, handleRemoveMediaAsset, handleMoveMediaAsset, handleReplaceMediaAsset,
    handleMovePrefab, handleMoveScript, handleRemovePrefab, handleRenamePrefab,
    handleCreateScript, handleRemoveScript, handleRenameScript, handleRenameMediaAsset,
    handleOpenScriptEditor, handleAddPrefabToTimeline, handleAddMediaToTimeline,
    handleSplitVideoAndAudio, handleOpenSilenceRemover, handleOpenSilenceRemoverForTrack,
    handleCutSilence, setSilenceTarget,
    handleSharePrefab, handleShareScript, handleShareMedia, handleRemoveSharedItem,
    handleMoveSharedItem, copyFromLibrary, handleUpdateScriptFromLibrary,
    handleExportSharedLibrary, handleImportSharedLibrary,
    setExportRange, setDockApi, setResetLayout, focusDockPanel, handleOpenPackageManager,
  ]);

  const editorData = useMemo(() => ({
    entities: activeEntities,
    tracks, scripts, prefabs, mediaAssets,
    projectFolderHandle,
    calculatedDuration: activeDuration,
    selectedEntityId, snappingEnabled, resolution,
    fps: projectState.fps,
    autoKeyEnabled,
    // Global editor preferences (services/editorSettings.js) — the timeline
    // reads zoomAnchorMode from here (via the Timeline dock panel) and the
    // Settings modal edits it.
    editorSettings,
    isPrefabMode,
    editingPrefab,
    isPrefabSaved,
    isPrefabSynced,
    canUndo, canRedo,
    selectedKeyId,
    selectedIds,
    recordingTrackId,
    recordingStartTime,
    canRedoTake,
    silenceTarget,
    // The Library tab (saved items)
    sharedLibraryItems: sharedLibrary.items,
    exportRange,
  }), [
    activeEntities, tracks, scripts, prefabs, mediaAssets, projectFolderHandle,
    activeDuration, selectedEntityId, snappingEnabled, resolution, projectState.fps,
    autoKeyEnabled, editorSettings, isPrefabMode, editingPrefab, isPrefabSaved,
    isPrefabSynced, canUndo, canRedo, selectedKeyId, selectedIds, recordingTrackId,
    recordingStartTime, canRedoTake, silenceTarget,
    sharedLibrary.items, exportRange,
  ]);

  // Merged view kept for anything that still calls useEditorContext() (the
  // dock panels now use the selector store below; this stays so un-migrated
  // call sites and tests behave exactly as before).
  const editorContextValue = useMemo(
    () => ({ ...editorData, ...editorActions }),
    [editorData, editorActions]
  );

  // ── Selector store (see hooks/editorStore.js) ─────────────────────────────
  // Dock panels subscribe to individual fields of `editorData` through this
  // store instead of reading the whole object from context, so a clip edit no
  // longer re-renders Project/Console/Mixer and friends.
  //
  // Publishing: the store is created with the first render's editorData, then
  // re-published from a LAYOUT effect on every change. Layout effects run after
  // the tree commits but before the browser paints, and setState notifies
  // subscribers synchronously, so a subscriber can never paint a frame with a
  // state older than the render that produced it. Publishing during render
  // instead would notify a component that may be rendering in the same pass.
  const [editorStore] = useState(() => createEditorStore(editorData));
  useLayoutEffect(() => {
    editorStore.setState(editorData);
  }, [editorStore, editorData]);
  // Dev builds only: lets the E2E tools (perf/e2e) read editor state.
  useEffect(() => registerDevTestHook('editor', {
    getState: () => editorStore.getState(),
    // The export benchmark renders a fixed slice of a real project.
    setExportRange,
  }), [editorStore]);

  if (screen === 'hub') {
    return (
      <>
        {/* Frameless desktop build: the Hub screen has no MenuBar, so it
            gets a slim native window bar (drag anywhere + window
            controls) so the window can always be moved/closed. */}
        {isTauri() && (
          <div className="hub-window-bar">
            <span className="hub-window-bar-title">blahblah</span>
            <div
              className="hub-window-bar-fill"
              data-tauri-drag-region
              onDoubleClick={() => toggleWindowMaximize()}
            />
            <WindowControls />
          </div>
        )}
        <HubScreen
          onNewProject={() => setIsNewProjectOpen(true)}
          onOpenProjectFolder={handleOpenProjectFolder}
          onOpenRecentProject={handleOpenRecentProject}
        />
        {/* New Project modal is reachable from the Hub too — kept mounted
            here (rather than duplicated inside HubScreen) so project
            creation always goes through the same handleProjectCreated
            path regardless of which screen launched it. */}
        <NewProjectModalMemo
          isOpen={isNewProjectOpen}
          onClose={() => setIsNewProjectOpen(false)}
          defaultTracks={INITIAL_TRACKS}
          onProjectCreated={handleProjectCreated}
        />
      </>
    );
  }
 
  return (
    <ErrorBoundary>
     <PlaybackProvider totalDuration={activeDuration}>
      <PlaybackStoreBridge storeRef={playbackStoreRef} />
      {/* Hot timeline zoom state lives in its own provider so a wheel-zoom
          tick no longer re-renders App / rebuilds the EditorContext value
          (and therefore no longer re-renders the unrelated dock panels). */}
      <TimelineViewProvider>
      <EditorPlaybackShortcuts
        entities={activeEntities}
        selectedEntityId={selectedEntityId}
        selectedIds={selectedIds}
        {...editorPlaybackHandlers}
        onSaveProject={isPrefabMode ? handleSaveCurrentPrefab : handleSaveProjectToDisk}
        onUndo={undo}
        onRedo={redo}
        onSetExportRange={setExportRange}
        exportRange={exportRange}
        totalDuration={activeDuration}
      />
      {/* Radial (pie) menu — Tab by default (Settings > Radial Menu). Gets the
          same handlers as the shortcuts above, plus a few app-level openers. */}
      <PieMenu
        selectedEntityId={selectedEntityId}
        selectedIds={selectedIds}
        canUndo={canUndo}
        canRedo={canRedo}
        exportRange={exportRange}
        totalDuration={activeDuration}
        onSetExportRange={setExportRange}
        onSaveProject={isPrefabMode ? handleSaveCurrentPrefab : handleSaveProjectToDisk}
        onUndo={undo}
        onRedo={redo}
        {...editorPlaybackHandlers}
        onAddTransition={isPrefabMode ? prefabEntityActions.handleAddTransitionClip : handleAddTransitionClip}
        onCutSilence={handleOpenSilenceRemover}
        onNewProject={() => setIsNewProjectOpen(true)}
        onOpenProject={handleOpenProjectFolder}
        onOpenExport={() => setIsExportOpen(true)}
        onOpenProjectJson={() => setIsProjectJsonOpen(true)}
        onOpenPackageManager={handleOpenPackageManager}
        onOpenSettings={() => setIsSettingsOpen(true)}
        openOrFocusPanel={openOrFocusPanel}
      />
      <div className="app-container">
      {/* Top Menu Bar — Unity-style File/Edit/View menus. In the
          frameless desktop build the right end carries window controls
          and a drag region (see framelessChrome above). */}
      <MenuBar menus={menuBarConfig} trailing={framelessChrome} />

      {/* Autosave failures used to be console-only: the badge changed to
          "in-memory" but nothing explained why. Keep the message visible and
          dismissible until a later save succeeds. */}
      {saveError && (
        <div
          role="alert"
          style={{
            position: 'fixed',
            right: 16,
            bottom: 16,
            zIndex: 10000,
            maxWidth: 440,
            display: 'flex',
            gap: 12,
            alignItems: 'flex-start',
            padding: '10px 12px',
            borderRadius: 8,
            background: '#7f1d1d',
            color: '#fff',
            boxShadow: '0 8px 24px rgba(0,0,0,0.35)',
            fontSize: 12,
            lineHeight: 1.45,
          }}
        >
          <span style={{ flex: 1 }}>
            Autosave failed: {saveError}
            {' '}Your changes are still in memory — use Save Project to Disk.
          </span>
          <button
            type="button"
            onClick={clearSaveError}
            aria-label="Dismiss save error"
            style={{ background: 'transparent', border: 'none', color: '#fff', cursor: 'pointer', fontWeight: 700 }}
          >
            ×
          </button>
        </div>
      )}
 
      {/* Top Navigation Bar */}
      <EditorHeader
        projectName={projectName}
        setProjectName={setProjectName}
        totalDuration={activeDuration}
        snappingEnabled={snappingEnabled}
        hasSelectedEntity={!!selectedEntityId}
        projectFolderHandle={projectFolderHandle}
        saveStatus={isPrefabMode ? (isPrefabSaved ? 'saved' : 'in-memory') : saveStatus}
        schemaWarning={schemaWarning}
        canUndo={canUndo}
        canRedo={canRedo}
        onSetSnappingEnabled={setSnappingEnabled}
        onSplitSelected={() => selectedEntityId && (isPrefabMode ? prefabEntityActions.handleSplitEntity(selectedEntityId) : handleSplitEntity(selectedEntityId))}
        onDeleteSelected={() => selectedEntityId && (isPrefabMode ? prefabEntityActions.handleDeleteEntity(selectedEntityId) : handleDeleteEntity(selectedEntityId))}
        onUndo={undo}
        onRedo={redo}
        onOpenProjectJson={() => setIsProjectJsonOpen(true)}
        onOpenExport={() => setIsExportOpen(true)}
        onNewProject={() => setIsNewProjectOpen(true)}
        onOpenProjectFolder={handleOpenProjectFolder}
        onSaveProjectToDisk={isPrefabMode ? handleSaveCurrentPrefab : handleSaveProjectToDisk}
        onOpenSettings={() => setIsSettingsOpen(true)}
        onGoToHub={() => setScreen('hub')}
      />
 
      {/* Unity-style dockable workspace: every panel below (Project,
          Preview, Inspector, Timeline) can be dragged to any edge,
          split, or merged into tabs, same as Unity's editor windows.
          Panels read their props from EditorContext instead of being
          passed props directly, since dockview owns their mounting. */}
      <EditorActionsContext.Provider value={editorActions}>
        <EditorDataContext.Provider value={editorData}>
          <EditorStoreContext.Provider value={editorStore}>
            <EditorContext.Provider value={editorContextValue}>
              <ScriptEditorWorkspaceContext.Provider value={scriptEditorWorkspaceValue}>
                <DockLayout />
              </ScriptEditorWorkspaceContext.Provider>
            </EditorContext.Provider>
          </EditorStoreContext.Provider>
        </EditorDataContext.Provider>
      </EditorActionsContext.Provider>
 
      {/* Corner notice when a script throws, so errors don't go unnoticed
          while the Console panel is closed. */}
      <ScriptErrorToast />
 
      {/* Modals */}
      <NewProjectModalMemo
        isOpen={isNewProjectOpen}
        onClose={() => setIsNewProjectOpen(false)}
        defaultTracks={INITIAL_TRACKS}
        onProjectCreated={handleProjectCreated}
      />
 
      <ProjectJsonModal
        isOpen={isProjectJsonOpen}
        onClose={() => setIsProjectJsonOpen(false)}
        projectState={projectState}
        onApplyProjectJson={handleApplyProjectJson}
      />
 
      <ScriptEditorModal
        isOpen={Boolean(modalScript)}
        onClose={handleCloseModalScript}
        onMove={handleMoveModalScriptToDock}
        onDirtyChange={handleModalScriptDirty}
        drafts={scriptEditor.drafts}
        script={modalScript}
        diskCode={modalScript ? modalScript.code : undefined}
        onSaveScript={handleSaveScript}
      />
 
      <ScriptDocsModal
        isOpen={isScriptDocsOpen}
        onClose={() => setIsScriptDocsOpen(false)}
      />
 
      <ExportModalMemo
        isOpen={isExportOpen}
        onClose={() => setIsExportOpen(false)}
        projectName={projectName}
        clips={entities}
        tracks={tracks}
        scripts={scripts}
        totalDuration={calculatedDuration}
        resolution={resolution}
        exportRange={exportRange}
        mediaAssets={mediaAssets}
        projectFolderHandle={projectFolderHandle}
        onBeforeExport={async () => {
          if (projectFolderHandle) {
            await precompileAllProjectScripts(scripts, projectFolderHandle);
          }
        }}
      />
 
      <SettingsModal
        isOpen={isSettingsOpen}
        openTabId={settingsTabId}
        onClose={() => { setIsSettingsOpen(false); setSettingsTabId(null); }}
        onSettingsChanged={handleAudioSettingsChanged}
        resolution={resolution}
        onResolutionChange={setResolution}
        autosaveSettings={autosaveSettings}
        onAutosaveSettingsChange={updateAutosaveSettings}
        editorSettings={editorSettings}
        onEditorSettingsChange={updateEditorSettings}
        exportSettings={exportSettings}
        onExportSettingsChange={updateExportSettings}
        themeSettings={themeSettings}
        onThemeSettingsChange={updateThemeSettings}
        pieSettings={pieSettings}
        onPieSettingsChange={updatePieSettings}
        asrSettings={asrSettings}
        onAsrSettingsChange={updateAsrSettings}
      />
    </div>
      </TimelineViewProvider>
    </PlaybackProvider>
    </ErrorBoundary>
  );
}
 
export default App;