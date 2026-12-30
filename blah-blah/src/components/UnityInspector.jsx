import { useState, memo, useMemo, useRef, useEffect } from 'react';
import {
  Sliders,
  Plus,
  Package,
  Check,
  Key,
  Search,
  FolderOpen,
  Folder,
  Lock,
  Unlock,
  Trash2,
  ChevronDown,
  ChevronRight,
  Type,
  Square,
  Volume2,
  Sparkles,
  Captions,
  Film,
  ExternalLink,
  RotateCcw,
  Unlink,
  Camera,
  Palette,
} from 'lucide-react';
import { getFieldKeyframes, setKeyframe, evaluateField } from '../engine/keyframes';
import { isScriptComponent, isTransitionClipEntity, getCameraComponent } from '../engine/ecs';
import { useReferencePicker } from './inspector/ReferencePickerHost';
import { useComponentCardActions, SCRIPT_KINDS } from '../hooks/useComponentCardActions';
import { TransformCard } from './inspector/TransformCard';
import { CameraCard } from './inspector/CameraCard';
import { TextRendererCard } from './inspector/TextRendererCard';
import { ShapeRendererCard } from './inspector/ShapeRendererCard';
import { MediaSettingsCard } from './inspector/MediaSettingsCard';
import { VideoEffectsCard } from './inspector/VideoEffectsCard';
import { MotionTrackingCard } from './inspector/MotionTrackingCard';
import { TransitionCard } from './inspector/TransitionCard';
import { TransitionClipInspector } from './inspector/TransitionClipInspector';
import { SubtitleTrackCard } from './inspector/SubtitleTrackCard';
import { CuesCard } from './inspector/CuesCard';
import { ScriptCard, scriptKindMeta } from './inspector/ScriptCard';
import './unity-inspector.css';

// Module-level so default props keep ONE identity across renders (a `= []`
// default parameter is a new array every render and defeats memo/useMemo deps).
const EMPTY_ARRAY = Object.freeze([]);
 
/**
 * P0 #3 — Unified Inspector field rendering.
 *
 * Transform and the script-driven components all render their fields
 * through the shared `InspectorFieldList` / `TRANSFORM_FIELD_GROUPS` in
 * `./inspector/InspectorField.jsx`, instead of each having its own
 * hand-written field switch. There is ONE script component type —
 * `ScriptComponent` — covering motion scripts, React components, and
 * Canvas components; each card shows the script's detected kind (see
 * detectScriptKind) as its icon and routes its props through the same
 * `script:<scriptId>` keyframe track. TextRenderer and ShapeRenderer keep
 * bespoke bodies for now — their fields (a shape-type select, paired W/H
 * drag-numbers, etc.) don't map cleanly onto the single-field-per-row
 * schema, and folding them in isn't required to close the roadmap item.
 *
 * Add Component lists every script once (tagged with its kind) — the
 * runtime dispatches each attached script by its detected contract, so a
 * script written as a React component, a Canvas component, or a motion
 * script always runs correctly no matter which list it was added from,
 * and a half-written script ('unknown') is never hidden while being
 * written.
 *
 * Bugfix (earlier pass) — two issues reported together:
 *  1. Only the Transform card could collapse/expand; every other card
 *     (React/Canvas/Script/Text/Shape/Media) had a header with no chevron
 *     and no click handler, so its body was always force-rendered. A tall
 *     always-open card (esp. Canvas/Script bodies with script errors +
 *     several fields) could visually run into the next card before the
 *     scroll area kicked in, reading as "overlapping". Fix: every card
 *     now goes through the same `<InspectorCardHeader>` with its own
 *     foldout key in `openFoldouts`, mirroring Transform's existing
 *     behavior instead of being a Transform-only special case.
 *  2. There was no way to reorder components at all — no drag handle, no
 *     drop logic anywhere in this file. Fix: a drag handle on every card
 *     header plus minimal native HTML5 drag-and-drop that reorders
 *     `selectedEntity.components` directly (Transform is excluded from
 *     drag/drop — it always stays pinned first, matching how Transform is
 *     already treated as the one non-removable, always-present component).
 *
 * Step 9 — each card's body (Transform / TextRenderer / ShapeRenderer /
 * media settings / TransitionComponent / SubtitleTrack / ScriptComponent)
 * now lives in its own file under ./inspector/, sharing the
 * ./inspector/InspectorCardHeader.jsx chrome. This file wires them up:
 * per-entity derived data (transformComp, textComp, ...), the update/
 * keyframe helpers each card needs, and the overall card order.
 */
 
export const UnityInspector = memo(function UnityInspector({
  selectedEntity,
  entities = EMPTY_ARRAY,
  tracks = EMPTY_ARRAY,
  scripts = EMPTY_ARRAY,
  prefabs = EMPTY_ARRAY,
  onUpdateEntity,
  onDeleteEntity,
  onOpenScriptEditor,
  onSaveAsPrefab,
  onEnterPrefabMode,
  onDetachPrefab,
  onRevertToPrefab,
  onApplyToPrefab,
  currentTime = 0,
  autoKeyEnabled = false,
  setAutoKeyEnabled,
  mediaAssets = EMPTY_ARRAY,
  isLocked = false,
  onToggleLock,
  onOpenPackageManager,
  // Project framerate, used by script actions (a [Button]'s timing context).
  fps = 30,
}) {
  const [openFoldouts, setOpenFoldouts] = useState({
    Transform: true,
    Camera: true,
    Scripts: true,
    Text: true,
    Shape: true,
    Media: true
  });
  const [savedPrefab, setSavedPrefab] = useState(false);
  const [appliedPrefab, setAppliedPrefab] = useState(false);
  const [revertedPrefab, setRevertedPrefab] = useState(false);
  // Add Component opens upward inside an overflow:hidden sidebar; its height is
  // measured on open so the list is never taller than the room above the footer.
  const sidebarRef = useRef(null);
  const footerRef = useRef(null);
  const [popoverMaxHeight, setPopoverMaxHeight] = useState(340);
  // Footer buttons shrink (shorter names, smaller size, lighter footer) when the
  // Inspector panel is narrow or short. Measured on the sidebar itself.
  const [footerSize, setFooterSize] = useState('');
  // The measured <aside> only exists while an entity is selected (the empty
  // state renders a different, ref-less <aside>), so key the observer on that
  // boolean instead of re-creating it after every render.
  const hasSelectedEntity = !!selectedEntity;
  useEffect(() => {
    const el = sidebarRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const update = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      const next = [w > 0 && w < 280 ? 'narrow' : '', h > 0 && h < 380 ? 'short' : ''].filter(Boolean).join(' ');
      setFooterSize((prev) => (prev === next ? prev : next));
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [hasSelectedEntity]);
 
  const {
    showAddComponent,
    setShowAddComponent,
    componentSearch,
    setComponentSearch,
    openCompCategories,
    toggleCompCategory,
    isScriptDragOver,
    handleInspectorDragOver,
    handleInspectorDragLeave,
    handleInspectorDrop,
    dragOverCompType,
    handleCardDragStart,
    handleCardDragOver,
    handleCardDrop,
    handleCardDragEnd,
    removeComponent,
    handleAddComponent,
    handleAttachScript,
    allScripts,
    scriptsByKind,
    searchTerm,
    matchesSearch,
  } = useComponentCardActions({ selectedEntity, onUpdateEntity, scripts });
 
  const { openPicker, pickerModal } = useReferencePicker({ selectedEntity, onUpdateEntity });
 
  const eligibleParentEntities = useMemo(() => {
    if (!entities || !selectedEntity) return [];
    const isDescendant = (candidateId, ancestorId) => {
      const visited = new Set();
      let curr = entities.find((e) => e.id === candidateId);
      while (curr?.parentId) {
        if (curr.parentId === ancestorId) return true;
        if (visited.has(curr.parentId)) break;
        visited.add(curr.parentId);
        curr = entities.find((e) => e.id === curr.parentId);
      }
      return false;
    };
 
    const getDepth = (entity) => {
      let d = 0;
      const visited = new Set();
      let curr = entity;
      while (curr?.parentId) {
        if (visited.has(curr.parentId)) break;
        visited.add(curr.parentId);
        curr = entities.find((e) => e.id === curr.parentId);
        d++;
      }
      return d;
    };
 
    return entities
      .filter((e) => e.id !== selectedEntity.id && !isDescendant(e.id, selectedEntity.id))
      .map((e) => ({
        id: e.id,
        name: e.name,
        indent: '  '.repeat(getDepth(e)),
      }));
  }, [entities, selectedEntity]);
 
  if (!selectedEntity) {
    return (
      <aside className="inspector-sidebar empty">
        <div className="inspector-empty-msg">
          <Sliders size={32} className="empty-icon" />
          <h4>Inspector</h4>
          <p>Select any clip or GameObject on the timeline to configure its Transform, React Components, and JS Motion Scripts.</p>
        </div>
      </aside>
    );
  }
 
  const toggleFoldout = (name) => {
    setOpenFoldouts(prev => ({ ...prev, [name]: !prev[name] }));
  };
 
  // Local time within this entity's clip (seconds from clip start).
  const localTime = Math.max(0, currentTime - selectedEntity.startTime);
  const snappedLocalTime = Math.round(localTime * 30) / 30;
 
  /**
   * For a component's values object, replace any field that has keyframes
   * with the keyframe-evaluated value at the current local time.
   * This makes Inspector fields show the live interpolated value while
   * scrubbing, not the stale static stored value.
   */
  const resolveComponentValues = (trackKey, rawValues) => {
    if (!rawValues || !selectedEntity?.keyframes?.[trackKey]) return rawValues;
    const resolved = { ...rawValues };
    Object.keys(resolved).forEach((key) => {
      const val = evaluateField(selectedEntity, trackKey, key, localTime);
      if (val !== undefined) resolved[key] = val;
    });
    return resolved;
  };
 
  /**
   * Write a single field value. If the field already has keyframes (it is
   * animated), update/create a keyframe at the current time — writing to the
   * static prop would be silently overridden by the keyframe evaluator every
   * frame, so we must write to the keyframe store instead.
   * If autoKey is on (and the field has no keyframes yet), same: write a
   * keyframe. Returns the new keyframes object if a keyframe was written, or
   * null if the caller should fall back to writing the static prop.
   */
  const tryWriteKeyframe = (entitySnapshot, trackKey, fieldName, value) => {
    const kfs = getFieldKeyframes(entitySnapshot, trackKey, fieldName);
    const existingAtTime = kfs.find((k) => Math.abs(k.time - snappedLocalTime) < 1 / 60);
    // Blender/Spine behavior:
    // If Auto-Key is ON: automatically insert or update keyframe at this time.
    // If Auto-Key is OFF: only update if parked on an existing keyframe, never create new keyframes.
    if (autoKeyEnabled || existingAtTime) {
      return setKeyframe(entitySnapshot, trackKey, fieldName, snappedLocalTime, value);
    }
    return null;
  };
 
  // A TransitionClip (ecs.js) draws nothing itself: it blends the clips on
  // either side of its cut. It has no Transform, no renderer and nothing to
  // attach a script to, so it gets its own inspector body instead of the
  // component stack, and the Add Component / Save as Prefab footer actions
  // (which would only produce controls that do nothing, or a prefab that
  // resolves to nothing on its own) are hidden for it.
  const isTransitionClip = isTransitionClipEntity(selectedEntity);
 
  const transformComp = selectedEntity.components.find(c => c.type === 'Transform') || {
    x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1, opacity: 1
  };
 
  const textComp = selectedEntity.components.find(c => c.type === 'TextRenderer');
  const shapeComp = selectedEntity.components.find(c => c.type === 'ShapeRenderer');
  const videoComp = selectedEntity.components.find(c => c.type === 'VideoRenderer');
  const effectsComp = selectedEntity.components.find(c => c.type === 'VideoEffects');
  const audioComp = selectedEntity.components.find(c => c.type === 'AudioSource');
  const transitionComp = selectedEntity.components.find(c => c.type === 'TransitionComponent');
  const subtitleComp = selectedEntity.components.find(c => c.type === 'SubtitleTrack');
  const cameraComp = getCameraComponent(selectedEntity);
  const scriptComps = selectedEntity.components.filter(isScriptComponent);
 
  const updateTransform = (updates) => {
    // For each updated field: if it already has keyframes (or autoKey is on)
    // write a keyframe at the current time — the static prop is overridden by
    // the keyframe evaluator every frame anyway, so writing there is a no-op.
    // Fields with no keyframes and autoKey off get the normal static-prop write.
    let kfsSnapshot = selectedEntity.keyframes || {};
    let kfsChanged = false;
    const staticUpdates = {};
    // Transform.speed is a clip-level rate multiplier — it changes how long
    // the clip's source content takes to play, so the timeline clip length
    // must follow it (content amount duration × speed is preserved): a 2×
    // clip becomes half as long, a 0.5× clip twice as long. Only on the
    // static (non-keyframe) write — an animated/keyframed speed has no
    // single timeline length to derive, so it leaves duration alone.
    let durationUpdate = null;
 
    Object.keys(updates).forEach((fieldName) => {
      const tempEntity = { ...selectedEntity, keyframes: kfsSnapshot };
      const result = tryWriteKeyframe(tempEntity, 'Transform', fieldName, updates[fieldName]);
      if (result) {
        kfsSnapshot = result;
        kfsChanged = true;
      } else {
        staticUpdates[fieldName] = updates[fieldName];
        if (fieldName === 'speed') {
          const oldSpeed = Number(transformComp.speed ?? 1) || 1;
          const newSpeed = Number(updates[fieldName]) || 1;
          if (oldSpeed > 0 && newSpeed > 0 && oldSpeed !== newSpeed) {
            durationUpdate = Math.max(0.2, (selectedEntity.duration || 0) * (oldSpeed / newSpeed));
          }
        }
      }
    });
 
    const batchUpdate = {};
    if (kfsChanged) batchUpdate.keyframes = kfsSnapshot;
    if (durationUpdate !== null) batchUpdate.duration = durationUpdate;
    if (Object.keys(staticUpdates).length > 0) {
      const updatedComponents = selectedEntity.components.map((c) =>
        c.type === 'Transform' ? { ...c, ...staticUpdates } : c
      );
      if (!selectedEntity.components.some((c) => c.type === 'Transform')) {
        updatedComponents.unshift({ type: 'Transform', ...staticUpdates });
      }
      batchUpdate.components = updatedComponents;
    }
    if (Object.keys(batchUpdate).length > 0) {
      onUpdateEntity(selectedEntity.id, batchUpdate);
    }
  };
 
  const updateComponent = (compType, updates) => {
    // Create the component if the entity doesn't have one yet (legacy
    // entities — e.g. a schema-0 `type: 'video'` clip with no
    // VideoRenderer component — would otherwise swallow the update: the
    // map finds no match and the volume change goes nowhere). Newer
    // entities just get the in-place merge as before.
    const exists = selectedEntity.components.some(c => c.type === compType);
    const updatedComponents = exists
      ? selectedEntity.components.map(c => c.type === compType ? { ...c, ...updates } : c)
      : [...selectedEntity.components, { type: compType, ...updates }];
    onUpdateEntity(selectedEntity.id, { components: updatedComponents });
  };
 
  const updateScriptProps = (scriptId, propKey, propVal) => {
    const trackKey = `script:${scriptId}`;
    const newKfs = tryWriteKeyframe(selectedEntity, trackKey, propKey, propVal);
    if (newKfs) {
      // Animated field or autoKey: write keyframe only — the renderer will
      // evaluate it and pass the correct value to the script at render time.
      onUpdateEntity(selectedEntity.id, { keyframes: newKfs });
    } else {
      // Non-animated field: write to static prop as before.
      const updatedComponents = selectedEntity.components.map((c) => {
        if (isScriptComponent(c) && c.scriptId === scriptId) {
          return { ...c, props: { ...(c.props || {}), [propKey]: propVal } };
        }
        return c;
      });
      onUpdateEntity(selectedEntity.id, { components: updatedComponents });
    }
  };
 
  const updateScriptComp = (scriptId, updates) => {
    const updatedComponents = selectedEntity.components.map((c) =>
      isScriptComponent(c) && c.scriptId === scriptId ? { ...c, ...updates } : c
    );
    onUpdateEntity(selectedEntity.id, { components: updatedComponents });
  };
 
  /**
   * Static prop writes for script *actions* (an inspector button, see
   * engine/scriptActions.js).
   *
   * Deliberately NOT updateScriptProps above: that one writes a keyframe when
   * the field is animated. A button is a click, not an edit at the playhead,
   * so an action's `set`/`setAll` must not create or depend on animation
   * state — clicking "Randomise" on a keyframed seed should not add a keyframe.
   */
  const setScriptProps = (scriptId, patch) => {
    const updatedComponents = selectedEntity.components.map((c) => {
      if (isScriptComponent(c) && c.scriptId === scriptId) {
        return { ...c, props: { ...(c.props || {}), ...patch } };
      }
      return c;
    });
    onUpdateEntity(selectedEntity.id, { components: updatedComponents });
  };
 
  const handleSavePrefabClick = () => {
    onSaveAsPrefab(selectedEntity);
    setSavedPrefab(true);
    setTimeout(() => setSavedPrefab(false), 2000);
  };
 
  // Presentation-only: icons live here (JSX), the underlying catalog logic
  // (search filtering, kind grouping) is owned by useComponentCardActions.
  const RENDERER_ICONS = {
    TextRenderer: <Type size={12} className="text-amber" />,
    ShapeRenderer: <Square size={12} className="text-cyan" />,
    VideoRenderer: <Film size={12} className="text-indigo" />,
    AudioSource: <Volume2 size={12} className="text-emerald" />,
    TransitionComponent: <Sparkles size={12} className="text-amber" />,
    SubtitleTrack: <Captions size={12} className="text-cyan" />,
    Camera: <Camera size={12} style={{ color: '#c084fc' }} />,
    VideoEffects: <Palette size={12} className="text-amber" />,
  };
  const rendererItems = [
    { type: 'TextRenderer', label: 'Text Component', present: !!textComp },
    { type: 'ShapeRenderer', label: 'Shape Component', present: !!shapeComp },
    { type: 'VideoRenderer', label: 'Video Component', present: !!videoComp },
    { type: 'AudioSource', label: 'Audio Component', present: !!audioComp },
    { type: 'TransitionComponent', label: 'GL Transition', present: !!transitionComp },
    { type: 'SubtitleTrack', label: 'Subtitle Track', present: !!subtitleComp },
    { type: 'Camera', label: '3D Camera Component', present: !!cameraComp },
    // Only does something on a clip that has a video.
    ...(videoComp ? [{ type: 'VideoEffects', label: 'Colour & Green Screen', present: !!effectsComp }] : []),
  ];
 
  const visibleRendererItems = rendererItems.filter((it) => matchesSearch(it.label) || matchesSearch(it.type));
 
  const scriptKinds = SCRIPT_KINDS;
  // Scripts are listed as one flat group — the runtime kind is internal.
  const flatScripts = scriptKinds.flatMap((kind) => scriptsByKind(kind));
 
  return (
    <aside
      ref={sidebarRef}
      className={`inspector-sidebar${isScriptDragOver ? ' script-drop-zone' : ''}`}
      onDragOver={handleInspectorDragOver}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) handleInspectorDragLeave();
      }}
      onDrop={handleInspectorDrop}
    >
      {/* GameObject Name & Track */}
      <div className="inspector-header-box">
        {selectedEntity.prefabAssetId && (
          <div className="inspector-prefab-bar">
            <div className="inspector-prefab-info">
              <div className="inspector-prefab-title">
                <Package size={12} className="text-cyan" />
                <span className="inspector-prefab-name" title={prefabs.find((p) => p.id === selectedEntity.prefabAssetId)?.name}>
                  {prefabs.find((p) => p.id === selectedEntity.prefabAssetId)?.name?.replace(/\.prefab(\.json)?$/i, '') || 'Prefab'}
                </span>
                <span className="inspector-prefab-pill">Instance</span>
              </div>
              <div className="inspector-prefab-actions">
                <button
                  type="button"
                  className="prefab-action-btn"
                  onClick={() => onEnterPrefabMode && onEnterPrefabMode(selectedEntity.prefabAssetId)}
                  title="Open Prefab in Prefab Editing Mode"
                >
                  <ExternalLink size={11} />
                  <span>Open</span>
                </button>
                <button
                  type="button"
                  className={`prefab-action-btn${appliedPrefab ? ' success' : ''}`}
                  onClick={async () => {
                    if (onApplyToPrefab) {
                      await onApplyToPrefab(selectedEntity.id);
                      setAppliedPrefab(true);
                      setTimeout(() => setAppliedPrefab(false), 2000);
                    }
                  }}
                  title="Apply changes to original Prefab asset"
                >
                  <Check size={11} />
                  <span>{appliedPrefab ? 'Applied!' : 'Apply'}</span>
                </button>
                <button
                  type="button"
                  className={`prefab-action-btn${revertedPrefab ? ' success' : ''}`}
                  onClick={() => {
                    if (onRevertToPrefab) {
                      onRevertToPrefab(selectedEntity.id);
                      setRevertedPrefab(true);
                      setTimeout(() => setRevertedPrefab(false), 2000);
                    }
                  }}
                  title="Revert overrides back to Prefab asset state"
                >
                  <RotateCcw size={11} />
                  <span>{revertedPrefab ? 'Reverted!' : 'Revert'}</span>
                </button>
                <button
                  type="button"
                  className="prefab-action-btn detach"
                  onClick={() => onDetachPrefab && onDetachPrefab(selectedEntity.id)}
                  title="Detach from Prefab (Unpack into independent clip)"
                >
                  <Unlink size={11} />
                  <span>Detach</span>
                </button>
              </div>
            </div>
          </div>
        )}
 
        <div className="inspector-header-field">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '2px' }}>
            <label className="field-label-sm">Name</label>
            {onToggleLock && (
              <button
                type="button"
                className={`inspector-lock-btn${isLocked ? ' locked' : ''}`}
                onClick={onToggleLock}
                title={isLocked ? 'Inspector Locked: stays pinned to this entity' : 'Lock Inspector: pin this entity'}
              >
                {isLocked ? <Lock size={11} /> : <Unlock size={11} />}
                <span>{isLocked ? 'Locked' : 'Lock'}</span>
              </button>
            )}
          </div>
          <input
            type="text"
            className="inspector-name-input"
            value={selectedEntity.name}
            onChange={(e) => onUpdateEntity(selectedEntity.id, { name: e.target.value })}
          />
        </div>
 
        <div className="inspector-header-row">
          <div className="inspector-header-field">
            <label className="field-label-sm">Track</label>
            <select
              className="inspector-track-select"
              value={selectedEntity.trackId || 'track-1'}
              onChange={(e) => onUpdateEntity(selectedEntity.id, { trackId: e.target.value })}
            >
              {tracks.map((t) => (
                <option key={t.id} value={t.id}>{t.name}</option>
              ))}
            </select>
          </div>
 
          <div className="inspector-header-field">
            <label className="field-label-sm">Parent</label>
            <select
              className="inspector-track-select"
              value={selectedEntity.parentId || ''}
              onChange={(e) => onUpdateEntity(selectedEntity.id, { parentId: e.target.value || null })}
            >
              <option value="">None (Root)</option>
              {eligibleParentEntities.map((ent) => (
                <option key={ent.id} value={ent.id}>
                  {ent.indent ? `${ent.indent}└─ ` : ''}{ent.name}
                </option>
              ))}
            </select>
          </div>
        </div>
 
      </div>
 
      {/* Component Stack */}
      <div className="inspector-scroll-area">
 
        {/* ========== TRANSITION CLIP — replaces the whole component stack ========== */}
        {isTransitionClip && (
          <TransitionClipInspector
            entity={selectedEntity}
            entities={entities}
            mediaAssets={mediaAssets}
            onUpdateEntity={onUpdateEntity}
            isOpen={openFoldouts.TransitionClip !== false}
            onToggle={() => toggleFoldout('TransitionClip')}
          />
        )}
 
        {/* ========== AUTO KEY TOGGLE ========== */}
        {!isTransitionClip && (
          <>
        <div className="inspector-auto-key-bar">
          <button
            className={`inspector-auto-key-btn${autoKeyEnabled ? ' active' : ''}`}
            aria-pressed={!!autoKeyEnabled}
            onClick={() => setAutoKeyEnabled && setAutoKeyEnabled(!autoKeyEnabled)}
            title={autoKeyEnabled ? 'Auto Key: ON — property changes create keyframes automatically' : 'Auto Key: OFF — click to enable automatic keyframing'}
          >
            <Key size={13} />
            <span>Auto Key</span>
            <span className="auto-key-state">{autoKeyEnabled ? 'ON' : 'OFF'}</span>
          </button>
        </div>
 
        {/* ========== TRANSFORM ========== */}
        <TransformCard
          transformComp={transformComp}
          isOpen={openFoldouts.Transform}
          onToggle={() => toggleFoldout('Transform')}
          resolveComponentValues={resolveComponentValues}
          updateTransform={updateTransform}
          selectedEntity={selectedEntity}
          currentTime={currentTime}
          onUpdateEntity={onUpdateEntity}
        />
 
        {/* ========== TEXT RENDERER ========== */}
        {textComp && (
          <TextRendererCard
            textComp={textComp}
            subtitleComp={subtitleComp}
            entities={entities}
            selectedEntity={selectedEntity}
            isOpen={openFoldouts.Text}
            onToggle={() => toggleFoldout('Text')}
            dragOverCompType={dragOverCompType}
            handleCardDragStart={handleCardDragStart}
            handleCardDragOver={handleCardDragOver}
            handleCardDrop={handleCardDrop}
            handleCardDragEnd={handleCardDragEnd}
            removeComponent={removeComponent}
            resolveComponentValues={resolveComponentValues}
            tryWriteKeyframe={tryWriteKeyframe}
            updateComponent={updateComponent}
            currentTime={currentTime}
            onUpdateEntity={onUpdateEntity}
          />
        )}
 
        {/* ========== SHAPE RENDERER ========== */}
        {shapeComp && (
          <ShapeRendererCard
            shapeComp={shapeComp}
            isOpen={openFoldouts.Shape}
            onToggle={() => toggleFoldout('Shape')}
            dragOverCompType={dragOverCompType}
            handleCardDragStart={handleCardDragStart}
            handleCardDragOver={handleCardDragOver}
            handleCardDrop={handleCardDrop}
            handleCardDragEnd={handleCardDragEnd}
            removeComponent={removeComponent}
            updateComponent={updateComponent}
            selectedEntity={selectedEntity}
            currentTime={currentTime}
            onUpdateEntity={onUpdateEntity}
          />
        )}
 
        {/* ========== COLOUR & GREEN SCREEN (video clips) ========== */}
        {effectsComp && (
          <VideoEffectsCard
            effectsComp={effectsComp}
            isOpen={openFoldouts.VideoEffects !== false}
            onToggle={() => setOpenFoldouts((prev) => ({ ...prev, VideoEffects: prev.VideoEffects === false }))}
            dragOverCompType={dragOverCompType}
            handleCardDragStart={handleCardDragStart}
            handleCardDragOver={handleCardDragOver}
            handleCardDrop={handleCardDrop}
            handleCardDragEnd={handleCardDragEnd}
            removeComponent={removeComponent}
            updateComponent={updateComponent}
            resolveComponentValues={resolveComponentValues}
            tryWriteKeyframe={tryWriteKeyframe}
            selectedEntity={selectedEntity}
            currentTime={currentTime}
            onUpdateEntity={onUpdateEntity}
          />
        )}

        {/* ========== MOTION TRACKING (a tool on video clips, not a component) ========== */}
        {videoComp && (
          <MotionTrackingCard
            key={`track-${selectedEntity.id}`}
            selectedEntity={selectedEntity}
            entities={entities}
            currentTime={currentTime}
            fps={fps}
            onUpdateEntity={onUpdateEntity}
            isOpen={openFoldouts.MotionTracking === true}
            onToggle={() => toggleFoldout('MotionTracking')}
          />
        )}

        {/* ========== MEDIA SETTINGS (AudioSource volume only — video has no volume control) ========== */}
        {audioComp && (
          <MediaSettingsCard
            compType="AudioSource"
            comp={audioComp}
            title={videoComp ? 'Audio Media Settings' : 'Media Settings'}
            isOpen={openFoldouts.AudioMedia !== undefined ? openFoldouts.AudioMedia : openFoldouts.Media}
            onToggle={() => toggleFoldout(videoComp ? 'AudioMedia' : 'Media')}
            dragOverCompType={dragOverCompType}
            handleCardDragStart={handleCardDragStart}
            handleCardDragOver={handleCardDragOver}
            handleCardDrop={handleCardDrop}
            handleCardDragEnd={handleCardDragEnd}
            updateComponent={updateComponent}
          />
        )}
 
        {/* ========== GL TRANSITION COMPONENT ========== */}
        {transitionComp && (
          <TransitionCard
            transitionComp={transitionComp}
            isOpen={openFoldouts.Transition !== false}
            onToggle={() => toggleFoldout('Transition')}
            dragOverCompType={dragOverCompType}
            handleCardDragStart={handleCardDragStart}
            handleCardDragOver={handleCardDragOver}
            handleCardDrop={handleCardDrop}
            handleCardDragEnd={handleCardDragEnd}
            removeComponent={removeComponent}
            updateComponent={updateComponent}
            openPicker={openPicker}
          />
        )}
 
        {/* ========== SUBTITLE TRACK — data-only timed phrases ========== */}
        {subtitleComp && (
          <SubtitleTrackCard
            subtitleComp={subtitleComp}
            selectedEntity={selectedEntity}
            currentTime={currentTime}
            onUpdateEntity={onUpdateEntity}
            isOpen={openFoldouts.SubtitleTrack !== false}
            onToggle={() => toggleFoldout('SubtitleTrack')}
            dragOverCompType={dragOverCompType}
            handleCardDragStart={handleCardDragStart}
            handleCardDragOver={handleCardDragOver}
            handleCardDrop={handleCardDrop}
            handleCardDragEnd={handleCardDragEnd}
            removeComponent={removeComponent}
            onOpenPackageManager={onOpenPackageManager}
            mediaAssets={mediaAssets}
          />
        )}

        {/* ========== 3D CAMERA COMPONENT ========== */}
        {cameraComp && (
          <CameraCard
            cameraComp={cameraComp}
            isOpen={openFoldouts.Camera !== false}
            onToggle={() => toggleFoldout('Camera')}
            dragOverCompType={dragOverCompType}
            handleCardDragStart={handleCardDragStart}
            handleCardDragOver={handleCardDragOver}
            handleCardDrop={handleCardDrop}
            handleCardDragEnd={handleCardDragEnd}
            removeComponent={removeComponent}
            updateComponent={updateComponent}
            resolveComponentValues={resolveComponentValues}
            tryWriteKeyframe={tryWriteKeyframe}
            selectedEntity={selectedEntity}
            currentTime={currentTime}
            onUpdateEntity={onUpdateEntity}
          />
        )}

        {/* ========== CUES — named moments of this clip its scripts read ========== */}
        {(scriptComps.length > 0 || selectedEntity.cues?.length > 0) && (
          <CuesCard
            selectedEntity={selectedEntity}
            scriptComps={scriptComps}
            scripts={scripts}
            currentTime={currentTime}
            onUpdateEntity={onUpdateEntity}
            isOpen={openFoldouts.Cues !== false}
            onToggle={() => toggleFoldout('Cues')}
          />
        )}

        {/* ========== SCRIPTS (motion / React / Canvas — one component type) ========== */}
        {scriptComps.map((scriptComp) => {
          const foldoutKey = `Script:${scriptComp.scriptId}`;
          // Per-script foldout state defaults to open until the user
          // collapses it, same as every other card.
          const isOpen = openFoldouts[foldoutKey] !== false;
 
          return (
            <ScriptCard
              key={scriptComp.scriptId}
              scriptComp={scriptComp}
              scripts={scripts}
              isOpen={isOpen}
              onToggle={() => toggleFoldout(foldoutKey)}
              dragOverCompType={dragOverCompType}
              handleCardDragStart={handleCardDragStart}
              handleCardDragOver={handleCardDragOver}
              handleCardDrop={handleCardDrop}
              handleCardDragEnd={handleCardDragEnd}
              removeComponent={removeComponent}
              onOpenScriptEditor={onOpenScriptEditor}
              resolveComponentValues={resolveComponentValues}
              updateScriptProps={updateScriptProps}
              setScriptProps={setScriptProps}
              updateScriptComp={updateScriptComp}
              selectedEntity={selectedEntity}
              currentTime={currentTime}
              onUpdateEntity={onUpdateEntity}
              entities={entities}
              mediaAssets={mediaAssets}
              tracks={tracks}
              fps={fps}
            />
          );
        })}
          </>
        )}
      </div>
 
      {/* Footer Actions */}
      <div className={`inspector-footer${footerSize ? ' ' + footerSize : ''}`} ref={footerRef}>
        {!isTransitionClip && (
        <div className="add-comp-wrapper">
          <button
            className="unity-btn unity-btn-secondary full-width"
            onClick={() => {
              if (!showAddComponent && sidebarRef.current && footerRef.current) {
                const room = sidebarRef.current.clientHeight - footerRef.current.offsetHeight - 12;
                setPopoverMaxHeight(Math.max(160, Math.min(340, room)));
              }
              setShowAddComponent(!showAddComponent);
            }}
          >
            <Plus size={13} />
            <span className="btn-label-full">Add Component</span>
            <span className="btn-label-short">Add</span>
          </button>
 
          {showAddComponent && (
            <div className="comp-dropdown-popover add-component-popover" style={{ maxHeight: popoverMaxHeight }}>
              {/* Live search across built-in components + scripts */}
              <div className="search-bar-sm add-comp-search">
                <Search size={11} className="search-icon" />
                <input
                  type="text"
                  placeholder="Search components…"
                  value={componentSearch}
                  onChange={(e) => setComponentSearch(e.target.value)}
                  autoFocus
                />
                {componentSearch && (
                  <button
                    className="clear-search-btn"
                    onClick={() => setComponentSearch('')}
                    title="Clear search"
                  >
                    ×
                  </button>
                )}
              </div>
 
              <div className="add-comp-scroll">
                {/* 📁 Renderers — built-in visual components */}
                <div className="comp-category">
                  <button
                    className="comp-category-header"
                    onClick={() => toggleCompCategory('renderers')}
                  >
                    {openCompCategories.renderers ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                    {openCompCategories.renderers ? <FolderOpen size={12} className="text-cyan" /> : <Folder size={12} className="text-cyan" />}
                    <span>Renderers</span>
                  </button>
                  {openCompCategories.renderers && (
                    <div className="comp-category-items">
                      {visibleRendererItems.map((item) => (
                        <button
                          key={item.type}
                          className="popover-item"
                          onClick={() => handleAddComponent(item.type)}
                          title={item.present ? 'Already attached to this clip' : `Add ${item.label}`}
                          disabled={item.present}
                        >
                          {RENDERER_ICONS[item.type]}
                          <span>{item.label}</span>
                          {item.present && <span className="popover-kind-tag">added</span>}
                        </button>
                      ))}
                      {visibleRendererItems.length === 0 && (
                        <div className="popover-empty-hint">No renderers match your search.</div>
                      )}
                    </div>
                  )}
                </div>
 
                {/* 📁 Scripts — grouped by kind (Motion / React / Canvas) */}
                <div className="comp-category">
                  <button
                    className="comp-category-header"
                    onClick={() => toggleCompCategory('scripts')}
                  >
                    {openCompCategories.scripts ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                    {openCompCategories.scripts ? <FolderOpen size={12} className="text-emerald" /> : <Folder size={12} className="text-emerald" />}
                    <span>Scripts</span>
                  </button>
                  {openCompCategories.scripts && (
                    <div className="comp-category-items">
                      {allScripts.length === 0 && !searchTerm && (
                        <div className="popover-empty-hint">No scripts yet. Create one from the Project panel.</div>
                      )}
                      {flatScripts.length > 0 && (
                        <div className="comp-kind-group">
                          {flatScripts.map((s) => {
                            const Meta2 = scriptKindMeta(s.kind);
                            const attached = scriptComps.some((c) => c.scriptId === s.id);
                            return (
                              <button
                                key={s.id}
                                className="popover-item"
                                onClick={() => handleAttachScript(s.id)}
                                title={attached ? 'Already attached to this clip' : `Attach ${s.name}`}
                              >
                                <Meta2.icon size={12} className={Meta2.className} />
                                <span className="popover-item-name">{s.name}</span>
                                {attached && <span className="popover-kind-tag">added</span>}
                              </button>
                            );
                          })}
                        </div>
                      )}
                      {allScripts.length > 0 && searchTerm &&
                        flatScripts.length === 0 && (
                          <div className="popover-empty-hint">No scripts match your search.</div>
                        )}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
        )}
 
        {!isTransitionClip && (
          <button className="unity-btn unity-btn-prefab full-width" onClick={handleSavePrefabClick}>
            {savedPrefab ? <Check size={13} /> : <Package size={13} />}
            <span className="btn-label-full">{savedPrefab ? 'Saved to Prefabs!' : 'Save as Prefab'}</span>
            <span className="btn-label-short">{savedPrefab ? 'Saved' : 'Prefab'}</span>
          </button>
        )}
 
        <button className="unity-btn unity-btn-danger-text full-width" onClick={() => onDeleteEntity(selectedEntity.id)}>
          <Trash2 size={12} />
          <span className="btn-label-full">Delete Clip</span>
          <span className="btn-label-short">Delete</span>
        </button>
      </div>
 
      {pickerModal}
    </aside>
  );
});