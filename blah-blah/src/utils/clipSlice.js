/**
 * Cutting a clip: the one place that knows what has to move when a clip's
 * start changes or a piece is taken out of it.
 *
 * Everything inside a clip is stored relative to the clip's start (keyframes,
 * Cues, subtitle phrases) or to its media file (`mediaOffset`). Split, trim to
 * playhead, edge trim and silence cutting all have to re-base the same things,
 * so they all go through here. Everything is pure.
 */
import { computeTrimmedOffset } from './mediaOffset.js';
import { splitSubtitleTrack } from './subtitlePhraseEdit.js';
import { cropCues, shiftCues } from '../engine/cues.js';

const EPS = 1e-6;
const isMedia = (c) => c.type === 'VideoRenderer' || c.type === 'AudioSource';
const clone = (value) => JSON.parse(JSON.stringify(value));
const transformSpeed = (entity) => entity?.components?.find((c) => c.type === 'Transform')?.speed;

/**
 * Source seconds played per timeline second: the component's own speed times
 * the clip speed (Transform.speed, else the parent's), as playback does it.
 */
export function mediaRate(component, entity, parent = null) {
  return (Number(component?.speed) || 1) * (Number(transformSpeed(entity) ?? transformSpeed(parent)) || 1);
}

/**
 * Keyframes after the clip's start moved by `delta` seconds. Keyframes before
 * the new start keep a negative time: the motion between them and the next one
 * still has to look the same.
 */
export function shiftKeyframes(keyframes, delta, { freshIds = false } = {}) {
  if (!keyframes) return keyframes;
  if (!delta && !freshIds) return keyframes;
  const next = {};
  for (const [trackKey, fields] of Object.entries(keyframes)) {
    next[trackKey] = {};
    for (const [field, list] of Object.entries(fields || {})) {
      next[trackKey][field] = (list || []).map((k) => ({
        ...k,
        ...(freshIds ? { id: `kf-${trackKey}-${field}-${crypto.randomUUID().slice(0, 12)}` } : {}),
        time: k.time - delta,
      }));
    }
  }
  return next;
}

/** How far the start can move left before the media would start before its file. */
export function maxExtendLeft(entity, parent = null) {
  const limits = (entity?.components || [])
    .filter(isMedia)
    .map((c) => (Number(c.mediaOffset) || 0) / mediaRate(c, entity, parent));
  return limits.length > 0 ? Math.min(...limits) : Infinity;
}

/**
 * The fields to change when the clip's START moves by `delta` timeline seconds
 * (positive = cut off the beginning) while its content stays where it is.
 */
export function moveClipStart(entity, delta, parent = null) {
  const components = (entity.components || []).map((c) => {
    if (isMedia(c)) {
      return { ...c, mediaOffset: computeTrimmedOffset(c.mediaOffset || 0, delta, mediaRate(c, entity, parent)) };
    }
    if (c.type === 'SubtitleTrack' && delta) return splitSubtitleTrack(c, delta)[1];
    return c;
  });
  return {
    components,
    ...(entity.cues ? { cues: shiftCues(entity.cues, delta) } : {}),
    ...(entity.keyframes ? { keyframes: shiftKeyframes(entity.keyframes, delta) } : {}),
  };
}

/**
 * The fields of the piece [from, from + duration) of a clip (seconds from the
 * clip's start). `isFirst` / `isLast` say whether the piece keeps the clip's
 * own beginning / end: fades and transitions belong there, not on the cuts.
 */
export function sliceClip(entity, from, duration, { parent = null, isFirst = from <= EPS, isLast = false } = {}) {
  const moved = moveClipStart(entity, from, parent);
  const components = moved.components.map((source) => {
    let c = isFirst ? source : clone(source);
    if (c.type === 'SubtitleTrack') c = splitSubtitleTrack(c, duration)[0];
    if (!isFirst && c.fadeIn) c = { ...c, fadeIn: 0 };
    if (!isLast && c.fadeOut) c = { ...c, fadeOut: 0 };
    if (!isFirst && c.transitionIn?.enabled) c = { ...c, transitionIn: { ...c.transitionIn, enabled: false } };
    if (!isLast && c.transitionOut?.enabled) c = { ...c, transitionOut: { ...c.transitionOut, enabled: false } };
    return c;
  });
  let cues = null;
  if (entity.cues) {
    cues = isFirst && from <= EPS
      ? entity.cues.filter((c) => c.time < duration)
      : cropCues(entity.cues, from, duration);
  }
  return {
    duration,
    components,
    ...(cues ? { cues } : {}),
    ...(entity.keyframes ? { keyframes: shiftKeyframes(entity.keyframes, from, { freshIds: !isFirst }) } : {}),
  };
}

/** Split one clip `at` seconds from its start: the fields of both halves. */
export function splitClip(entity, at, parent = null) {
  return [
    sliceClip(entity, 0, at, { parent, isFirst: true, isLast: false }),
    sliceClip(entity, at, entity.duration - at, { parent, isFirst: false, isLast: true }),
  ];
}

const newClipId = () => `go-${crypto.randomUUID()}`;
const pieceName = (name, index) => (index === 0 ? name : `${name}_${String(index + 1).padStart(3, '0')}`);

/**
 * Keep only `segments` ({ start, duration } in seconds from the clip's start)
 * of a clip and its children, closing the gaps when `ripple` is on. Children
 * are cut where the parent is cut and otherwise keep their own timing. Returns
 * a new entities array.
 */
export function cutClipToSegments(entities, clipId, segments, { ripple = true } = {}) {
  const primary = entities.find((e) => e.id === clipId);
  if (!primary) return entities;
  const children = entities.filter((e) => e.parentId === primary.id);
  const parentOfPrimary = entities.find((e) => e.id === primary.parentId) || null;
  const group = [primary, ...children];
  const groupIds = new Set(group.map((e) => e.id));
  const trackIds = new Set(group.map((e) => e.trackId));
  const start = primary.startTime;
  const end = start + primary.duration;
  const kept = Array.isArray(segments) ? segments : [];
  const keptTotal = kept.reduce((sum, s) => sum + s.duration, 0);
  const removed = Math.max(0, primary.duration - keptTotal);

  const pieces = [];
  const pieceCount = new Map(); // source clip id -> pieces made so far
  const addPiece = (source, from, duration, at, parentId, parent) => {
    const index = pieceCount.get(source.id) || 0;
    pieceCount.set(source.id, index + 1);
    const id = index === 0 ? source.id : newClipId();
    pieces.push({
      ...source,
      ...sliceClip(source, from, duration, {
        parent,
        isFirst: from <= EPS,
        isLast: from + duration >= source.duration - EPS,
      }),
      id,
      parentId,
      name: pieceName(source.name, index),
      startTime: at,
    });
    return id;
  };

  let cursor = 0;
  for (const segment of kept) {
    const at = ripple ? start + cursor : start + segment.start;
    cursor += segment.duration;
    const id = addPiece(primary, segment.start, segment.duration, at, primary.parentId ?? null, parentOfPrimary);
    for (const child of children) {
      const childStart = child.startTime - start; // relative to the parent
      const from = Math.max(segment.start, childStart);
      const to = Math.min(segment.start + segment.duration, childStart + child.duration);
      if (to - from <= 0.001) continue;
      addPiece(child, from - childStart, to - from, at + (from - segment.start), id, primary);
    }
  }

  const firstPieces = new Map(pieces.filter((p) => groupIds.has(p.id)).map((p) => [p.id, p]));
  const others = pieces.filter((p) => !groupIds.has(p.id));
  const next = [];
  for (const e of entities) {
    if (groupIds.has(e.id)) {
      if (firstPieces.has(e.id)) next.push(firstPieces.get(e.id));
    } else if (ripple && removed > 0 && trackIds.has(e.trackId) && e.startTime >= end - 0.05) {
      next.push({ ...e, startTime: Math.max(start + keptTotal, e.startTime - removed) });
    } else {
      next.push(e);
    }
  }
  return next.concat(others);
}
