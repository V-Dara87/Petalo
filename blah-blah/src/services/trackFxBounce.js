/**
 * Offline per-track VST3 bounce.
 *
 * A track is rendered dry with the normal export mixdown (clip volume, speed,
 * trims and media offsets included; track fader/mute/solo deliberately set to
 * unity), written as float WAV, processed by the sidecar, then cached. The wet
 * file is what preview and export consume, so both hear the same result.
 */

import { convertFileSrc, invoke, isTauri } from '@tauri-apps/api/core';
import { buildAudioRenderPlan, serializeRenderPlan } from '../engine/audioRenderPlan';
import { getTransitionAudioWindows } from '../engine/renderPipeline';
import {
  absoluteStateFile,
  activeFxSlots,
  fxCacheKey,
  hashBytes,
  isFxChainActive,
  serializeFxChain,
} from '../utils/fxChain';
import { resolveEffectiveVolume } from '../utils/trackAudio';
import {
  capturePluginState,
  openPluginEditor,
  processVstChain,
} from './vstHostRunner';

const CACHE_DIR = 'vst-cache';
const DEFAULT_CACHE_LIMIT_BYTES = 2 * 1024 * 1024 * 1024;

function joinPath(...parts) {
  return parts
    .filter((part) => part !== null && part !== undefined && String(part) !== '')
    .map((part, index) => {
      const text = String(part).replace(/\\/g, '/');
      return index === 0 ? text.replace(/\/+$/, '') : text.replace(/^\/+|\/+$/g, '');
    })
    .filter(Boolean)
    .join('/');
}

function dirname(path) {
  const normalized = String(path || '').replace(/\\/g, '/');
  const index = normalized.lastIndexOf('/');
  return index > 0 ? normalized.slice(0, index) : normalized;
}

function projectPath(handle) {
  return handle?.path || handle?.__path || null;
}

async function fsApi() {
  return import('@tauri-apps/plugin-fs');
}

export async function cacheRoot() {
  const { appDataDir } = await import('@tauri-apps/api/path');
  return joinPath(await appDataDir(), CACHE_DIR);
}

export async function ensureDir(path) {
  if (!path) return;
  const fs = await fsApi();
  await fs.mkdir(path, { recursive: true }).catch((error) => {
    // mkdir recursive can race with another bounce; let exists() decide.
    if (!String(error?.message || error).toLowerCase().includes('exist')) throw error;
  });
}

async function fileExists(path) {
  const fs = await fsApi();
  try {
    return await fs.exists(path);
  } catch {
    return false;
  }
}

function statToken(info) {
  return {
    size: Number(info?.size) || 0,
    mtime: Number(info?.mtime?.getTime?.() ?? info?.mtime) || 0,
  };
}

/** Unique, stable binary path inside a Windows `.vst3` bundle. */
function bundleBinaryPath(pluginPath) {
  const normalized = String(pluginPath || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const name = normalized.split('/').pop() || '';
  if (!/\.vst3$/i.test(name)) return null;
  const stem = name.replace(/\.vst3$/i, '');
  return `${normalized}/Contents/x86_64-win/${stem}.vst3`;
}

/**
 * Size + modified time for every Plugin a chain uses.
 *
 * A `.vst3` bundle is a directory, and a directory's own timestamp does not
 * change when its binary is updated by an installer, so the inner binary is
 * measured too. Whatever cannot be read contributes zeros, which keeps the key
 * stable instead of throwing the bounce away.
 */
async function pluginVersionTokens(slots) {
  const fs = await fsApi();
  const tokens = [];
  for (const slot of slots || []) {
    if (!slot?.pluginPath) continue;
    const candidates = [slot.pluginPath];
    const binary = bundleBinaryPath(slot.pluginPath);
    if (binary) candidates.push(binary);
    for (const candidate of candidates) {
      try {
        tokens.push({ path: candidate, ...statToken(await fs.stat(candidate)) });
      } catch {
        tokens.push({ path: candidate, size: 0, mtime: 0 });
      }
    }
  }
  return tokens;
}

function newRenderSession() {
  try {
    return `audio-${crypto.randomUUID()}`;
  } catch {
    return `audio-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }
}

/**
 * The Render Plan for one track's dry audio, pre-fader: the track at unity,
 * not muted or soloed. The plan is built from the WHOLE project so a linked
 * audio clip follows its parent video (window, speed) and transition
 * crossfades apply, exactly as in export; every other track is skipped.
 */
export function dryTrackPlan({ track, entities, tracks, mediaAssets, exportStartTime, exportDuration, sampleRate }) {
  // Ducking is a fader move: it is applied to the bounce (withWetBounces),
  // not baked in before the Insert Chain.
  const dryTrack = { ...track, volume: 1, muted: false, solo: false, fx: [], fxBypassAll: true, ducking: null };
  const allTracks = (Array.isArray(tracks) && tracks.length > 0 ? tracks : [track])
    .map((item) => (item.id === track.id ? dryTrack : { ...item, solo: false }));
  if (!allTracks.some((item) => item.id === track.id)) allTracks.push(dryTrack);
  const skipTrackIds = new Set(allTracks.filter((item) => item.id !== track.id).map((item) => item.id));
  const plan = buildAudioRenderPlan({
    entities,
    exportStartTime,
    exportDuration,
    sampleRate,
    tracks: allTracks,
    transitionAudioWindows: getTransitionAudioWindows({ entities, tracks: allTracks }),
    mediaAssets,
    skipTrackIds,
  });
  // An entity without a matching track would not be skipped above; keep
  // strictly this track's audio.
  const byId = new Map((entities || []).map((entity) => [entity.id, entity]));
  const items = plan.items.filter((item) => (byId.get(item.entityId)?.trackId || 'track-1') === track.id);
  return {
    ...plan,
    items,
    unresolved: items.filter((item) => !item.sourcePath).map((item) => ({ name: item.name, src: item.src })),
  };
}

/**
 * Render a plan to `outPath` in Rust (petalo-audio). Only the plan crosses
 * IPC; decoding and mixing never touch the webview (ADR 0006).
 */
export async function renderPlanToFile(plan, outPath, onProgress = null) {
  if (plan.unresolved.length > 0) {
    throw new Error(`These clips have no media file on disk: ${plan.unresolved.map((item) => item.name).join(', ')}`);
  }
  // Dev builds only: E2E tests check that no audio samples cross IPC.
  const testLog = globalThis.window?.__PETALO_TEST__ ? (window.__PETALO_TEST__.audioRenderLog ||= []) : null;
  const sessionId = newRenderSession();
  let unlisten = null;
  if (onProgress) {
    try {
      const { listen } = await import('@tauri-apps/api/event');
      unlisten = await listen('audio-render-progress', (event) => {
        if (event?.payload?.session_id === sessionId) onProgress(Number(event.payload.progress) || 0);
      });
    } catch {
      // Progress is a nicety; the render still works without it.
    }
  }
  const started = Date.now();
  try {
    const report = await invoke('render_track_audio', {
      plan: serializeRenderPlan(plan),
      outPath,
      sessionId,
    });
    testLog?.push({ outPath, items: plan.items.length, ms: Date.now() - started, report });
    return report;
  } finally {
    unlisten?.();
  }
}

/** `{"event":"progress","pct":42}` from the VST Host, as 0..1; else null. */
function hostProgress(line) {
  const text = String(line || '').trim();
  if (!text.startsWith('{') || !text.includes('"progress"')) return null;
  try {
    const event = JSON.parse(text);
    return event?.event === 'progress' ? Math.max(0, Math.min(1, Number(event.pct) / 100 || 0)) : null;
  } catch {
    return null;
  }
}

function trackRange(track, entities) {
  const own = (entities || []).filter((entity) => entity?.trackId === track.id);
  if (own.length === 0) return null;
  let start = Infinity;
  let end = -Infinity;
  for (const entity of own) {
    const startTime = Number(entity.startTime) || 0;
    const duration = Number(entity.duration) || 0;
    start = Math.min(start, startTime);
    end = Math.max(end, startTime + duration);
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
  return { start: Math.max(0, start), end };
}

/**
 * Render and process one range for one track.
 *
 * kind='full'   -> starts at the track's first clip, includes a short tail
 * kind='audition' -> starts up to 2 s before the playhead, output starts at the
 *                   playhead after the pre-roll is discarded by the sidecar
 */
/** Bounces in progress, by cache key: { promise, listeners }. */
const inFlightBounces = new Map();

export async function bounceTrackFx({
  track,
  entities,
  tracks = null,
  mediaAssets = [],
  projectFolderHandle,
  sampleRate = 48000,
  kind = 'full',
  playhead = 0,
  onProgress,
}) {
  if (!isTauri() || !isFxChainActive(track)) return null;
  const root = projectPath(projectFolderHandle);
  if (!root) return null;
  const slots = activeFxSlots(track);
  if (slots.length === 0) return null;
  const range = trackRange(track, entities);
  if (!range) return null;

  let renderStart;
  let renderDuration;
  let outputStart;
  let outputDuration;
  let discardHeadMs = 0;

  if (kind === 'audition') {
    const at = Math.max(0, Number(playhead) || 0);
    const preRoll = Math.min(2, at);
    renderStart = at - preRoll;
    renderDuration = preRoll + 12;
    outputStart = at;
    outputDuration = 12;
    discardHeadMs = preRoll * 1000;
  } else {
    renderStart = range.start;
    renderDuration = Math.max(0.05, range.end - range.start + 0.5);
    outputStart = renderStart;
    outputDuration = renderDuration;
  }

  const chain = serializeFxChain(track, root);
  if (chain.length === 0) return null;

  const ownEntities = (entities || []).filter((entity) => entity?.trackId === track.id);
  const plan = dryTrackPlan({
    track,
    entities,
    tracks,
    mediaAssets,
    exportStartTime: renderStart,
    exportDuration: renderDuration,
    sampleRate,
  });
  if (plan.items.length === 0) return null;
  const plugins = await pluginVersionTokens(track.fx || []);
  const key = await fxCacheKey({
    track,
    chain,
    startTime: renderStart,
    duration: renderDuration,
    sampleRate,
    entities: ownEntities,
    plugins,
    stateToken: (track.fx || []).map((slot) => slot.stateHash || '').join('|'),
    renderPlan: serializeRenderPlan(plan),
  });
  const cacheDir = await cacheRoot();
  const wetPath = joinPath(cacheDir, `${key}.wav`);
  if (await fileExists(wetPath)) {
    return {
      path: wetPath,
      cacheKey: key,
      startTime: outputStart,
      duration: outputDuration,
      kind,
    };
  }

  // One job per cache key: the Mixer's background bounce and an export (or
  // a second Insert edit) can ask for the same track at the same time. They
  // used to run twice over the same temporary files, and the loser failed
  // ("failed Insert Chain" on export while the Mixer was still processing).
  let job = inFlightBounces.get(key);
  if (!job) {
    const listeners = new Set();
    // Progress for the Mixer: `phase` is 'render' (dry audio, Rust) then
    // 'plugins' (the VST Host runs the Insert Chain); `progress` is 0..1.
    const report = (phase, progress) => {
      for (const listener of listeners) listener({ phase, progress });
    };
    const promise = (async () => {
      // The dry audio is rendered in Rust from the plan; the webview never holds
      // the samples (a five-minute track is ~113 MB, which killed WebView2).
      await ensureDir(cacheDir);
      const dryPath = joinPath(cacheDir, `${key}.dry.wav`);
      const chainPath = joinPath(cacheDir, `${key}.chain.json`);
      report('render', 0);
      await renderPlanToFile(plan, dryPath, (progress) => report('render', progress));
      const fs = await fsApi();
      await fs.writeTextFile(chainPath, JSON.stringify(chain));
      report('plugins', 0);

      try {
        const result = await processVstChain({
          chainPath,
          inputPath: dryPath,
          outputPath: wetPath,
          sampleRate,
          discardHeadMs,
          tailMaxMs: 10000,
          onProgress: (line) => {
            const progress = hostProgress(line);
            if (progress !== null) report('plugins', progress);
          },
        });
        return {
          path: wetPath,
          cacheKey: key,
          startTime: outputStart,
          duration: outputDuration,
          kind,
          latencySamples: Number(result?.latencySamples) || 0,
          warnings: Array.isArray(result?.warnings) ? result.warnings : [],
        };
      } catch (error) {
        // The process writes the WAV as it renders. A failed chain must not leave
        // a half-processed file behind for the next call to treat as a cache hit.
        const fs = await fsApi();
        await fs.remove(wetPath).catch(() => {});
        throw error;
      } finally {
        const fs = await fsApi();
        await Promise.all([
          fs.remove(dryPath).catch(() => {}),
          fs.remove(chainPath).catch(() => {}),
        ]);
      }
    })();
    job = { promise, listeners };
    inFlightBounces.set(key, job);
    promise.then(
      () => inFlightBounces.delete(key),
      () => inFlightBounces.delete(key),
    );
  }
  if (onProgress) job.listeners.add(onProgress);
  try {
    return await job.promise;
  } finally {
    if (onProgress) job.listeners.delete(onProgress);
  }
}

/** Bounce every track that has an enabled insert chain, one at a time. */
export async function bounceTracksForExport({
  tracks,
  entities,
  mediaAssets,
  projectFolderHandle,
  sampleRate = 48000,
  onProgress,
}) {
  const bounces = [];
  const failedTrackIds = [];
  const candidates = (tracks || []).filter(isFxChainActive);
  for (let index = 0; index < candidates.length; index++) {
    const track = candidates[index];
    onProgress?.({ track, index, total: candidates.length, phase: null, progress: 0 });
    try {
      const result = await bounceTrackFx({
        track,
        entities,
        tracks,
        mediaAssets,
        projectFolderHandle,
        sampleRate,
        kind: 'full',
        // `phase` 'render' | 'plugins', `progress` 0..1 (see bounceTrackFx).
        onProgress: ({ phase, progress }) => onProgress?.({ track, index, total: candidates.length, phase, progress }),
      });
      if (result) bounces.push({ ...result, trackId: track.id });
      else failedTrackIds.push(track.id);
    } catch (error) {
      console.warn(`FX bounce failed for ${track.name}:`, error);
      failedTrackIds.push(track.id);
    }
  }
  return { bounces, failedTrackIds };
}

/**
 * Sum cached wet track files over the export window, applying the same
 * post-fader gain the mixer uses. `baseBuffer` is the dry mixdown with the
 * bounced tracks skipped.
 */
export async function mixTrackFxBounces({
  baseBuffer,
  bounces,
  tracks,
  exportStartTime,
  exportDuration,
  sampleRate = 48000,
}) {
  if ((!bounces || bounces.length === 0) && !baseBuffer) return null;
  const frames = Math.max(1, Math.ceil((exportDuration || 0) * sampleRate));
  const ctx = new OfflineAudioContext(2, frames, sampleRate);

  if (baseBuffer) {
    const source = ctx.createBufferSource();
    source.buffer = baseBuffer;
    source.connect(ctx.destination);
    source.start(0);
  }

  for (const bounce of bounces || []) {
    try {
      const response = await fetch(convertFileSrc(bounce.path));
      const bytes = await response.arrayBuffer();
      const buffer = await ctx.decodeAudioData(bytes.slice(0));
      const track = (tracks || []).find((item) => item.id === bounce.trackId);
      const gain = track ? resolveEffectiveVolume(1, track, tracks) : 1;
      if (!(gain > 0)) continue;

      const source = ctx.createBufferSource();
      source.buffer = buffer;
      const gainNode = ctx.createGain();
      gainNode.gain.value = gain;
      source.connect(gainNode).connect(ctx.destination);

      const relativeStart = bounce.startTime - exportStartTime;
      const offset = Math.max(0, -relativeStart);
      const when = Math.max(0, relativeStart);
      if (when >= exportDuration) continue;
      const available = buffer.duration - offset;
      const playDuration = Math.min(available, exportDuration - when);
      if (playDuration <= 0) continue;
      source.start(when, offset, playDuration);
    } catch (error) {
      console.warn(`Could not mix FX bounce ${bounce.path}:`, error);
    }
  }

  return ctx.startRendering();
}

/** Create the slot's state file on demand and return its hash. */
export async function ensureFxStateFile({ projectFolderHandle, slot }) {
  const root = projectPath(projectFolderHandle);
  if (!root || !slot?.stateFile) return null;
  const statePath = absoluteStateFile(slot.stateFile, root);
  if (!statePath) return null;
  await ensureDir(dirname(statePath));
  // Deliberately no catch: an Insert is only added when its state file could
  // really be written, so a broken Plugin never lands on a track.
  try {
    await capturePluginState({
      pluginPath: slot.pluginPath,
      classId: slot.classId,
      stateFile: statePath,
    });
  } catch (error) {
    throw new Error(`Could not prepare the plugin (${slot.name || slot.pluginPath}): ${error?.message || error}`);
  }
  const fs = await fsApi();
  const bytes = await fs.readFile(statePath);
  return { stateFile: slot.stateFile, stateHash: await hashBytes(bytes) };
}

/** Seconds of the track the editor loops through the plugin. */
const MONITOR_SECONDS = 20;

/**
 * Render a short dry piece of the track for the editor's live monitor: from
 * the playhead when it is over the track's audio, else from the track's start.
 * Returns null (editor opens silent) when the track has no audio.
 */
async function renderMonitorInput({ track, entities, tracks, mediaAssets, playhead, sampleRate }) {
  const range = trackRange(track, entities);
  if (!range) return null;
  const at = Number(playhead) || 0;
  const start = at >= range.start && at < range.end - 1 ? at : range.start;
  const duration = Math.min(MONITOR_SECONDS, range.end - start);
  if (!(duration > 0.2)) return null;
  const plan = dryTrackPlan({ track, entities, tracks, mediaAssets, exportStartTime: start, exportDuration: duration, sampleRate });
  if (plan.items.length === 0) return null;
  const path = joinPath(await cacheRoot(), `monitor-${String(track.id).replace(/[^\w-]/g, '_')}.wav`);
  await renderPlanToFile(plan, path);
  return path;
}

/** Open the native editor and persist the state written on close. */
export async function editFxSlot({
  projectFolderHandle,
  track,
  slot,
  entities = null,
  tracks = null,
  mediaAssets = [],
  playhead = 0,
  sampleRate = 48000,
}) {
  if (!slot) return null;
  const root = projectPath(projectFolderHandle);
  if (!root) throw new Error('Save the project to a folder first — plugin state is stored in the project folder.');
  const statePath = absoluteStateFile(slot.stateFile, root);
  if (!statePath) throw new Error('This insert has no state file. Remove it and add the plugin again.');
  await ensureDir(dirname(statePath));
  // The monitor is a nicety: a track without audio still gets its editor.
  let monitorInput = null;
  if (entities) {
    monitorInput = await renderMonitorInput({ track, entities, tracks, mediaAssets, playhead, sampleRate })
      .catch((error) => {
        console.warn('VST editor monitor audio could not be prepared:', error);
        return null;
      });
  }
  try {
    await openPluginEditor({
      pluginPath: slot.pluginPath,
      classId: slot.classId,
      stateFile: await fileExists(statePath) ? statePath : null,
      stateOut: statePath,
      title: `${slot.name || 'VST3'} — ${track?.name || 'Track'}`,
      monitorInput,
    });
  } finally {
    if (monitorInput) {
      const fs = await fsApi();
      await fs.remove(monitorInput).catch(() => {});
    }
  }
  const fs = await fsApi();
  const bytes = await fs.readFile(statePath);
  return { stateFile: slot.stateFile, stateHash: await hashBytes(bytes) };
}

export async function getVstCacheStats() {
  if (!isTauri()) return { bytes: 0, files: 0 };
  const root = await cacheRoot();
  if (!(await fileExists(root))) return { bytes: 0, files: 0 };
  const fs = await fsApi();
  const entries = await fs.readDir(root).catch(() => []);
  let bytes = 0;
  let files = 0;
  for (const entry of entries) {
    if (!entry?.isFile || !entry.name.endsWith('.wav')) continue;
    try {
      const info = await fs.stat(joinPath(root, entry.name));
      bytes += Number(info.size) || 0;
      files += 1;
    } catch {
      // A file removed by another clear/prune is fine.
    }
  }
  return { bytes, files };
}

/** Remove oldest cached wet files until the cache is under the limit. */
export async function pruneVstCache(maxBytes = DEFAULT_CACHE_LIMIT_BYTES) {
  if (!isTauri()) return { removed: 0, bytes: 0 };
  const root = await cacheRoot();
  if (!(await fileExists(root))) return { removed: 0, bytes: 0 };
  const fs = await fsApi();
  const entries = await fs.readDir(root).catch(() => []);
  const files = [];
  let total = 0;
  for (const entry of entries) {
    if (!entry?.isFile || !entry.name.endsWith('.wav')) continue;
    try {
      const path = joinPath(root, entry.name);
      const info = await fs.stat(path);
      const size = Number(info.size) || 0;
      total += size;
      files.push({ path, size, mtime: Number(info.mtime?.getTime?.() || info.mtime) || 0 });
    } catch {
      // ignore
    }
  }
  if (total <= maxBytes) return { removed: 0, bytes: total };
  files.sort((a, b) => a.mtime - b.mtime);
  let removed = 0;
  for (const file of files) {
    if (total <= maxBytes) break;
    try {
      await fs.remove(file.path);
      total -= file.size;
      removed += 1;
    } catch {
      // ignore
    }
  }
  return { removed, bytes: total };
}

export async function clearVstCache() {
  if (!isTauri()) return;
  const root = await cacheRoot();
  const fs = await fsApi();
  await fs.remove(root, { recursive: true }).catch(() => {});
}