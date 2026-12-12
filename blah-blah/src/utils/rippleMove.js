/**
 * Ripple move (Alt + drag a clip): the dragged clip takes every later clip on
 * its track with it. Pure helpers, no React / DOM.
 */
import { isTransitionClipLike } from './timelineLayout.js';

const EPS = 1e-6;

/** Ids of the clips on `clip`'s track that must move together with it. */
export function rippleClipIds(clips, clip) {
  return clips
    .filter((c) => {
      if (c.trackId !== clip.trackId) return false;
      if (c.id === clip.id) return true;
      // A transition is judged by its centre (the cut it sits on): the one on
      // the dragged clip's LEFT cut stays with the clip before it.
      if (isTransitionClipLike(c)) return c.startTime + c.duration / 2 > clip.startTime + EPS;
      return c.startTime >= clip.startTime - EPS;
    })
    .map((c) => c.id);
}

/**
 * Most negative time delta (<= 0) a ripple drag may apply, so the moved clips
 * never slide over the clip in front of them.
 */
export function rippleMinDelta(clips, clip, moveIds) {
  let prevEnd = 0;
  for (const c of clips) {
    if (c.trackId !== clip.trackId || moveIds.has(c.id) || isTransitionClipLike(c)) continue;
    if (c.startTime < clip.startTime) prevEnd = Math.max(prevEnd, c.startTime + c.duration);
  }
  return Math.min(0, prevEnd - clip.startTime);
}