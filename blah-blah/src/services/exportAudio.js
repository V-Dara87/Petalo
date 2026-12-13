/**
 * Export audio, rendered in Rust (ADR 0006): the whole export range is mixed
 * from a Render Plan straight to a WAV in the app's audio cache folder (the
 * only place the renderer may write), so no audio
 * samples are decoded, mixed or encoded in the webview. Tracks with a Wet
 * Bounce play that file instead of their dry clips. FFmpeg then muxes the
 * WAV with the rendered video.
 */
import { buildAudioRenderPlan, withWetBounces } from '../engine/audioRenderPlan.js';
import { getTransitionAudioWindows } from '../engine/renderPipeline.js';
import { resolveEffectiveVolume } from '../utils/trackAudio.js';
import { joinPath } from './tauriFsAdapter.js';
import { cacheRoot, ensureDir, renderPlanToFile } from './trackFxBounce.js';

/**
 * Render the export's audio to a temporary WAV. Resolves `{ path, report }`
 * (the caller removes the file), or null when a clip has no file on disk (the
 * caller then mixes in the webview, which can still decode it from its URL).
 */
export async function renderExportAudio({
  entities,
  tracks,
  mediaAssets,
  exportStartTime,
  exportDuration,
  sampleRate,
  bounces = [],
  onProgress,
}) {
  const skipTrackIds = new Set(bounces.map((bounce) => bounce.trackId));
  const dryPlan = buildAudioRenderPlan({
    entities,
    exportStartTime,
    exportDuration,
    sampleRate,
    tracks,
    transitionAudioWindows: getTransitionAudioWindows({ entities, tracks }),
    mediaAssets,
    skipTrackIds,
  });
  if (dryPlan.unresolved.length > 0) {
    console.warn('Export audio: clips without a file on disk, mixing in the webview instead:', dryPlan.unresolved);
    return null;
  }
  const plan = withWetBounces(dryPlan, bounces, (trackId) => {
    const track = (tracks || []).find((item) => item.id === trackId);
    return track ? resolveEffectiveVolume(1, track, tracks) : 1;
  });
  const dir = await cacheRoot();
  await ensureDir(dir);
  const outPath = joinPath(dir, `export-${crypto.randomUUID()}.wav`);
  const report = await renderPlanToFile(plan, outPath, onProgress);
  return { path: outPath, report };
}
