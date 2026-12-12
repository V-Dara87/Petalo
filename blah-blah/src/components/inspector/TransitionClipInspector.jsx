import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Maximize2, Pause, Play, RotateCcw, Scissors, Sparkles } from 'lucide-react';
import {
  FEATURED_TRANSITIONS,
  ALL_GL_TRANSITIONS,
  getTransitionPreset,
  renderTransitionPreviewFrame,
  startTransitionPreviewLoop,
} from '../../engine/glTransitions';
import { getTransitionClipComponent } from '../../engine/ecs';
import {
  TRANSITION_MIN_DURATION,
  buildMediaDurationsFromAssets,
  findTransitionNeighbours,
  getTransitionHandles,
  maxTransitionDuration,
  resizeTransitionAboutCut,
} from '../../engine/renderPipeline';
import { DragNumber } from '../shared/DragNumber';
import { TransitionPickerModal } from '../modals/TransitionPickerModal';
import { InspectorCardHeader } from './InspectorCardHeader';
import { OdinPropertyDrawer } from './OdinPropertyDrawer';
import './transition-inspector.css';
 
/**
 * Inspector for a TransitionClip (ecs.js createTransitionClipEntity): the
 * clip that blends the video before a cut into the video after it.
 *
 * It replaces the whole inspector body for that entity type. A TransitionClip
 * has no Transform, no renderer and nothing to attach a script to (it draws
 * nothing itself), so the usual Transform card and Add Component list would
 * only offer controls that do nothing. See UnityInspector.jsx.
 *
 * What it edits, and where each edit lands:
 *   - Preset + params  → the TransitionClipComponent (preset, params). The
 *     dropdown and the gallery (TransitionPickerModal) both go through the
 *     same `applyPreset`, so picking from either resets params to that
 *     preset's defaults exactly as the legacy TransitionInspector does.
 *   - Length           → the entity's own `duration`, resized ABOUT THE CUT
 *     (resizeTransitionAboutCut, the same helper the timeline's edge drag
 *     uses). The cut is `startTime + duration / 2`, and it is what ties the
 *     transition to its two neighbours; changing the length while keeping
 *     `startTime` would slide the cut off the join and orphan the clip. The
 *     ceiling is maxTransitionDuration, the same limit the timeline enforces,
 *     so a length typed here can never exceed the spare footage the timeline
 *     would have refused.
 *
 * Not offered here: a progress-easing curve. The resolver hands every
 * consumer (preview, export, audio crossfade) a strictly linear progress, and
 * the existing curve tools edit keyframe interpolation, which a transition
 * clip does not have. A curve control would store a value nothing reads.
 *
 * Props:
 *   entity         the selected TransitionClip
 *   entities       every clip in the project (to find the neighbours)
 *   mediaAssets    project media (for probed source durations → handle footage)
 *   onUpdateEntity (id, patch) — the inspector's shared entity updater
 *   isOpen/onToggle  foldout state, same as every other inspector card
 */
export function TransitionClipInspector({
  entity,
  entities = [],
  mediaAssets = [],
  onUpdateEntity,
  isOpen = true,
  onToggle,
}) {
  const comp = getTransitionClipComponent(entity);
  const presetId = comp?.preset || 'crossfade';
  const preset = getTransitionPreset(presetId);
  const params = comp?.params || {};
  const enabled = comp?.enabled !== false;
  const hasCustomGlsl = Boolean(comp?.customGlsl);
 
  const [pickerOpen, setPickerOpen] = useState(false);
  const [previewPlaying, setPreviewPlaying] = useState(true);
  const [previewProgress, setPreviewProgress] = useState(0.5);
 
  // Live preview of the chosen shader (same helper the legacy inspector and
  // the gallery use). Params ride in a ref so dragging a slider updates the
  // running loop without tearing the WebGL context down on every change.
  const previewCanvasRef = useRef(null);
  const progressBarRef = useRef(null);
  const paramsRef = useRef(params);
  paramsRef.current = params;
  useEffect(() => {
    if (!isOpen || !enabled || !previewCanvasRef.current) return undefined;
    if (!previewPlaying) {
      renderTransitionPreviewFrame(
        previewCanvasRef.current,
        presetId,
        previewProgress,
        paramsRef.current
      );
      if (progressBarRef.current) {
        progressBarRef.current.style.width = `${Math.round(previewProgress * 100)}%`;
      }
      return undefined;
    }
    return startTransitionPreviewLoop(
      previewCanvasRef.current,
      presetId,
      () => paramsRef.current,
      (p) => {
        if (progressBarRef.current) {
          progressBarRef.current.style.width = `${Math.round(p * 100)}%`;
        }
      }
    );
  }, [isOpen, enabled, presetId, previewPlaying, previewProgress, params]);
 
  // Neighbours + spare footage: the numbers behind both the length ceiling
  // and the status line. Edit-time durations come from the probed media
  // assets, the same stand-in the timeline block uses.
  const mediaDurations = useMemo(
    () => buildMediaDurationsFromAssets(entities, mediaAssets),
    [entities, mediaAssets],
  );
  const { a, b } = useMemo(() => findTransitionNeighbours(entity, entities), [entity, entities]);
  const hasPair = Boolean(a && b);
  const ceiling = hasPair ? maxTransitionDuration(a, b, mediaDurations) : Infinity;
  const handles = hasPair ? getTransitionHandles(a, b, mediaDurations) : null;
 
  const patchComponent = (updates) => {
    const components = (entity.components || []).map((c) =>
      c.type === comp?.type ? { ...c, ...updates } : c);
    onUpdateEntity(entity.id, { components });
  };
 
  const applyPreset = (nextPresetId, nextParams) => {
    const next = getTransitionPreset(nextPresetId);
    patchComponent({
      preset: nextPresetId,
      params: nextParams ?? { ...(next.defaultParams || {}) },
    });
  };
 
  const handleParamChange = (name, val) => patchComponent({ params: { ...params, [name]: val } });
  const handleResetParams = () => patchComponent({ params: { ...(preset.defaultParams || {}) } });
 
  // Length edit: keep the cut where it is and grow/shrink both sides equally.
  // resizeTransitionAboutCut treats "the pointer wants this edge at time X",
  // so ask for the END edge to sit half the wanted length past the cut.
  const handleLengthChange = (wanted) => {
    const origStart = entity.startTime || 0;
    const origDuration = entity.duration || 0;
    const cut = origStart + origDuration / 2;
    const { startTime, duration } = resizeTransitionAboutCut({
      edge: 'end',
      origStart,
      origDuration,
      rawEdgeTime: cut + wanted / 2,
      maxDuration: ceiling,
    });
    // Skip a no-op write so dragging against the ceiling does not spam undo
    // history with identical states.
    if (Math.abs(duration - origDuration) < 1e-6 && Math.abs(startTime - origStart) < 1e-6) return;
    onUpdateEntity(entity.id, { startTime, duration });
  };
 
  const lengthMax = Number.isFinite(ceiling) ? Math.max(TRANSITION_MIN_DURATION, ceiling) : 10;
  const lengthShown = Math.round((entity.duration || 0) * 100) / 100;
 
  // One status line, in plain words. The three cases are the ones the export
  // dialog also warns about (renderPipeline.js auditTransitionClips), so the
  // inspector and the export never contradict each other.
  const needsHandles = hasPair && (handles.headBefore <= 0.02 || handles.tailAfter <= 0.02);
  const canAutoTrim = needsHandles && a.duration > 0.6 && b.duration > 0.6;

  const handleAutoTrimHandles = () => {
    if (!canAutoTrim) return;
    const half = Math.min(0.4, (entity.duration || 0.8) / 2, a.duration / 3, b.duration / 3);
    if (half <= 0.05) return;

    const needTail = handles.tailAfter <= 0.02;
    const needHead = handles.headBefore <= 0.02;

    const aEnd = (a.startTime || 0) + (a.duration || 0);
    const newCut = needTail ? Number((aEnd - half).toFixed(3)) : aEnd;
    const transDur = Number(entity.duration || 0.8);

    if (needTail) {
      onUpdateEntity(a.id, { duration: Number(((a.duration || 0) - half).toFixed(3)) });
      onUpdateEntity(entity.id, {
        startTime: Math.max(0, Number((newCut - transDur / 2).toFixed(3))),
      });
    }

    if (needHead || needTail) {
      const bPatch = {};
      if (needTail) {
        bPatch.startTime = newCut;
      }
      if (needHead) {
        bPatch.duration = Number(((b.duration || 0) - half).toFixed(3));
        bPatch.components = (b.components || []).map((c) => {
          if (c.type === 'VideoRenderer' || c.type === 'AudioSource') {
            return { ...c, mediaOffset: Number(((c.mediaOffset || 0) + half).toFixed(3)) };
          }
          return c;
        });
      }
      onUpdateEntity(b.id, bPatch);
    }
  };

  let status;
  if (!hasPair) {
    status = {
      tone: 'bad',
      text: !a && !b
        ? 'Not on a cut. Move it onto the join between two clips or it will be skipped on export.'
        : !a
          ? 'No clip ends at this cut. It will be skipped on export.'
          : 'No clip starts at this cut. It will be skipped on export.',
    };
  } else if (needsHandles) {
    status = {
      tone: 'ok',
      text: `Blending "${a.name}" into "${b.name}" (edge frame held automatically).`,
    };
  } else {
    status = {
      tone: 'ok',
      text: `Blending "${a.name}" into "${b.name}".`,
    };
  }
  const StatusIcon = status.tone === 'ok' ? CheckCircle2 : AlertTriangle;
 
  return (
    <div className="inspector-card">
      <InspectorCardHeader
        icon={<Sparkles size={13} className="text-amber" />}
        title="Transition"
        isOpen={isOpen}
        onToggle={onToggle}
      />
      {isOpen && (
        <div className="inspector-card-body transition-inspector-container">
          <div className={`transition-clip-status ${status.tone}`}>
            <StatusIcon size={12} />
            <span style={{ flex: 1 }}>{status.text}</span>
            {canAutoTrim && (
              <button
                type="button"
                className="transition-clip-inline-btn"
                onClick={handleAutoTrimHandles}
                title="Trim 0.4s from each clip around the cut so both sides keep moving during the blend"
              >
                <Scissors size={10} style={{ marginRight: 3 }} />
                Auto-Trim
              </button>
            )}
          </div>
 
          <div className="inspector-row">
            <span className="row-label">Enabled</span>
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => patchComponent({ enabled: e.target.checked })}
            />
          </div>
 
          {enabled && (
            <>
              <div className="transition-preview-box">
                <div className="transition-preview-header">
                  <span className="preview-preset-title">{preset.name}</span>
                  <span className="preview-preset-cat">{preset.category}</span>
                </div>
                <div className="transition-canvas-wrapper" style={{ position: 'relative' }}>
                  <canvas
                    ref={previewCanvasRef}
                    width={280}
                    height={158}
                    className="transition-preview-canvas"
                    style={{ width: '100%', height: 'auto', display: 'block', borderRadius: 4 }}
                  />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 6 }}>
                  <button
                    type="button"
                    className="unity-btn unity-btn-secondary btn-xs"
                    style={{ padding: '2px 6px' }}
                    onClick={() => setPreviewPlaying((v) => !v)}
                    title={previewPlaying ? 'Pause preview' : 'Play preview loop'}
                  >
                    {previewPlaying ? <Pause size={10} /> : <Play size={10} />}
                  </button>
                  <div
                    style={{
                      position: 'relative',
                      flex: 1,
                      height: 6,
                      borderRadius: 3,
                      background: 'rgba(255,255,255,0.12)',
                      overflow: 'hidden',
                      cursor: 'pointer',
                    }}
                    onPointerDown={(e) => {
                      const rect = e.currentTarget.getBoundingClientRect();
                      const updateAt = (clientX) => {
                        const pct = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
                        setPreviewPlaying(false);
                        setPreviewProgress(pct);
                      };
                      updateAt(e.clientX);
                      const onMove = (me) => updateAt(me.clientX);
                      const onUp = () => {
                        window.removeEventListener('pointermove', onMove);
                        window.removeEventListener('pointerup', onUp);
                      };
                      window.addEventListener('pointermove', onMove);
                      window.addEventListener('pointerup', onUp);
                    }}
                    title="Click or drag to scrub transition progress"
                  >
                    <div
                      ref={progressBarRef}
                      style={{
                        height: '100%',
                        width: '50%',
                        background: '#38bdf8',
                        borderRadius: 3,
                        pointerEvents: 'none',
                      }}
                    />
                  </div>
                </div>
                <p className="preview-desc">{preset.description}</p>
              </div>
 
              {hasCustomGlsl && (
                <div className="transition-clip-status warn">
                  <AlertTriangle size={12} />
                  <span>This clip has a custom shader that overrides the preset above.</span>
                  <button
                    type="button"
                    className="transition-clip-inline-btn"
                    onClick={() => patchComponent({ customGlsl: undefined })}
                    title="Remove the custom shader so the selected preset is used"
                  >
                    Use preset
                  </button>
                </div>
              )}
 
              <div className="inspector-row">
                <span className="row-label">Shader</span>
                <div className="preset-select-group">
                  <select
                    className="inspector-select"
                    value={presetId}
                    onChange={(e) => applyPreset(e.target.value)}
                  >
                    <optgroup label="Featured Presets">
                      {FEATURED_TRANSITIONS.map((p) => (
                        <option key={p.id} value={p.id}>{p.name} ({p.category})</option>
                      ))}
                    </optgroup>
                    <optgroup label="All Transitions">
                      {ALL_GL_TRANSITIONS.map((p) => (
                        <option key={p.id} value={p.id}>{p.name}</option>
                      ))}
                    </optgroup>
                  </select>
                  <button
                    type="button"
                    className="gallery-open-btn"
                    title="Browse all transition presets visually"
                    onClick={() => setPickerOpen(true)}
                  >
                    <Maximize2 size={11} />
                  </button>
                </div>
              </div>
 
              <div className="inspector-row">
                <span className="row-label">Length</span>
                <DragNumber
                  label="s"
                  value={lengthShown}
                  onChange={handleLengthChange}
                  step={0.05}
                  min={TRANSITION_MIN_DURATION}
                  max={lengthMax}
                />
              </div>
              {Number.isFinite(ceiling) && (
                <div className="transition-clip-hint">
                  Up to {ceiling.toFixed(2)}s here, the most the spare footage around this cut allows.
                </div>
              )}
 
              <OdinPropertyDrawer
                paramsTypes={preset.paramsTypes || {}}
                defaultParams={preset.defaultParams || {}}
                values={params}
                onChange={handleParamChange}
                onResetAll={handleResetParams}
                title="Parameters"
              />
            </>
          )}
 
          <div className="transition-inspector-footer">
            <button
              type="button"
              className="transition-clip-quiet-link"
              onClick={handleResetParams}
              title="Reset shader parameters to this preset's defaults"
            >
              <RotateCcw size={11} />
              <span>Reset Parameters</span>
            </button>
          </div>
        </div>
      )}
 
      <TransitionPickerModal
        isOpen={pickerOpen}
        onClose={() => setPickerOpen(false)}
        targetSlot="in"
        currentPresetId={presetId}
        initialParams={params}
        onApplyPreset={(nextPresetId, _slot, nextParams) => applyPreset(nextPresetId, nextParams)}
      />
    </div>
  );
}
 