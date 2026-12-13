import { createContext, useCallback, useContext, useMemo, useState } from 'react';
import { DEFAULT_PIXELS_PER_SECOND } from '../types';

/**
 * TimelineViewContext — the HOT timeline view state, split out of
 * EditorContext on purpose.
 *
 * pixelsPerSecond changes on every wheel-zoom frame. It used to live in
 * App's state, and App's <EditorContext.Provider value={{ ... }}> is a fresh
 * object literal on every render — so each zoom tick re-created the value
 * and re-rendered EVERY useEditorContext() consumer (Inspector, Project,
 * Preview, Dopesheet, ...), which is what made zoom feel laggy.
 *
 * Keeping the zoom state in this small provider means App does not re-render
 * on zoom at all, so the big EditorContext value keeps its identity and only
 * the components that actually read zoom state (the timeline itself and the
 * header's zoom readout) re-render.
 *
 * Keep this context small: anything added here re-renders its consumers on
 * every change, so only genuinely hot, timeline-scoped state belongs.
 */

export const MIN_PIXELS_PER_SECOND = 4;
/** Deep enough to place cuts on single words and frames of a voice-over. */
export const MAX_PIXELS_PER_SECOND = 2000;
/**
 * Factor used by the toolbar zoom buttons and the keyboard zoom shortcuts.
 * Multiplicative, so one click is the same visual step at every zoom level
 * (a fixed px/s step was huge when zoomed out and invisible when zoomed in).
 */
export const ZOOM_FACTOR = 1.25;
/**
 * Widest the timeline content may get. Chromium (WebView2) stops laying out
 * elements past ~33.5M px; staying well under it keeps native scrolling sane
 * on very long projects, where it lowers the effective max zoom.
 */
export const MAX_TIMELINE_WIDTH_PX = 16_000_000;

/** Clamp a zoom level to the allowed range for a project of this length. */
export function clampPixelsPerSecond(pps, totalDuration = 0) {
  const widthCap = totalDuration > 0 ? MAX_TIMELINE_WIDTH_PX / totalDuration : Infinity;
  const max = Math.max(MIN_PIXELS_PER_SECOND, Math.min(MAX_PIXELS_PER_SECOND, widthCap));
  return Math.max(MIN_PIXELS_PER_SECOND, Math.min(max, pps));
}

const TimelineViewContext = createContext(null);

export function TimelineViewProvider({ children }) {
  const [pixelsPerSecond, setPixelsPerSecond] = useState(DEFAULT_PIXELS_PER_SECOND);

  const zoomIn = useCallback(() => {
    setPixelsPerSecond((prev) => clampPixelsPerSecond(prev * ZOOM_FACTOR));
  }, []);

  const zoomOut = useCallback(() => {
    setPixelsPerSecond((prev) => clampPixelsPerSecond(prev / ZOOM_FACTOR));
  }, []);

  const value = useMemo(
    () => ({ pixelsPerSecond, setPixelsPerSecond, zoomIn, zoomOut }),
    [pixelsPerSecond, zoomIn, zoomOut]
  );

  return (
    <TimelineViewContext.Provider value={value}>
      {children}
    </TimelineViewContext.Provider>
  );
}

export function useTimelineView() {
  const ctx = useContext(TimelineViewContext);
  if (!ctx) {
    throw new Error('useTimelineView must be used inside <TimelineViewProvider>');
  }
  return ctx;
}
