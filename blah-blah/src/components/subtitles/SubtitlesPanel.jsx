import { memo, useCallback, useMemo, useRef, useState } from 'react';
import {
  Captions,
  Plus,
  Trash2,
  Wand2,
  Loader2,
  Upload,
  Download,
  Clock,
  AlertCircle,
} from 'lucide-react';
import {
  addPhrase,
  createPhrase,
  isSubtitleTrackComponent,
  removePhrase,
  shiftPhrases,
  updatePhrase,
} from '../../engine/subtitleTrack';
import { parseSrt, toSrt } from '../../engine/srt';
import { AutoSubtitleGenerateButton } from '../inspector/AutoSubtitleGenerateButton';
import {
  resolveSyncMediaEntity,
  snapSubtitleComponentToAudio,
} from '../../services/subtitleSync';

function formatSec(sec) {
  const n = Number(sec);
  return Number.isFinite(n) ? String(parseFloat(n.toFixed(6))) : '0';
}

/** One editable phrase row. Memoised: see the row callbacks in SubtitlesPanel. */
const PhraseRow = memo(function PhraseRow({ phrase, isActive, onSeekPhrase, onUpdatePhrase, onRemovePhrase }) {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 6,
        padding: '5px 8px',
        borderRadius: 5,
        border: isActive
          ? '1px solid rgba(56, 189, 248, 0.7)'
          : '1px solid var(--unity-border, rgba(255,255,255,0.08))',
        background: isActive ? 'rgba(56, 189, 248, 0.12)' : 'rgba(15, 23, 42, 0.35)',
      }}
    >
      <button
        type="button"
        className="unity-btn unity-btn-secondary btn-xs"
        style={{ fontSize: 10, padding: '2px 5px', fontFamily: 'monospace', flexShrink: 0 }}
        title="Jump playhead to this phrase"
        onClick={() => onSeekPhrase(phrase)}
      >
        {formatSec(phrase.startTime)}s
      </button>

      <input
        type="number"
        step="0.05"
        min="0"
        className="modal-text-input"
        style={{ width: 58, fontSize: 11, padding: '2px 4px', fontFamily: 'monospace' }}
        value={phrase.startTime}
        onChange={(e) => {
          const val = Math.max(0, Number(e.target.value) || 0);
          onUpdatePhrase(phrase.id, { startTime: val });
        }}
      />
      <span style={{ fontSize: 10, color: 'var(--unity-text-dim)' }}>→</span>
      <input
        type="number"
        step="0.05"
        min="0"
        className="modal-text-input"
        style={{ width: 58, fontSize: 11, padding: '2px 4px', fontFamily: 'monospace' }}
        value={phrase.endTime}
        onChange={(e) => {
          const val = Math.max(0, Number(e.target.value) || 0);
          onUpdatePhrase(phrase.id, { endTime: val });
        }}
      />

      <input
        type="text"
        className="modal-text-input"
        style={{ flex: 1, fontSize: 12, padding: '3px 6px' }}
        value={phrase.text || ''}
        onChange={(e) => onUpdatePhrase(phrase.id, { text: e.target.value })}
      />

      <button
        type="button"
        className="unity-btn unity-btn-secondary btn-xs"
        style={{ padding: '3px 5px', color: '#f87171', flexShrink: 0 }}
        title="Delete phrase"
        onClick={() => onRemovePhrase(phrase.id)}
      >
        <Trash2 size={11} />
      </button>
    </div>
  );
});

export function SubtitlesPanel({
  entities = [],
  selectedEntityId,
  mediaAssets = [],
  currentTime = 0,
  onSelectEntity,
  onUpdateEntity,
  onSeek,
  onOpenPackageManager,
}) {
  const subtitleEntities = useMemo(
    () =>
      (entities || []).filter((entity) =>
        (entity?.components || []).some(isSubtitleTrackComponent)
      ),
    [entities]
  );

  const activeEntity = useMemo(() => {
    const selectedMatch = subtitleEntities.find((e) => e.id === selectedEntityId);
    return selectedMatch || subtitleEntities[0] || null;
  }, [subtitleEntities, selectedEntityId]);

  const subtitleComponent = useMemo(
    () => (activeEntity?.components || []).find(isSubtitleTrackComponent) || null,
    [activeEntity]
  );

  const phrases = useMemo(() => subtitleComponent?.phrases || [], [subtitleComponent]);
  const [customShift, setCustomShift] = useState('0.10');
  const [snapping, setSnapping] = useState(false);
  const [syncMessage, setSyncMessage] = useState(null);
  const [syncError, setSyncError] = useState(null);

  const syncMediaEntity = useMemo(
    () => resolveSyncMediaEntity(activeEntity, entities, mediaAssets),
    [activeEntity, entities, mediaAssets]
  );

  const localTime = activeEntity ? currentTime - (Number(activeEntity.startTime) || 0) : 0;
  const activePhrase = useMemo(
    () =>
      phrases.find(
        (p) => localTime >= (Number(p.startTime) || 0) && localTime < (Number(p.endTime) || 0)
      ) || null,
    [phrases, localTime]
  );

  const commitComponent = (updatedComponent) => {
    if (!activeEntity || !onUpdateEntity) return;
    onUpdateEntity(activeEntity.id, {
      components: activeEntity.components.map((c) =>
        c.type === 'SubtitleTrack' ? updatedComponent : c
      ),
    });
  };

  // Row callbacks read the latest entity/component through a ref, so they keep
  // one identity and the memo'd PhraseRows only re-render when their own
  // phrase (or active state) changes — not on every playback tick, which used
  // to re-render every row of a long subtitle track ~10 times a second.
  const rowContextRef = useRef(null);
  rowContextRef.current = { activeEntity, subtitleComponent, commitComponent, onSeek };
  const handleSeekPhrase = useCallback((phrase) => {
    const { activeEntity: entity, onSeek: seek } = rowContextRef.current;
    seek?.((Number(entity?.startTime) || 0) + (Number(phrase.startTime) || 0));
  }, []);
  const handleUpdatePhrase = useCallback((phraseId, updates) => {
    const { subtitleComponent: component, commitComponent: commit } = rowContextRef.current;
    if (component) commit(updatePhrase(component, phraseId, updates));
  }, []);
  const handleRemovePhrase = useCallback((phraseId) => {
    const { subtitleComponent: component, commitComponent: commit } = rowContextRef.current;
    if (component) commit(removePhrase(component, phraseId));
  }, []);

  const handleShift = (deltaSeconds) => {
    if (!subtitleComponent) return;
    setSyncError(null);
    setSyncMessage(null);
    commitComponent(shiftPhrases(subtitleComponent, deltaSeconds));
  };

  const handleSnapToVoice = async () => {
    if (!subtitleComponent || !syncMediaEntity) return;
    setSnapping(true);
    setSyncError(null);
    setSyncMessage(null);
    try {
      const snapped = await snapSubtitleComponentToAudio({
        mediaEntity: syncMediaEntity,
        mediaAssets,
        phrases,
        windowSeconds: 0.25,
      });
      commitComponent({
        ...subtitleComponent,
        timingMode: 'range',
        phrases: snapped,
      });
      setSyncMessage(`Snapped ${snapped.length} phrase(s) to voice valleys.`);
    } catch (err) {
      setSyncError(err?.message || 'Failed to snap subtitles to audio.');
    } finally {
      setSnapping(false);
    }
  };

  const handleImportSrt = () => {
    if (!subtitleComponent) return;
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.srt,text/plain';
    input.onchange = async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const text = await file.text();
      const parsed = parseSrt(text);
      if (parsed.length === 0) {
        setSyncError('No valid subtitle entries found in that SRT file.');
        return;
      }
      const nextPhrases = parsed.map((p) =>
        createPhrase({ startTime: p.startTime, endTime: p.endTime, text: p.text })
      );
      commitComponent({ ...subtitleComponent, timingMode: 'range', phrases: nextPhrases });
      setSyncMessage(`Imported ${nextPhrases.length} phrase(s) from ${file.name}.`);
    };
    input.click();
  };

  const handleExportSrt = () => {
    if (phrases.length === 0) return;
    const srt = toSrt(phrases);
    const blob = new Blob([srt], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${activeEntity?.name || 'subtitles'}.srt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleAddPhrase = () => {
    if (!subtitleComponent) return;
    const lastEnd = phrases.length > 0 ? Number(phrases[phrases.length - 1].endTime) || 0 : 0;
    const startTime = Math.max(0, Number((localTime > 0 && phrases.length === 0 ? localTime : lastEnd).toFixed(6)));
    const next = addPhrase(
      { ...subtitleComponent, timingMode: 'range' },
      createPhrase({
        startTime,
        endTime: Number((startTime + 2).toFixed(6)),
        text: 'New subtitle',
      })
    );
    commitComponent(next);
  };

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        background: 'var(--unity-bg-panel, #13151f)',
        color: 'var(--unity-text, #e2e8f0)',
        fontSize: 12,
      }}
    >
      {/* Top Bar */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '8px 10px',
          borderBottom: '1px solid var(--unity-border, rgba(255,255,255,0.1))',
          flexWrap: 'wrap',
        }}
      >
        <Captions size={14} style={{ color: '#38bdf8', flexShrink: 0 }} />
        <select
          className="inspector-select"
          style={{ fontSize: 11, padding: '3px 8px', minWidth: 160, flex: '0 1 220px' }}
          value={activeEntity?.id || ''}
          onChange={(e) => onSelectEntity?.(e.target.value)}
          disabled={subtitleEntities.length === 0}
        >
          {subtitleEntities.length === 0 ? (
            <option value="">No SubtitleTrack entities</option>
          ) : (
            subtitleEntities.map((ent) => (
              <option key={ent.id} value={ent.id}>
                {ent.name} ({(ent.components?.find(isSubtitleTrackComponent)?.phrases || []).length})
              </option>
            ))
          )}
        </select>

        {activeEntity && subtitleComponent && (
          <>
            <AutoSubtitleGenerateButton
              component={subtitleComponent}
              selectedEntity={syncMediaEntity || activeEntity}
              commitComponent={commitComponent}
              onOpenPackageManager={onOpenPackageManager}
              mediaAssets={mediaAssets}
            />
            <button
              type="button"
              className="unity-btn unity-btn-secondary btn-xs"
              onClick={handleImportSrt}
              title="Import SRT file"
            >
              <Upload size={11} />
              <span>Import SRT</span>
            </button>
            <button
              type="button"
              className="unity-btn unity-btn-secondary btn-xs"
              onClick={handleExportSrt}
              disabled={phrases.length === 0}
              title="Export SRT file"
            >
              <Download size={11} />
              <span>Export SRT</span>
            </button>
          </>
        )}
      </div>

      {/* Sync & Shift Toolbar */}
      {activeEntity && subtitleComponent && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            padding: '6px 10px',
            borderBottom: '1px solid var(--unity-border, rgba(255,255,255,0.08))',
            background: 'rgba(15, 23, 42, 0.35)',
            flexWrap: 'wrap',
          }}
        >
          <span style={{ fontSize: 10, color: 'var(--unity-text-dim, #94a3b8)', display: 'flex', alignItems: 'center', gap: 4 }}>
            <Clock size={11} />
            Shift all:
          </span>
          {[-0.25, -0.1, 0.1, 0.25].map((delta) => (
            <button
              key={delta}
              type="button"
              className="unity-btn unity-btn-secondary btn-xs"
              style={{ fontSize: 10, padding: '2px 6px' }}
              disabled={phrases.length === 0}
              onClick={() => handleShift(delta)}
            >
              {delta > 0 ? `+${delta}s` : `${delta}s`}
            </button>
          ))}

          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <input
              type="number"
              step="0.05"
              className="modal-text-input"
              style={{ width: 62, fontSize: 10, padding: '2px 5px' }}
              value={customShift}
              onChange={(e) => setCustomShift(e.target.value)}
            />
            <button
              type="button"
              className="unity-btn unity-btn-secondary btn-xs"
              style={{ fontSize: 10, padding: '2px 6px' }}
              disabled={phrases.length === 0}
              onClick={() => handleShift(Number(customShift) || 0)}
            >
              Shift
            </button>
          </div>

          <button
            type="button"
            className="unity-btn unity-btn-secondary btn-xs"
            style={{
              marginLeft: 'auto',
              fontSize: 10,
              padding: '3px 8px',
              color: '#34d399',
              borderColor: 'rgba(52, 211, 153, 0.35)',
            }}
            disabled={snapping || phrases.length < 2 || !syncMediaEntity}
            onClick={handleSnapToVoice}
            title="Snap adjacent subtitle boundaries to voice-energy valleys using FFmpeg"
          >
            {snapping ? <Loader2 size={11} className="animate-spin" /> : <Wand2 size={11} />}
            <span>{snapping ? 'Snapping...' : 'Snap to Voice Valleys'}</span>
          </button>

          <button
            type="button"
            className="unity-btn unity-btn-secondary btn-xs"
            style={{ fontSize: 10, padding: '3px 8px' }}
            onClick={handleAddPhrase}
          >
            <Plus size={11} />
            <span>Add</span>
          </button>
        </div>
      )}

      {(syncMessage || syncError) && (
        <div
          style={{
            padding: '5px 10px',
            fontSize: 11,
            color: syncError ? '#fca5a5' : '#34d399',
            background: syncError ? 'rgba(239, 68, 68, 0.1)' : 'rgba(52, 211, 153, 0.08)',
            borderBottom: '1px solid rgba(255,255,255,0.08)',
            display: 'flex',
            alignItems: 'center',
            gap: 6,
          }}
        >
          {syncError && <AlertCircle size={12} />}
          <span>{syncError || syncMessage}</span>
        </div>
      )}

      {/* Phrase List */}
      <div style={{ flex: 1, overflowY: 'auto', padding: 8, display: 'flex', flexDirection: 'column', gap: 5 }}>
        {!activeEntity && (
          <div style={{ padding: 20, textAlign: 'center', color: 'var(--unity-text-dim, #94a3b8)', fontSize: 12 }}>
            No entity with a <code>SubtitleTrack</code> component in this project yet.
            Add a SubtitleTrack in the Inspector or generate subtitles via CLI/MCP.
          </div>
        )}

        {activeEntity && phrases.length === 0 && (
          <div style={{ padding: 20, textAlign: 'center', color: 'var(--unity-text-dim, #94a3b8)', fontSize: 12 }}>
            No subtitle phrases yet. Click <strong>Auto-generate</strong>, <strong>Import SRT</strong>, or <strong>Add</strong>.
          </div>
        )}

        {phrases.map((phrase, index) => (
          <PhraseRow
            key={phrase.id || index}
            phrase={phrase}
            isActive={activePhrase?.id === phrase.id}
            onSeekPhrase={handleSeekPhrase}
            onUpdatePhrase={handleUpdatePhrase}
            onRemovePhrase={handleRemovePhrase}
          />
        ))}
      </div>
    </div>
  );
}