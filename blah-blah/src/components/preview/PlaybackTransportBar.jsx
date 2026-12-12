import {
  Play,
  Pause,
  SkipBack,
  SkipForward,
  ChevronLeft,
  ChevronRight,
  Repeat,
  Maximize,
  Crop,
  Expand,
  Camera,
  Box,
} from 'lucide-react';
import { memo, useMemo, useRef } from 'react';
import { formatSimpleTime } from '../../utils/timeFormat';
import { useThrottledCurrentTime } from '../../hooks/PlaybackContext';
import './playback-transport-bar.css';
 
/**
 * Bottom playback transport bar — play/pause, step, loop, timecode, the
 * Normal/Extended preview-mode toggle, and fullscreen. Pulled out of
 * EntityRenderer.jsx's JSX return, where this was the trailing
 * `.preview-transport-bar` block.
 *
 * EntityRenderer re-renders this on every playback frame (currentTime and
 * fresh callback identities), but the bar only needs to change when its state
 * props do. So the callbacks go through a ref with one stable identity, the
 * icon-heavy view below is memoised, and the running time is its own small
 * subscriber (LiveTime).
 */
export function PlaybackTransportBar(props) {
  const latest = useRef(props);
  latest.current = props;
  const actions = useMemo(() => ({
    seek: (t) => latest.current.onSeek?.(t),
    seekBy: (dt) => latest.current.onSeek?.((Number(latest.current.currentTime) || 0) + dt),
    togglePlay: () => latest.current.onTogglePlay?.(),
    toggleLoop: () => latest.current.onToggleLoop?.(),
    setPreviewMode: (fn) => latest.current.setPreviewMode?.(fn),
    toggleFullscreen: () => latest.current.toggleFullscreen?.(),
    exportFrame: () => latest.current.onExportFrame?.(),
  }), []);
  return (
    <TransportBarView
      totalDuration={props.totalDuration}
      isPlaying={props.isPlaying}
      isLooping={props.isLooping}
      previewMode={props.previewMode}
      canExportFrame={Boolean(props.onExportFrame)}
      actions={actions}
    />
  );
}

/** The running time display: re-renders alone, at most 30 times a second. */
function LiveTime() {
  const currentTime = useThrottledCurrentTime(30);
  return <span className="current-time">{formatSimpleTime(currentTime)}</span>;
}

const TransportBarView = memo(function TransportBarView({
  totalDuration,
  isPlaying,
  isLooping,
  previewMode,
  canExportFrame,
  actions,
}) {
  return (
    <div className="preview-transport-bar">
      <div className="transport-btns">
        <button className="ctrl-icon-btn" title="Jump to Start (0s)" onClick={() => actions.seek(0)}>
          <SkipBack size={15} />
        </button>
        <button className="ctrl-icon-btn" title="Step Back 1s" onClick={() => actions.seekBy(-1)}>
          <ChevronLeft size={15} />
        </button>
        <button
          className={`play-btn-circle ${isPlaying ? 'playing' : ''}`}
          title="Play / Pause (Space)"
          onClick={actions.togglePlay}
        >
          {isPlaying ? <Pause size={18} /> : <Play size={18} className="ml-px" />}
        </button>
        <button className="ctrl-icon-btn" title="Step Forward 1s" onClick={() => actions.seekBy(1)}>
          <ChevronRight size={15} />
        </button>
        <button className="ctrl-icon-btn" title="Jump to End" onClick={() => actions.seek(totalDuration)}>
          <SkipForward size={15} />
        </button>
        <button
          className={`ctrl-icon-btn ${isLooping ? 'active' : ''}`}
          title="Toggle Loop"
          onClick={actions.toggleLoop}
        >
          <Repeat size={14} />
        </button>
      </div>
 
      <div className="transport-timecode">
        <LiveTime />
        <span className="dur-time">/ {formatSimpleTime(totalDuration)}</span>
      </div>
 
      <div className="transport-options">
        {canExportFrame && (
          <button
            className="ctrl-icon-btn"
            title="Snapshot Current Frame as PNG (Actual Screen)"
            onClick={actions.exportFrame}
          >
            <Camera size={15} />
          </button>
        )}
        <button
          className={`ctrl-icon-btn ${previewMode === 'scene3d' ? 'active' : ''}`}
          title={
            previewMode === 'scene3d'
              ? '3D Scene View active: Click to return to Camera Preview'
              : '3D Scene View: Inspect 3D space, camera frustum, ground grid, and orbit freely'
          }
          onClick={() => actions.setPreviewMode((m) => (m === 'scene3d' ? 'normal' : 'scene3d'))}
        >
          <Box size={15} />
        </button>
        <button
          className={`ctrl-icon-btn ${previewMode === 'extended' ? 'active' : ''}`}
          title={
            previewMode === 'extended'
              ? 'Extended Preview: content outside the frame stays visible. Scroll to zoom, hold Right-mouse to pan. Click for Normal (clips to frame).'
              : 'Normal Preview: clips to frame, like export. Click for Extended (shows content outside the frame, with pan/zoom).'
          }
          onClick={() => actions.setPreviewMode((m) => (m === 'extended' ? 'normal' : 'extended'))}
        >
          {previewMode === 'extended' ? <Expand size={15} /> : <Crop size={15} />}
        </button>
        <button className="ctrl-icon-btn" title="Fullscreen" onClick={actions.toggleFullscreen}>
          <Maximize size={15} />
        </button>
      </div>
    </div>
  );
});
