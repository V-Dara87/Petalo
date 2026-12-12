import { Volume2 } from 'lucide-react';
import { DragNumber } from '../shared/DragNumber';
import { InspectorCardHeader } from './InspectorCardHeader';
import { FieldContextRow } from './InspectorField';
 
/**
 * Volume-only settings card for AudioSource. VideoRenderer intentionally has
 * no volume control (video sound is owned by the paired audio clip).
 * Pulled out of UnityInspector.jsx (Step 9).
 */
export function MediaSettingsCard({
  compType, // 'AudioSource'
  comp,
  title,
  isOpen,
  onToggle,
  dragOverCompType,
  handleCardDragStart,
  handleCardDragOver,
  handleCardDrop,
  handleCardDragEnd,
  updateComponent,
}) {
  return (
    <div className="inspector-card">
      <InspectorCardHeader
        icon={<Volume2 size={13} className="text-emerald" />}
        title={title}
        isOpen={isOpen}
        onToggle={onToggle}
        draggable
        isDragOver={dragOverCompType === compType}
        onDragStart={handleCardDragStart(compType)}
        onDragOver={handleCardDragOver(compType)}
        onDrop={handleCardDrop(compType)}
        onDragEnd={handleCardDragEnd}
      />
      {isOpen && (
        <div className="inspector-card-body">
          <FieldContextRow
            field={{ name: 'volume', type: 'number', min: 0, max: 100, defaultVal: compType === 'AudioSource' ? 1 : 0 }}
            value={parseFloat((comp.volume ?? (compType === 'AudioSource' ? 1 : 0)).toFixed(2))}
            onChange={(v) => updateComponent(compType, { volume: v })}
          >
            <span className="row-label">Volume</span>
            <DragNumber
              label="vol"
              value={parseFloat((comp.volume ?? (compType === 'AudioSource' ? 1 : 0)).toFixed(2))}
              step={0.01}
              min={0}
              max={100}
              onChange={(v) => {
                updateComponent(compType, { volume: v });
              }}
            />
          </FieldContextRow>
        </div>
      )}
    </div>
  );
}