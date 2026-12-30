/**
 * Silence cut for a media clip (voice-over, talking head): turns the
 * silences ffmpeg finds in the clip's source into "kept" pieces, then
 * rebuilds the clip (and its linked children) from those pieces, closing
 * the gaps.
 *
 * Mirrors the app's Silence Remover (useEntityActions.handleCutSilence) so
 * a cut made by an agent looks the same as one made by hand, and also keeps
 * SubtitleTrack phrases on the right words.
 */

import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import path from 'node:path';
import { detectFillers, keptFromCuts, mergeCuts } from './fillers.js';
import { analyzeAudioSpeechSpans } from './subtitles.js';

const EPS = 1e-6;
const round = (n) => Math.round(n * 1000) / 1000;

function mediaComponent(entity) {
  return entity?.components?.find((c) => c.type === 'AudioSource' || c.type === 'VideoRenderer') || null;
}

/** The media file a clip plays and where in it the clip starts. */
export function clipMediaWindow(entity) {
  const comp = mediaComponent(entity);
  const src = comp?.src || entity?.src || '';
  const speed = Number(comp?.speed) > 0 ? Number(comp.speed) : 1;
  const mediaOffset = Number(comp?.mediaOffset) || 0;
  const duration = Number(entity?.duration) || 0;
  return { src, speed, mediaOffset, sourceDuration: duration * speed };
}

/** A clip's media file on disk: absolute, relative to the project, or the app's asset URL. */
export function clipMediaPath(projectDir, src) {
  const asset = /^(?:https?:\/\/asset\.localhost|asset:\/\/localhost)\/(.+)$/i.exec(src || '');
  const file = asset ? decodeURIComponent(asset[1]) : src;
  return path.isAbsolute(file) ? file : path.resolve(projectDir, file);
}

/**
 * Clip-local kept pieces from silences measured in the clip's own source
 * window (0 = the clip's first source second).
 *
 * @param {{start:number,end:number}[]} silences - source seconds from the window start
 * @param {number} clipDuration - timeline seconds
 * @param {{ speed?: number, pad?: number, minKeep?: number }} [opts]
 *   pad: seconds of silence left before and after each kept piece, so words
 *   are not clipped. minKeep: shorter kept pieces are dropped (clicks, breaths).
 * @returns {{start:number,duration:number}[]} clip-local timeline seconds
 */
export function keptSegmentsFromSilences(silences, clipDuration, { speed = 1, pad = 0.1, minKeep = 0.15 } = {}) {
  const dur = Number(clipDuration) || 0;
  const s = Number(speed) > 0 ? Number(speed) : 1;
  const cuts = [];
  for (const sil of silences || []) {
    let start = sil.start / s + pad;
    let end = sil.end / s - pad;
    // A silence at the very start or end of the clip is cut to the edge.
    if (sil.start <= EPS) start = 0;
    if (sil.end / s >= dur - EPS) end = dur;
    start = Math.max(0, start);
    end = Math.min(dur, end);
    if (end - start > EPS) cuts.push({ start, end });
  }
  cuts.sort((a, b) => a.start - b.start);

  const kept = [];
  let cursor = 0;
  for (const c of cuts) {
    if (c.start > cursor + EPS) kept.push({ start: cursor, end: c.start });
    cursor = Math.max(cursor, c.end);
  }
  if (dur > cursor + EPS) kept.push({ start: cursor, end: dur });
  return kept
    .filter((k) => k.end - k.start >= minKeep)
    .map((k) => ({ start: round(k.start), duration: round(k.end - k.start) }));
}

function slicePhrases(component, segStart, segEnd) {
  const phrases = Array.isArray(component.phrases) ? component.phrases : [];
  const out = [];
  for (const p of phrases) {
    const ps = Number(p.startTime) || 0;
    const pe = Number(p.endTime) || 0;
    if (pe <= segStart + EPS || ps >= segEnd - EPS) continue;
    const start = Math.max(ps, segStart);
    const end = Math.min(pe, segEnd);
    const next = { ...p, startTime: round(start - segStart), endTime: round(end - segStart) };
    if (Number.isFinite(p.duration)) next.duration = round(next.endTime - next.startTime);
    if (Array.isArray(p.words)) {
      next.words = p.words
        .filter((w) => (w.start + w.end) / 2 >= segStart && (w.start + w.end) / 2 < segEnd)
        .map((w) => ({
          ...w,
          start: round(Math.max(w.start, segStart) - segStart),
          end: round(Math.min(w.end, segEnd) - segStart),
        }));
    }
    out.push(next);
  }
  return out;
}

function sliceComponents(entity, seg) {
  return (entity.components || []).map((c) => {
    if (c.type === 'VideoRenderer' || c.type === 'AudioSource') {
      const speed = Number(c.speed) > 0 ? Number(c.speed) : 1;
      return { ...c, mediaOffset: round(Math.max(0, (Number(c.mediaOffset) || 0) + seg.start * speed)) };
    }
    if (c.type === 'SubtitleTrack') {
      return { ...JSON.parse(JSON.stringify(c)), phrases: slicePhrases(c, seg.start, seg.start + seg.duration) };
    }
    return JSON.parse(JSON.stringify(c));
  });
}

/**
 * Rebuilds a clip family from kept pieces. Mutates `project`.
 *
 * @param {object} project
 * @param {{ clipId: string, kept: {start:number,duration:number}[], ripple?: boolean, trackIds?: string[]|null }} opts
 *   ripple: close the gaps (default). trackIds: tracks whose later clips
 *   move left by the time removed (default: every track).
 * @returns {{ pieces: number, removedSeconds: number, ids: string[], subtitleClips: string[], moved: string[], overlapping: string[] }}
 *   overlapping: clips on other tracks that play during the cut clip; they
 *   do not move, so check them.
 */
export function cutClipSilence(project, { clipId, kept, ripple = true, trackIds = null } = {}) {
  const entities = project.entities || [];
  const target = entities.find((e) => e.id === clipId);
  if (!target) throw new Error(`Clip not found: ${clipId}`);

  // A linked audio clip is cut together with its video (and the reverse).
  let primary = target;
  if (target.parentId) {
    const parent = entities.find((e) => e.id === target.parentId);
    if (parent && (parent.type === 'video' || parent.components?.some((c) => c.type === 'VideoRenderer'))) {
      primary = parent;
    }
  }
  const children = entities.filter((e) => e.parentId === primary.id);
  const group = [primary, ...children];
  const origStart = Number(primary.startTime) || 0;
  const origDur = Number(primary.duration) || 0;
  const origEnd = origStart + origDur;
  // Subtitle clips on their own track that sit inside the cut clip are cut
  // with it, so the words stay on the voice.
  const followers = entities.filter((e) => !e.parentId && e !== primary
    && e.components?.some((c) => c.type === 'SubtitleTrack')
    && (Number(e.startTime) || 0) >= origStart - EPS
    && (Number(e.startTime) || 0) + (Number(e.duration) || 0) <= origEnd + EPS);
  const groupIds = new Set([...group, ...followers].map((e) => e.id));

  const pieces = (kept || [])
    .map((k) => ({ start: Math.max(0, Number(k.start) || 0), duration: Number(k.duration) || 0 }))
    .filter((k) => k.duration > EPS && k.start < origDur - EPS)
    .map((k) => ({ ...k, duration: Math.min(k.duration, origDur - k.start) }))
    .sort((a, b) => a.start - b.start);

  const newEntities = [];
  const ids = [];
  let cursor = 0;
  pieces.forEach((seg, i) => {
    const first = i === 0;
    const at = round(origStart + (ripple ? cursor : seg.start));
    cursor += seg.duration;
    const primaryId = first ? primary.id : `go-${crypto.randomUUID()}`;
    const suffix = first ? '' : `_${String(i + 1).padStart(3, '0')}`;
    for (const e of group) {
      const isPrimary = e === primary;
      const id = isPrimary ? primaryId : (first ? e.id : `go-${crypto.randomUUID()}`);
      newEntities.push({
        ...e,
        id,
        ...(isPrimary ? {} : { parentId: primaryId }),
        name: `${e.name}${suffix}`,
        startTime: at,
        duration: round(seg.duration),
        components: sliceComponents(e, seg),
      });
      if (isPrimary) ids.push(id);
    }
  });

  const followerIds = [];
  for (const f of followers) {
    const offset = (Number(f.startTime) || 0) - origStart;
    const length = Number(f.duration) || 0;
    let at = 0;
    let n = 0;
    for (const seg of pieces) {
      const from = Math.max(seg.start, offset);
      const to = Math.min(seg.start + seg.duration, offset + length);
      if (to - from > EPS) {
        const id = n === 0 ? f.id : `go-${crypto.randomUUID()}`;
        newEntities.push({
          ...f,
          id,
          name: n === 0 ? f.name : `${f.name}_${String(n + 1).padStart(3, '0')}`,
          startTime: round(origStart + (ripple ? at + (from - seg.start) : from)),
          duration: round(to - from),
          components: sliceComponents(f, { start: from - offset, duration: to - from }),
        });
        followerIds.push(id);
        n += 1;
      }
      at += seg.duration;
    }
  }

  const keptTotal = pieces.reduce((sum, p) => sum + p.duration, 0);
  const removedSeconds = round(Math.max(0, origDur - keptTotal));
  const onTrack = (e) => !trackIds?.length || trackIds.includes(e.trackId);

  const moved = [];
  const overlapping = [];
  const others = entities.filter((e) => !groupIds.has(e.id));
  for (const e of others) {
    const s = Number(e.startTime) || 0;
    const end = s + (Number(e.duration) || 0);
    if (ripple && removedSeconds > 0 && onTrack(e) && s >= origEnd - 0.05) {
      e.startTime = round(Math.max(origStart, s - removedSeconds));
      moved.push(e.id);
    } else if (ripple && removedSeconds > 0 && s < origEnd - EPS && end > origStart + EPS && !e.parentId) {
      overlapping.push(e.id);
    }
  }

  // Keep the family where it was in the list so track order is unchanged.
  const index = entities.findIndex((e) => groupIds.has(e.id));
  const rest = others;
  project.entities = [...rest.slice(0, index), ...newEntities, ...rest.slice(index)];

  return { pieces: pieces.length, removedSeconds, ids, subtitleClips: followerIds, moved, overlapping };
}

/**
 * Measures the silences in a clip's source with ffmpeg and returns the
 * pieces a cut would keep. Reads only; pass `kept` to cutClipSilence.
 *
 * @param {string} projectDir
 * @param {object} project
 * @param {{ clipId: string, noiseDb?: number, minSilence?: number, pad?: number, minKeep?: number, voiceOnly?: boolean }} opts
 */
export async function planClipSilenceCut(projectDir, project, {
  clipId, noiseDb = -35, minSilence = 0.4, pad = 0.1, minKeep = 0.15, voiceOnly = true,
} = {}) {
  const clip = (project.entities || []).find((e) => e.id === clipId);
  if (!clip) throw new Error(`Clip not found: ${clipId}`);
  const win = clipMediaWindow(clip);
  if (!win.src) throw new Error(`Clip "${clip.name || clipId}" has no media file to listen to.`);
  const mediaPath = clipMediaPath(projectDir, win.src);
  const analysis = await analyzeAudioSpeechSpans(mediaPath, {
    startTime: win.mediaOffset,
    duration: win.sourceDuration,
    noiseDb,
    minSilenceSeconds: minSilence,
    voiceOnly,
  });
  const kept = keptSegmentsFromSilences(analysis.silences, Number(clip.duration) || 0, { speed: win.speed, pad, minKeep });
  const keptSeconds = round(kept.reduce((sum, k) => sum + k.duration, 0));
  return {
    clipId,
    clipName: clip.name || clipId,
    duration: Number(clip.duration) || 0,
    kept,
    keptSeconds,
    removedSeconds: round((Number(clip.duration) || 0) - keptSeconds),
  };
}


/** Mono Float32 samples of part of a media file. */
function readVoiceSamples(file, start, duration, { sampleRate = 8000, ffmpegPath = 'ffmpeg' } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath, ['-v', 'error', '-ss', String(start), '-t', String(duration), '-i', file,
      '-vn', '-ac', '1', '-ar', String(sampleRate), '-f', 'f32le', '-'], { windowsHide: true });
    const chunks = [];
    let stderr = '';
    child.stdout.on('data', (d) => chunks.push(d));
    child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-2000); });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) return reject(new Error(`ffmpeg failed: ${stderr.trim()}`));
      const all = Buffer.concat(chunks);
      resolve(new Float32Array(all.buffer.slice(all.byteOffset, all.byteOffset + (all.length - (all.length % 4)))));
    });
  });
}

/**
 * Finds held filler sounds ("umm", "uhh", "えー") in a clip and returns the
 * pieces a cut would keep. Reads only; pass `kept` to cutClipSilence.
 *
 * @param {string} projectDir
 * @param {object} project
 * @param {{ clipId: string, sensitivity?: number, skip?: number[] }} opts
 *   sensitivity 0..1. skip: 1-based numbers of finds to leave in.
 */
export async function planClipFillerCut(projectDir, project, { clipId, sensitivity = 0.5, skip = [] } = {}) {
  const clip = (project.entities || []).find((e) => e.id === clipId);
  if (!clip) throw new Error(`Clip not found: ${clipId}`);
  const win = clipMediaWindow(clip);
  if (!win.src) throw new Error(`Clip "${clip.name || clipId}" has no media file to listen to.`);
  const samples = await readVoiceSamples(clipMediaPath(projectDir, win.src), win.mediaOffset, win.sourceDuration);
  const duration = Number(clip.duration) || 0;
  const fillers = detectFillers(samples, 8000, { sensitivity }).map((f, i) => ({
    number: i + 1,
    start: round(f.start / win.speed),
    end: round(Math.min(duration, f.end / win.speed)),
    at: round((Number(clip.startTime) || 0) + f.start / win.speed),
    confidence: f.confidence,
    cut: !skip.includes(i + 1),
  }));
  const kept = keptFromCuts(mergeCuts(fillers.filter((f) => f.cut), []), duration);
  const keptSeconds = round(kept.reduce((sum, k) => sum + k.duration, 0));
  return { clipId, clipName: clip.name || clipId, duration, fillers, kept, keptSeconds, removedSeconds: round(duration - keptSeconds) };
}
