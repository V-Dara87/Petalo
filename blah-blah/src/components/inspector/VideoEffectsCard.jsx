import { Palette, Pipette, Trash2 } from 'lucide-react';
import { InspectorCardHeader } from './InspectorCardHeader';
import { InspectorFieldList } from './InspectorField';
import { COLOUR_PRESETS, VIDEO_EFFECTS_FIELDS, setKeyPicking } from '../../engine/videoEffects';
import './video-tools-cards.css';

/** Colour correction and green screen of a video clip (engine/videoEffects.js). */
export function VideoEffectsCard({
  effectsComp,
  isOpen,
  onToggle,
  dragOverCompType,
  handleCardDragStart,
  handleCardDragOver,
  handleCardDrop,
  handleCardDragEnd,
  removeComponent,
  updateComponent,
  resolveComponentValues,
  tryWriteKeyframe,
  selectedEntity,
  currentTime,
  onUpdateEntity,
}) {
  const values = resolveComponentValues('VideoEffects', effectsComp);
  const change = (name, value) => {
    const keyframes = tryWriteKeyframe(selectedEntity, 'VideoEffects', name, value);
    if (keyframes) onUpdateEntity(selectedEntity.id, { keyframes });
    else updateComponent('VideoEffects', { [name]: value });
  };

  // The preview shows the untouched video while picking: the key works on the
  // original colour, and the green is otherwise already gone.
  const pickKeyColour = async () => {
    setKeyPicking(true);
    try {
      const { sRGBHex } = await new window.EyeDropper().open();
      const m = /^rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(sRGBHex);
      change('keyColor', m ? `#${m.slice(1, 4).map((n) => Number(n).toString(16).padStart(2, '0')).join('')}` : sRGBHex);
    } catch {
      // Esc: nothing picked
    } finally {
      setKeyPicking(false);
    }
  };

  return (
    <div className="inspector-card">
      <InspectorCardHeader
        icon={<Palette size={13} className="text-amber" />}
        title="Colour & Green Screen"
        isOpen={isOpen}
        onToggle={onToggle}
        draggable
        isDragOver={dragOverCompType === 'VideoEffects'}
        onDragStart={handleCardDragStart('VideoEffects')}
        onDragOver={handleCardDragOver('VideoEffects')}
        onDrop={handleCardDrop('VideoEffects')}
        onDragEnd={handleCardDragEnd}
        actions={
          <button className="del-btn-sm" title="Remove" onClick={() => removeComponent('VideoEffects')}>
            <Trash2 size={11} />
          </button>
        }
      />
      {isOpen && (
        <div className="inspector-card-body video-tools-body">
          <div className="video-tools-presets" role="group" aria-label="Looks">
            {COLOUR_PRESETS.map((p) => (
              <button key={p.id} type="button" className="inspector-action-btn is-inline" onClick={() => updateComponent('VideoEffects', p.values)}>
                {p.label}
              </button>
            ))}
          </div>
          <InspectorFieldList
            fields={VIDEO_EFFECTS_FIELDS}
            values={values}
            onFieldChange={change}
            trackKey="VideoEffects"
            selectedEntity={selectedEntity}
            currentTime={currentTime}
            onUpdateEntity={onUpdateEntity}
          />
          {values.chromaEnabled && typeof window.EyeDropper === 'function' && (
            <button type="button" className="inspector-action-btn" onClick={pickKeyColour}>
              <Pipette size={11} /> Pick the colour from the preview
            </button>
          )}
        </div>
      )}
    </div>
  );
}
