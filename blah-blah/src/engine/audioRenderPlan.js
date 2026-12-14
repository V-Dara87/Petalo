/**
 * Render Plan: what the audio of a timeline range is made of.
 *
 * WHY THIS EXISTS
 * Audio samples must not travel through the webview: a five-minute track is
 * ~113 MB of float audio, and moving that over Tauri IPC stalled or killed
 * WebView2 (ADR 0006). So the rules that decide WHAT is heard (audible
 * windows, linked clips, transitions, track volume, speed, trims) stay here
 * in JS, and their result is a small JSON plan. Two renderers consume it:
 *
 *   - mixdownAudio (exportRunner.js): Web Audio, used by export.
 *   - render_track_audio (Rust, petalo-audio): used by the Wet Bounce.
 *
 * Both must schedule exactly what the plan says, so they sound the same.
 * Pure module: no DOM, no Tauri, runs in Node tests.
 */

import { resolveTransitionAudioForEntity } from './renderPipeline.js';
import { resolveEffectiveVolume, findEntityTrack } from '../utils/trackAudio.js';
import {
  clipFadeOf,
  fadeGainAt,
  fadeBreakpoints,
  duckingOf,
  mergeDuckWindows,
  duckGainAt,
  duckBreakpoints,
  envelopePoints,
} from './audioEnvelope.js';

export const RENDER_PLAN_VERSION = 1;

/** Gain automation resolution: one point every 10 ms, as Web Audio ramps. */
export const GAIN_STEP_SECONDS = 1 / 100;

/**
 * Resolve the on-disk path of a clip's media source from the project's media
 * library, so the Tauri windowed decode can hand it to FFmpeg. Matches on URL
 * first (the convention the rest of the app uses), then on file name — clips
 * can hold a URL that predates a blob -> disk re-point.
 */
export function resolveSourcePath(src, mediaAssets) {
  if (!src || !Array.isArray(mediaAssets) || mediaAssets.length === 0) return null;
  const exact = mediaAssets.find((a) => a?.url === src);
  if (exact?.path) return exact.path;
  const tail = (s) => String(s || '').split(/[/\\]/).pop();
  const byName = mediaAssets.find((a) => a?.url && tail(a.url) === tail(src));
  return byName?.path || null;
}

/** Media-library duration for a source URL, when the library knows it. */
export function resolveSourceDuration(src, mediaAssets) {
  if (!src || !Array.isArray(mediaAssets)) return 0;
  const exact = mediaAssets.find((a) => a?.url === src);
  return Number.isFinite(exact?.duration) ? exact.duration : 0;
}
 
/**
 * The time window in which an entity is actually audible in the live
 * preview, or null if it never is.
 *
 * The preview only plays audio for entities that pass computeActiveEntitiesAtTime
 * (renderPipeline.js): the entity AND every ancestor must be active, sit on a
 * visible + unlocked track, and be inside their own clip window. That
 * intersection of windows is computed here so the export mixes exactly the
 * same audio — previously a clip on a hidden/locked track, or one outliving
 * its parent, was silent in the preview but still exported.
 *
 * TransitionClip extension (Step 5): a clip that is the A or B side of a
 * valid transition keeps playing past its own [startTime, startTime +
 * duration) for the length of the transition — that's the whole point of
 * "both sides keep playing under the blend" (Step 4's preview behaviour;
 * this brings export audio in line with it). `transitionAudioWindows` is
 * getTransitionAudioWindows()'s per-entity map; when the entity (or its
 * video parent, for an AudioSource child clip) is a transition side, its
 * intersected window is UNIONED with the transition's extension rather than
 * narrowed by it — the transition window is additional audible time, not a
 * competing constraint from the same ancestor chain.
 */
export function resolveAudibleWindow(entity, entityMap, trackMap, transitionAudioWindows) {
  let start = -Infinity;
  let end = Infinity;
  const visited = new Set();
  let curr = entity;
  while (curr) {
    if (visited.has(curr.id)) break; // cycle guard
    visited.add(curr.id);
    if (curr.active === false) return null;
    const track = trackMap.get(curr.trackId);
    if (track && (!track.visible || track.locked)) return null;
    start = Math.max(start, curr.startTime);
    end = Math.min(end, curr.startTime + curr.duration);
    if (!curr.parentId) break;
    curr = entityMap.get(curr.parentId);
  }
  if (!(end > start)) return null;
 
  const transitionAudio = resolveTransitionAudioForEntity(entity, transitionAudioWindows, entityMap);
  if (transitionAudio) {
    start = Math.min(start, transitionAudio.start);
    end = Math.max(end, transitionAudio.end);
  }
  return { start, end };
}
 
/**
 * Collect every entity that contributes audio to the export: entities with
 * an AudioSource component, or a VideoRenderer component with volume > 0
 * (a video clip may mute its own VideoRenderer and pair it with a
 * separate AudioSource entity — but a project is free to just leave a
 * video's own volume up instead).
 * Only entities that overlap the export's [start, start+duration) window at
 * all are included; per-entity trims for partial-overlap clips are handled
 * by the caller when scheduling.
 *
 * Also filters out anything on a track that's fully silenced by the mixer
 * (muted, or every track soloed elsewhere) via resolveEffectiveVolume — see
 * utils/trackAudio.js. This is only an early skip so a track-silenced clip
 * never gets decoded at all; the real per-clip gain (including the track
 * multiplier) is computed again in mixdownAudio below, since a track's
 * volume can be anywhere in (0, 1] and isn't just an on/off skip.
 *
 * `transitionAudioWindows` (Step 5, getTransitionAudioWindows() in
 * renderPipeline.js) is threaded through to resolveAudibleWindow so a clip
 * that is the A/B side of a valid TransitionClip — or the AudioSource child
 * of one — has its audible window extended to cover the transition. Each
 * returned source also carries `gainAt`: a 0..1 crossfade function of
 * timeline time (identity/`null` outside any transition), so mixdownAudio
 * can fade this clip's gain the same way its picture blends. Callers with
 * no transition clips in the project pass an empty map and every source's
 * `gainAt` is null, matching prior behaviour exactly.
 */
export function collectAudioSources({ entities, exportStartTime, exportDuration, tracks = [], transitionAudioWindows = new Map(), skipTrackIds = null }) {
  const exportEndTime = exportStartTime + exportDuration;
  const entityMap = new Map((entities || []).map((e) => [e.id, e]));
  const trackMap = new Map((tracks || []).map((t) => [t.id, t]));
  const sources = [];
 
  for (const entity of entities) {
    const window = resolveAudibleWindow(entity, entityMap, trackMap, transitionAudioWindows);
    if (!window) continue;
    if (window.end <= exportStartTime || window.start >= exportEndTime) continue;
 
    const track = findEntityTrack(entity, tracks);
    if (track && skipTrackIds?.has(track.id)) continue;
    if (resolveEffectiveVolume(1, track, tracks) <= 0) continue;
 
    const audioComp = entity.components?.find((c) => c.type === 'AudioSource');
    const videoComp = entity.components?.find((c) => c.type === 'VideoRenderer');
 
    // The crossfade envelope (if any) for THIS entity — or its video
    // parent, for an AudioSource child clip (same fallback as the window
    // extension above) — so a clip's paired audio fades along with it.
    const transitionAudio = resolveTransitionAudioForEntity(entity, transitionAudioWindows, entityMap);
    const gainAt = transitionAudio ? transitionAudio.gainAt : null;
 
    if (audioComp && (audioComp.src || entity.src) && (audioComp.volume ?? 1) > 0) {
      sources.push({ entity, comp: audioComp, src: audioComp.src || entity.src, window, gainAt });
    } else if (videoComp && videoComp.src && (videoComp.volume ?? 0) > 0) {
      sources.push({ entity, comp: videoComp, src: videoComp.src, window, gainAt });
    }
  }
 
  return sources;
}

/** The component a clip's sound comes from, as collectAudioSources picks it. */
function soundComponent(entity) {
  const audioComp = entity.components?.find((c) => c.type === 'AudioSource');
  if (audioComp && (audioComp.src || entity.src) && (audioComp.volume ?? 1) > 0) return audioComp;
  const videoComp = entity.components?.find((c) => c.type === 'VideoRenderer');
  if (videoComp && videoComp.src && (videoComp.volume ?? 0) > 0) return videoComp;
  return null;
}

/**
 * Ducking for every track that has it: trackId -> { duck, windows }, where
 * windows are the merged times any clip on the duck's `by` tracks sounds
 * (same audibility rules as the mix: hidden, locked, muted or outside its
 * parent means silent, so it does not duck).
 */
export function computeDuckingByTrack(entities, tracks = []) {
  const out = new Map();
  const ducked = (tracks || []).map((t) => [t, duckingOf(t)]).filter(([, d]) => d);
  if (ducked.length === 0) return out;
  const entityMap = new Map((entities || []).map((e) => [e.id, e]));
  const trackMap = new Map((tracks || []).map((t) => [t.id, t]));
  const windowsByTrack = new Map();
  for (const entity of entities || []) {
    if (!soundComponent(entity)) continue;
    const track = findEntityTrack(entity, tracks);
    if (!track || resolveEffectiveVolume(1, track, tracks) <= 0) continue;
    const window = resolveAudibleWindow(entity, entityMap, trackMap, new Map());
    if (!window) continue;
    if (!windowsByTrack.has(track.id)) windowsByTrack.set(track.id, []);
    windowsByTrack.get(track.id).push(window);
  }
  for (const [track, duck] of ducked) {
    const windows = mergeDuckWindows(duck.by.flatMap((id) => windowsByTrack.get(id) || []), duck);
    if (windows.length > 0) out.set(track.id, { duck, windows });
  }
  return out;
}

/**
 * The fade + ducking multiplier (0..1) of a clip at timeline time t, for the
 * preview. `ducking` is computeDuckingByTrack's map.
 */
export function clipEnvelopeGainAt(entity, comp, trackId, ducking, t) {
  const d = trackId ? ducking?.get(trackId) : null;
  return fadeGainAt(clipFadeOf(entity, comp), t) * (d ? duckGainAt(d.duck, d.windows, t) : 1);
}

/**
 * The ffmpeg decode window for an item, rounded exactly as the Tauri decode
 * in exportRunner.js rounds it (floor/ceil to the millisecond), so both
 * renderers read the same samples.
 */
export function decodeWindowFor(sourceOffset, playDuration) {
  const startSec = Math.max(0, sourceOffset);
  const endSec = startSec + playDuration;
  const decodeStart = Math.max(0, Math.floor((Number(startSec) || 0) * 1000) / 1000);
  const decodeEnd = Math.max(decodeStart, Math.ceil((Number(endSec) || 0) * 1000) / 1000);
  return { decodeStart, decodeEnd };
}

/**
 * Gain points `[secondsFromItemStart, gain]` for a clip under a transition
 * crossfade, sampled the way mixdownAudio has always automated its GainNode
 * (setValueAtTime, then a linear ramp every GAIN_STEP_SECONDS, then the end).
 */
export function gainPointsFor(gainAt, volume, clipStart, clipEnd) {
  const points = [[0, Math.max(0, volume * gainAt(clipStart))]];
  for (let t = clipStart + GAIN_STEP_SECONDS; t < clipEnd; t += GAIN_STEP_SECONDS) {
    points.push([t - clipStart, Math.max(0, volume * gainAt(t))]);
  }
  points.push([clipEnd - clipStart, Math.max(0, volume * gainAt(clipEnd))]);
  return points;
}

/**
 * Build the Render Plan for [exportStartTime, exportStartTime + exportDuration).
 *
 * Each item says: decode `sourcePath` over [decodeStart, decodeEnd) at the
 * plan's sample rate, skip to `sourceOffset` (seconds into the source), take
 * `playDuration` source seconds, time-stretch by `speed` (pitch preserved,
 * WSOLA) when speed != 1, and add it to the mix at `whenInMix` seconds with
 * `volume`, or with `gain` points when a crossfade automates it.
 *
 * `sourcePath` is null when the media library does not know the file; such
 * items are also listed in `unresolved` so a renderer that needs files on
 * disk can refuse instead of dropping audio silently.
 */
export function buildAudioRenderPlan({
  entities,
  exportStartTime,
  exportDuration,
  sampleRate = 48000,
  tracks = [],
  transitionAudioWindows = new Map(),
  mediaAssets = [],
  skipTrackIds = null,
}) {
  const sources = collectAudioSources({ entities, exportStartTime, exportDuration, tracks, transitionAudioWindows, skipTrackIds });
  const ducking = computeDuckingByTrack(entities, tracks);
  const entityById = new Map((entities || []).map((e) => [e.id, e]));
  const items = [];

  for (const { entity, comp, src, window, gainAt } of sources) {
    // Transform.speed (the clip's own, else its parent's: a linked AudioSource
    // child follows its video) multiplies the component's own speed.
    const localTransformSpeed = entity.components?.find((c) => c.type === 'Transform')?.speed;
    const parentTransformSpeed = entity.parentId
      ? entityById.get(entity.parentId)?.components?.find((c) => c.type === 'Transform')?.speed
      : undefined;
    const transformSpeed = localTransformSpeed ?? parentTransformSpeed ?? 1;
    const speed = (comp.speed || 1) * transformSpeed;
    const mediaOffset = comp.mediaOffset || 0;
    const clipVolume = comp.volume ?? 1;
    const track = findEntityTrack(entity, tracks);
    const volume = resolveEffectiveVolume(clipVolume, track, tracks);
    if (volume <= 0) continue;

    const clipStart = Math.max(window.start, exportStartTime);
    const clipEnd = Math.min(window.end, exportStartTime + exportDuration);
    if (clipEnd <= clipStart) continue;
    const whenInMix = clipStart - exportStartTime;
    const localTimeAtClipStart = clipStart - entity.startTime;
    const sourceOffset = mediaOffset + localTimeAtClipStart * speed;
    const playDuration = (clipEnd - clipStart) * speed;
    if (!(playDuration > 0)) continue;

    // Fades and ducking ride on top of the volume (and of a crossfade).
    const fade = clipFadeOf(entity, comp);
    const duckEntry = track ? ducking.get(track.id) : null;
    const envelopeAt = (t) => fadeGainAt(fade, t) * (duckEntry ? duckGainAt(duckEntry.duck, duckEntry.windows, t) : 1);
    let gain = null;
    if (gainAt) {
      gain = gainPointsFor((t) => gainAt(t) * envelopeAt(t), volume, clipStart, clipEnd);
    } else if (fade || duckEntry) {
      const breakpoints = [
        ...fadeBreakpoints(fade),
        ...(duckEntry ? duckBreakpoints(duckEntry.duck, duckEntry.windows) : []),
      ];
      gain = envelopePoints((t) => volume * envelopeAt(t), breakpoints, clipStart, clipEnd);
      if (gain.every(([, g]) => Math.abs(g - volume) < 1e-9)) gain = null;
    }

    items.push({
      name: entity.name || entity.id,
      entityId: entity.id,
      src,
      sourcePath: resolveSourcePath(src, mediaAssets),
      sourceDuration: resolveSourceDuration(src, mediaAssets),
      ...decodeWindowFor(sourceOffset, playDuration),
      sourceOffset,
      playDuration,
      whenInMix,
      clipStart,
      clipEnd,
      speed,
      volume,
      gain,
    });
  }

  return {
    version: RENDER_PLAN_VERSION,
    sampleRate,
    startTime: exportStartTime,
    duration: exportDuration,
    frames: Math.max(1, Math.ceil(exportDuration * sampleRate)),
    items,
    unresolved: items.filter((item) => !item.sourcePath).map((item) => ({ name: item.name, src: item.src })),
    // JS-only (not serialized): withWetBounces ducks a bounced track with it.
    ducking,
  };
}

/** The plan as the Rust renderer reads it: only what it needs, no JS-only fields. */
/**
 * Add each track's Wet Bounce (the Insert Chain's output file, which covers
 * the track from `bounce.startTime`) to a plan built with those tracks in
 * `skipTrackIds`. Same placement and post-fader gain as the mixer's wet
 * playback; the file may be shorter than asked (the renderer clamps).
 *
 * `trackGain(trackId)` is the track's effective volume (fader, mute, solo).
 */
export function withWetBounces(plan, bounces, trackGain) {
  const exportStartTime = plan.startTime;
  const exportDuration = plan.duration;
  const items = [...plan.items];
  for (const bounce of bounces || []) {
    const volume = trackGain(bounce.trackId);
    if (!(volume > 0) || !bounce.path) continue;
    const relativeStart = bounce.startTime - exportStartTime;
    const sourceOffset = Math.max(0, -relativeStart);
    const whenInMix = Math.max(0, relativeStart);
    if (whenInMix >= exportDuration) continue;
    const playDuration = exportDuration - whenInMix;
    // A ducked track is ducked after its Insert Chain, like a fader move.
    const duckEntry = plan.ducking?.get(bounce.trackId);
    const clipStart = exportStartTime + whenInMix;
    const clipEnd = exportStartTime + exportDuration;
    const gain = duckEntry
      ? envelopePoints(
        (t) => volume * duckGainAt(duckEntry.duck, duckEntry.windows, t),
        duckBreakpoints(duckEntry.duck, duckEntry.windows),
        clipStart,
        clipEnd,
      )
      : null;
    items.push({
      name: `Insert Chain (${bounce.trackId})`,
      entityId: null,
      src: null,
      sourcePath: bounce.path,
      sourceDuration: null,
      ...decodeWindowFor(sourceOffset, playDuration),
      sourceOffset,
      playDuration,
      whenInMix,
      clipStart,
      clipEnd,
      speed: 1,
      volume,
      gain,
    });
  }
  return { ...plan, items };
}

export function serializeRenderPlan(plan) {
  return {
    version: plan.version,
    sampleRate: plan.sampleRate,
    frames: plan.frames,
    items: plan.items.map((item) => ({
      name: item.name,
      sourcePath: item.sourcePath,
      decodeStart: item.decodeStart,
      decodeEnd: item.decodeEnd,
      sourceOffset: item.sourceOffset,
      playDuration: item.playDuration,
      whenInMix: item.whenInMix,
      speed: item.speed,
      volume: item.volume,
      gain: item.gain,
    })),
  };
}
