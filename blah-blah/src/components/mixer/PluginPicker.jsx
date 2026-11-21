import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ChevronRight, FolderPlus, RefreshCw, Search, SlidersHorizontal, X } from 'lucide-react';
import { open } from '@tauri-apps/plugin-dialog';
import {
  addVstScanDir,
  formatScanAge,
  getVstScanDirs,
  isEffectPlugin,
  loadVstScanCache,
  removeVstScanDir,
  scanVstPluginsCached,
  unstableWarning,
} from '../../services/vstScanCache';
import { describeVstSupport, inspectVstSupport } from '../../services/vstDiagnostics';

/**
 * Effect picker. Instruments are kept in a folded, greyed section with an
 * explicit warning instead of being hidden (so a missing Plugin is never
 * mistaken for an unsupported one). A Plugin that crashed while scanning is
 * marked but can still be picked.
 */
export function PluginPicker({ onPick, onClose, style }) {
  const [cache, setCache] = useState(() => loadVstScanCache());
  const [dirs, setDirs] = useState(() => getVstScanDirs());
  const [support, setSupport] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [query, setQuery] = useState('');

  const refresh = useCallback(async (force = false) => {
    setLoading(true);
    setError(null);
    try {
      const status = await inspectVstSupport({ enabled: true });
      setSupport(status);
      if (!status.supported) {
        setCache(loadVstScanCache());
        return;
      }
      const next = await scanVstPluginsCached({ force, onProgress: () => {} });
      setCache(next);
      setDirs(getVstScanDirs());
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const status = await inspectVstSupport({ enabled: true });
      if (cancelled) return;
      setSupport(status);
      if (!status.supported) return;
      const cached = loadVstScanCache();
      setCache(cached);
      if (!cached.scannedAt) await refresh(false);
    })();
    return () => { cancelled = true; };
  }, [refresh]);

  const handleAddFolder = useCallback(async () => {
    try {
      const selected = await open({ directory: true, multiple: false, title: 'Add VST3 plugin folder' });
      if (typeof selected !== 'string' || !selected) return;
      addVstScanDir(selected);
      setDirs(getVstScanDirs());
      await refresh(true);
    } catch (err) {
      setError(err?.message || String(err));
    }
  }, [refresh]);

  const handleRemoveFolder = useCallback((dir) => {
    removeVstScanDir(dir);
    setDirs(getVstScanDirs());
  }, []);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return (cache.plugins || []).filter((plugin) => {
      if (!needle) return true;
      return `${plugin.name || ''} ${plugin.vendor || ''} ${plugin.path || ''}`.toLowerCase().includes(needle);
    });
  }, [cache.plugins, query]);

  const effects = useMemo(() => filtered.filter(isEffectPlugin), [filtered]);
  const instruments = useMemo(() => filtered.filter((plugin) => !isEffectPlugin(plugin)), [filtered]);
  const skipped = cache.failed || [];
  const scanned = cache.scannedAt > 0;

  const renderItem = (plugin, { disabled }) => {
    const warning = unstableWarning(cache, plugin.path);
    return (
      <button
        key={`${plugin.path}-${plugin.classId}`}
        type="button"
        className={`fx-picker-item ${disabled ? 'is-disabled' : ''}`}
        disabled={disabled}
        onClick={() => onPick(plugin)}
        title={
          disabled
            ? 'Instrument plugins are not supported yet.'
            : plugin.path
        }
      >
        <span className="fx-picker-name">{plugin.name || 'VST3 plugin'}</span>
        <span className="fx-picker-meta">
          {plugin.vendor || 'Unknown vendor'}
          {plugin.category && plugin.category !== 'effect' ? ` · ${plugin.category}` : ''}
          {warning && (
            <span className="fx-picker-unstable" title={warning.reason}>
              <AlertTriangle size={9} /> crashed last time
            </span>
          )}
        </span>
      </button>
    );
  };

  return (
    <>
      <div className="fx-picker-backdrop" onMouseDown={onClose} />
      <div className="fx-picker" style={style} onMouseDown={(event) => event.stopPropagation()}>
        <div className="fx-picker-head">
          <span><SlidersHorizontal size={12} /> VST3 Effects</span>
          <button type="button" className="fx-icon-btn" onClick={onClose} title="Close picker"><X size={12} /></button>
        </div>

        <div className="fx-picker-toolbar">
          <div className="fx-picker-search">
            <Search size={12} />
            <input
              autoFocus
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search plugins"
            />
          </div>
          <button type="button" className="fx-icon-btn" onClick={() => refresh(true)} disabled={loading} title="Rescan plugins">
            <RefreshCw size={12} className={loading ? 'fx-spin' : ''} />
          </button>
          <button type="button" className="fx-icon-btn" onClick={handleAddFolder} disabled={loading} title="Add plugin folder">
            <FolderPlus size={12} />
          </button>
        </div>

        {!support?.supported && (
          <div className="fx-picker-note warning">{describeVstSupport(support)}</div>
        )}
        {error && <div className="fx-picker-note error">{error}</div>}

        {dirs.length > 0 && (
          <div className="fx-picker-dirs">
            {dirs.map((dir) => (
              <span key={dir} className="fx-dir-chip" title={dir}>
                {dir}
                <button type="button" onClick={() => handleRemoveFolder(dir)} title="Remove folder"><X size={9} /></button>
              </span>
            ))}
          </div>
        )}

        <div className="fx-picker-list">
          {loading && filtered.length === 0 && <div className="fx-picker-empty">Scanning plugin folders...</div>}
          {/* Only claim nothing was found once a scan has actually completed. */}
          {!loading && scanned && (cache.plugins?.length || 0) === 0 && support?.supported && (
            <div className="fx-picker-empty">
              No effects found. Add a folder or rescan.
              {skipped.length > 0 && ` ${skipped.length} plugin${skipped.length === 1 ? '' : 's'} skipped — see Settings > Audio > Plugins.`}
            </div>
          )}
          {effects.map((plugin) => renderItem(plugin, { disabled: false }))}

          {instruments.length > 0 && (
            <details className="fx-picker-instruments">
              <summary>
                <ChevronRight size={10} />
                Instruments ({instruments.length}) — not supported yet
              </summary>
              <div className="fx-picker-warning">
                <AlertTriangle size={10} />
                Instrument and MIDI plugins are listed so you know the scan found them, but they cannot become Inserts in this release.
              </div>
              {instruments.map((plugin) => renderItem(plugin, { disabled: true }))}
            </details>
          )}

          {skipped.length > 0 && (
            <details className="fx-picker-skipped">
              <summary>
                <ChevronRight size={10} />
                Skipped ({skipped.length}) — see Settings for why
              </summary>
              {skipped.map((failure) => (
                <div key={failure.path} className="fx-picker-skipped-item" title={failure.path}>
                  <span className="fx-picker-skipped-path">{failure.path}</span>
                  <span className="fx-picker-skipped-reason">{failure.reason}</span>
                </div>
              ))}
            </details>
          )}
        </div>

        <div className="fx-picker-foot">
          <span>{formatScanAge(cache.scannedAt)} · {effects.length} effect{effects.length === 1 ? '' : 's'}</span>
          <span>Instruments / MIDI are disabled in this release.</span>
        </div>
      </div>
    </>
  );
}
