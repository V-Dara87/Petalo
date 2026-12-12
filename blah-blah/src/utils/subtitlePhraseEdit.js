/**
 * subtitlePhraseEdit — pure helpers for editing the phrases of a SubtitleTrack
 * component directly on the timeline (no React, no DOM, unit-testable).
 *
 * TIME BASE. A phrase's startTime/endTime (and its words' start/end) are
 * entity-LOCAL seconds: 0 is the start of the subtitle clip, NOT the start of
 * the project. The clip's timeline position is added only when drawing.
 *
 * EVERY edit here returns a NEW component (or null when nothing would
 * change) and switches the track to `timingMode: 'range'`. In the default
 * 'duration' mode the Inspector re-chains all phrases back-to-back from the
 * first one on every edit (recalculateSequentialPhrases), which would silently
 * erase any gap or overlap the author just created by dragging.
 *
 * RIPPLE. Moving a phrase, or trimming its RIGHT edge, shifts every later
 * phrase by the same amount when `ripple` is true, so the gaps between them
 * survive. Trimming the LEFT edge only changes that phrase (its end stays put,
 * so nothing behind it has a reason to move).
 */

export const MIN_PHRASE_SECONDS = 0.1;
const EPS = 1e-6;

const round = (n) => Number(Number(n).toFixed(6));

/** The clip's SubtitleTrack component, or null. */
export function getSubtitleTrack(clip) {
  return clip?.components?.find((c) => c?.type === 'SubtitleTrack') || null;
}

/** Replace the SubtitleTrack component inside a components array. */
export function replaceSubtitleTrack(components, nextTrack) {
  return (components || []).map((c) => (c?.type === 'SubtitleTrack' ? nextTrack : c));
}

function sortedPhrases(component) {
  const list = component?.phrases || [];
  // Already in order (the normal case): no copy, no sort. This runs on every
  // drag frame.
  let ordered = true;
  for (let i = 1; i < list.length; i++) {
    if (list[i].startTime < list[i - 1].startTime) { ordered = false; break; }
  }
  return ordered ? list : [...list].sort((a, b) => a.startTime - b.startTime);
}

function withTiming(phrase, startTime, endTime, wordDelta = 0) {
  const next = { ...phrase, startTime: round(startTime), endTime: round(endTime) };
  // Keep an existing `duration` in step, otherwise flipping the track back to
  // 'duration' mode later would re-chain the phrase with a stale length.
  if (Number.isFinite(phrase.duration)) next.duration = round(endTime - startTime);
  if (wordDelta && Array.isArray(phrase.words)) {
    next.words = phrase.words.map((w) => ({
      ...w,
      start: round(w.start + wordDelta),
      end: round(w.end + wordDelta),
    }));
  }
  return next;
}

function finish(component, phrases, changed) {
  if (!changed) return null;
  return { ...component, timingMode: 'range', phrases };
}

/**
 * (`words: false` skips shifting word timings: drag-preview frames only need the
 * block positions; the final commit passes true.)
 *
 * Move one phrase so it starts at `newStart` (entity-local seconds).
 *
 * ripple=true : every later phrase moves by the same delta. The delta is
 *               clamped so the moved phrase never overlaps the previous one,
 *               and so the last phrase never runs past the clip.
 * ripple=false: only this phrase moves, anywhere inside the clip. It may pass
 *               or overlap its neighbours; the list is re-sorted by start.
 */
export function movePhrase(component, phraseId, newStart, { ripple = true, clipDuration = Infinity, words = true } = {}) {
  const phrases = sortedPhrases(component);
  const i = phrases.findIndex((p) => p.id === phraseId);
  if (i === -1 || !Number.isFinite(newStart)) return null;

  const cur = phrases[i];
  const prevEnd = i > 0 ? phrases[i - 1].endTime : 0;
  const lastIndex = ripple ? phrases.length - 1 : i;
  const limit = Number.isFinite(clipDuration) ? clipDuration : Infinity;

  // Ripple never passes the previous phrase. min(0, ...) keeps an already
  // overlapping phrase from jumping forward as soon as it is dragged.
  const lower = ripple ? Math.min(0, prevEnd - cur.startTime) : -cur.startTime;
  let upper = limit - (ripple ? phrases[lastIndex].endTime : cur.endTime);
  // An already-overflowing tail must not make the delta range empty.
  if (upper < lower) upper = lower;

  const delta = Math.min(upper, Math.max(lower, newStart - cur.startTime));
  if (Math.abs(delta) < EPS) return null;

  const out = phrases.map((p, idx) => {
    if (idx < i || idx > lastIndex) return p;
    return withTiming(p, p.startTime + delta, p.endTime + delta, words ? delta : 0);
  });
  if (!ripple) out.sort((a, b) => a.startTime - b.startTime);
  return finish(component, out, true);
}

/**
 * Trim one edge of a phrase to `newTime` (entity-local seconds).
 * edge 'left'  : start moves, end stays. Clamped to the previous phrase's end.
 * edge 'right' : end moves. ripple=true shifts later phrases by the same
 *                delta; ripple=false clamps to the next phrase's start.
 */
export function resizePhrase(component, phraseId, edge, newTime, { ripple = true, clipDuration = Infinity, words = true } = {}) {
  const phrases = sortedPhrases(component);
  const i = phrases.findIndex((p) => p.id === phraseId);
  if (i === -1 || !Number.isFinite(newTime)) return null;

  const cur = phrases[i];
  const limit = Number.isFinite(clipDuration) ? clipDuration : Infinity;

  if (edge === 'left') {
    const lower = i > 0 ? Math.min(phrases[i - 1].endTime, cur.startTime) : 0;
    const start = Math.min(cur.endTime - MIN_PHRASE_SECONDS, Math.max(lower, newTime));
    if (Math.abs(start - cur.startTime) < EPS) return null;
    const out = phrases.map((p, idx) => (idx === i ? withTiming(p, start, cur.endTime) : p));
    return finish(component, out, true);
  }

  let end = Math.max(cur.startTime + MIN_PHRASE_SECONDS, newTime);
  if (ripple) {
    const tailEnd = phrases[phrases.length - 1].endTime;
    // Never push the tail past the clip; growing is capped, shrinking is not.
    const maxDelta = Math.max(0, limit - tailEnd);
    end = Math.min(end, cur.endTime + maxDelta);
  } else {
    const nextStart = i < phrases.length - 1 ? phrases[i + 1].startTime : limit;
    end = Math.min(end, Math.max(nextStart, cur.endTime, cur.startTime + MIN_PHRASE_SECONDS));
  }
  const delta = end - cur.endTime;
  if (Math.abs(delta) < EPS) return null;

  const out = phrases.map((p, idx) => {
    if (idx === i) return withTiming(p, cur.startTime, end);
    if (ripple && idx > i) return withTiming(p, p.startTime + delta, p.endTime + delta, words ? delta : 0);
    return p;
  });
  return finish(component, out, true);
}

/**
 * Split a SubtitleTrack at `splitLocal` (entity-local seconds) into the
 * component for the first half and the component for the second half.
 *
 * - Phrases ending at or before the split stay in the first half.
 * - Phrases starting at or after it move to the second half, re-based so the
 *   second clip's local time 0 is the split point.
 * - A phrase that straddles the split is kept on BOTH sides (clamped to each
 *   side, words divided by time) so the text keeps showing across the cut, the
 *   same way the speech does. Slivers shorter than MIN_PHRASE_SECONDS are
 *   dropped.
 *
 * This is what handleSplitEntity must use: it used to copy the whole phrase
 * list, un-shifted, into both halves, so the second half replayed the
 * subtitles from the beginning.
 */
export function splitSubtitleTrack(component, splitLocal) {
  const phrases = sortedPhrases(component);
  const left = [];
  const right = [];

  const shifted = (p, by) => {
    const next = { ...p, startTime: round(p.startTime + by), endTime: round(p.endTime + by) };
    if (Number.isFinite(p.duration)) next.duration = round(next.endTime - next.startTime);
    if (Array.isArray(p.words)) {
      next.words = p.words.map((w) => ({ ...w, start: round(w.start + by), end: round(w.end + by) }));
    }
    return next;
  };

  for (const p of phrases) {
    if (p.endTime <= splitLocal + EPS) {
      left.push(p);
    } else if (p.startTime >= splitLocal - EPS) {
      right.push(shifted(p, -splitLocal));
    } else {
      // Straddles the split point.
      if (splitLocal - p.startTime >= MIN_PHRASE_SECONDS) {
        const l = { ...p, endTime: round(splitLocal) };
        if (Number.isFinite(p.duration)) l.duration = round(l.endTime - l.startTime);
        if (Array.isArray(p.words)) {
          l.words = p.words
            .filter((w) => (w.start + w.end) / 2 < splitLocal)
            .map((w) => ({ ...w, end: round(Math.min(w.end, splitLocal)) }));
        }
        left.push(l);
      }
      if (p.endTime - splitLocal >= MIN_PHRASE_SECONDS) {
        const r = shifted({ ...p, id: `${p.id}-r`, startTime: splitLocal }, -splitLocal);
        if (Array.isArray(p.words)) {
          r.words = p.words
            .filter((w) => (w.start + w.end) / 2 >= splitLocal)
            .map((w) => ({
              ...w,
              start: round(Math.max(w.start, splitLocal) - splitLocal),
              end: round(w.end - splitLocal),
            }));
        }
        right.push(r);
      }
    }
  }

  return [{ ...component, phrases: left }, { ...component, phrases: right }];
}