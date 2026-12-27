import { useMemo } from 'react';
import { Flag, Plus, Trash2, Crosshair } from 'lucide-react';
import { DragNumber } from '../shared/DragNumber';
import { InspectorCardHeader } from './InspectorCardHeader';
import { cuesOf, findScriptCues, moveCueById, uniqueCueName, withCue } from '../../engine/cues';
import './cues-card.css';

/**
 * The clip's Cues (engine/cues.js): name + time, the same flags that can be
 * dragged on the timeline. Cues the clip's scripts read but the clip does not
 * have yet are offered as one-click buttons, at the script's own default time.
 */
export function CuesCard({ selectedEntity, scriptComps, scripts, currentTime, onUpdateEntity, isOpen, onToggle }) {
  const cues = cuesOf(selectedEntity);
  const duration = selectedEntity.duration;
  const localTime = Math.min(duration, Math.max(0, currentTime - selectedEntity.startTime));

  const scriptCues = useMemo(() => {
    const found = new Map();
    for (const comp of scriptComps) {
      const code = scripts.find((s) => s.id === comp.scriptId)?.code;
      for (const c of findScriptCues(code)) if (!found.has(c.name)) found.set(c.name, c);
    }
    return [...found.values()];
  }, [scriptComps, scripts]);

  const missing = scriptCues.filter((c) => !cues.some((own) => own.name === c.name));
  const save = (next) => onUpdateEntity(selectedEntity.id, { cues: next });
  const rename = (cue, value) => {
    const name = value.trim();
    if (!name || name === cue.name) return;
    const others = cues.filter((c) => c.id !== cue.id);
    save(cues.map((c) => (c.id === cue.id ? { ...c, name: uniqueCueName(others, name) } : c)));
  };

  return (
    <div className="inspector-card">
      <InspectorCardHeader
        icon={<Flag size={13} className="cue-icon" />}
        title={cues.length > 0 ? `Cues (${cues.length})` : 'Cues'}
        isOpen={isOpen}
        onToggle={onToggle}
        actions={(
          <button
            type="button"
            className="card-icon-btn"
            title="Add a cue at the playhead"
            aria-label="Add a cue at the playhead"
            onClick={() => save(withCue(cues, uniqueCueName(cues), localTime, duration))}
          >
            <Plus size={12} />
          </button>
        )}
      />
      {isOpen && (
        <div className="inspector-card-body">
          {cues.length === 0 && missing.length === 0 && (
            <div className="cue-hint">Named moments a script can use. Add one here, then drag its flag on the clip.</div>
          )}
          {cues.map((cue) => (
            <div key={cue.id} className="cue-row">
              <input
                key={cue.name}
                type="text"
                className="cue-name"
                defaultValue={cue.name}
                aria-label="Cue name"
                onBlur={(e) => {
                  rename(cue, e.target.value);
                  if (!e.target.value.trim()) e.target.value = cue.name;
                }}
                onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
              />
              <DragNumber
                label="s"
                value={cue.time}
                step={0.01}
                precision={2}
                min={0}
                max={duration}
                onChange={(v) => save(moveCueById(cues, cue.id, v, duration))}
              />
              <button
                type="button"
                className="card-icon-btn"
                title="Move to the playhead"
                aria-label={`Move ${cue.name} to the playhead`}
                onClick={() => save(moveCueById(cues, cue.id, localTime, duration))}
              >
                <Crosshair size={12} />
              </button>
              <button
                type="button"
                className="card-icon-btn"
                title="Delete this cue"
                aria-label={`Delete ${cue.name}`}
                onClick={() => save(cues.filter((c) => c.id !== cue.id))}
              >
                <Trash2 size={11} />
              </button>
            </div>
          ))}
          {missing.length > 0 && (
            <div className="cue-missing">
              <span className="cue-hint">Used by the script:</span>
              {missing.map((c) => (
                <button
                  key={c.name}
                  type="button"
                  className="unity-btn unity-btn-secondary btn-xs"
                  title={c.time === null ? 'Add at the playhead' : `Add at ${c.time}s (the script's default)`}
                  onClick={() => save(withCue(cues, c.name, c.time ?? localTime, duration))}
                >
                  <Plus size={10} /> {c.name}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
