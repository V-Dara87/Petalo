import { useEffect, useRef, useState } from 'react';
import { cancelMotionTrack, setPickedBox, useMotionTrack } from '../../hooks/motionTrackStore';
import './motion-track-overlay.css';

const MIN_SIDE = 12; // project pixels

/**
 * Draw the box to track, on the preview. A child of the frame-sized entities
 * layer, so it is in project pixels like the clips. Preview only: export never
 * draws it.
 */
export function MotionTrackOverlay({ width, height, currentTime }) {
  const track = useMotionTrack();
  const [draft, setDraft] = useState(null);
  const startRef = useRef(null);
  const picking = track.phase === 'picking';

  useEffect(() => {
    if (!picking) return undefined;
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      cancelMotionTrack();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [picking]);

  const pointAt = (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    const unit = (v) => Math.min(1, Math.max(0, v));
    return { x: unit((e.clientX - r.left) / r.width) * width, y: unit((e.clientY - r.top) / r.height) * height };
  };
  const boxTo = (p) => {
    const s = startRef.current;
    return { x: Math.min(s.x, p.x), y: Math.min(s.y, p.y), w: Math.abs(p.x - s.x), h: Math.abs(p.y - s.y) };
  };

  // Once drawn, the box stays visible while the playhead is on its frame.
  const box = picking ? draft : (track.phase !== 'idle' && Math.abs(currentTime - track.time) < 0.02 ? track.box : null);
  if (!picking && !box) return null;
  return (
    <div
      className={`motion-track-overlay${picking ? ' is-picking' : ''}`}
      style={{ width: `${width}px`, height: `${height}px` }}
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => {
        if (!picking || e.button !== 0) return;
        e.stopPropagation();
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        startRef.current = pointAt(e);
        setDraft(boxTo(startRef.current));
      }}
      onPointerMove={(e) => { if (startRef.current) setDraft(boxTo(pointAt(e))); }}
      onPointerUp={(e) => {
        if (!startRef.current) return;
        const done = boxTo(pointAt(e));
        startRef.current = null;
        setDraft(null);
        if (done.w >= MIN_SIDE && done.h >= MIN_SIDE) setPickedBox(done, currentTime, { width, height });
      }}
      onPointerCancel={() => { startRef.current = null; setDraft(null); }}
    >
      {box && <div className="motion-track-box" style={{ left: box.x, top: box.y, width: box.w, height: box.h }} />}
    </div>
  );
}
