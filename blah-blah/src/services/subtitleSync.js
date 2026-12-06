import { runFfmpeg } from './ffmpegRunner.js';
import { isTauri, joinPath, removeFileIfExists } from './tauriFsAdapter.js';
import { resolveClipSourcePath } from '../engine/subtitleAutoGenerate.js';

/**
 * Computes an RMS energy curve (20 ms windows by default) from 16-bit signed PCM.
 */
export function computeRmsEnergyCurve(pcmBytes, { sampleRate = 16000, frameMs = 20 } = {}) {
  if (!pcmBytes || pcmBytes.byteLength < 2) return [];
  const samplesPerFrame = Math.max(1, Math.floor((sampleRate * frameMs) / 1000));
  const totalSamples = Math.floor(pcmBytes.byteLength / 2);
  const view = new DataView(pcmBytes.buffer, pcmBytes.byteOffset, totalSamples * 2);
  const curve = [];

  for (let offset = 0; offset < totalSamples; offset += samplesPerFrame) {
    const end = Math.min(totalSamples, offset + samplesPerFrame);
    let sumSq = 0;
    for (let i = offset; i < end; i += 1) {
      const sample = view.getInt16(i * 2, true) / 32768;
      sumSq += sample * sample;
    }
    curve.push(Math.sqrt(sumSq / Math.max(1, end - offset)));
  }

  return curve;
}

/**
 * Snaps internal boundaries between adjacent phrases (gap <= 0.1 s) to the
 * lowest acoustic energy valley within `±windowSeconds`.
 */
export function snapPhrasesToEnergyValleys(
  phrases,
  energyCurve,
  { frameSeconds = 0.02, windowSeconds = 0.25, minPhraseSeconds = 0.12 } = {}
) {
  if (!Array.isArray(phrases) || phrases.length < 2 || !Array.isArray(energyCurve) || energyCurve.length === 0) {
    return phrases;
  }

  const out = phrases.map((p) => ({ ...p }));
  const totalFrames = energyCurve.length;

  for (let i = 0; i < out.length - 1; i += 1) {
    const prev = out[i];
    const next = out[i + 1];
    if (Math.abs(next.startTime - prev.endTime) > 0.1) continue;

    const boundary = (prev.endTime + next.startTime) / 2;
    const minTime = prev.startTime + minPhraseSeconds;
    const maxTime = next.endTime - minPhraseSeconds;
    if (maxTime <= minTime) continue;

    const searchStart = Math.max(minTime, boundary - windowSeconds);
    const searchEnd = Math.min(maxTime, boundary + windowSeconds);
    const startIdx = Math.max(0, Math.floor(searchStart / frameSeconds));
    const endIdx = Math.min(totalFrames - 1, Math.ceil(searchEnd / frameSeconds));
    if (endIdx < startIdx) continue;

    let bestIdx = startIdx;
    let bestEnergy = Infinity;
    for (let idx = startIdx; idx <= endIdx; idx += 1) {
      if (energyCurve[idx] < bestEnergy) {
        bestEnergy = energyCurve[idx];
        bestIdx = idx;
      }
    }

    const snapped = Number((bestIdx * frameSeconds).toFixed(3));
    if (snapped > minTime && snapped < maxTime) {
      prev.endTime = snapped;
      next.startTime = snapped;
    }
  }

  return out;
}

/**
 * Resolves the best media clip entity in the project to sync against,
 * preferring the selected entity if it has media, else the first audio/video entity.
 */
export function resolveSyncMediaEntity(subtitleEntity, entities = [], mediaAssets = []) {
  if (resolveClipSourcePath(subtitleEntity, mediaAssets)) {
    return subtitleEntity;
  }
  const candidates = (entities || []).filter(
    (e) => (e?.type === 'audio' || e?.type === 'video') && resolveClipSourcePath(e, mediaAssets)
  );
  return candidates[0] || null;
}

/**
 * Runs FFmpeg (voice bandpass 300–3400 Hz) to extract 16 kHz mono PCM and snaps
 * the SubtitleTrack phrases to local voice-energy valleys.
 */
export async function snapSubtitleComponentToAudio({
  mediaEntity,
  mediaAssets = [],
  phrases = [],
  windowSeconds = 0.25,
} = {}) {
  if (!isTauri()) {
    throw new Error('Audio energy snapping requires the desktop app (FFmpeg).');
  }
  const filePath = resolveClipSourcePath(mediaEntity, mediaAssets);
  if (!filePath) {
    throw new Error('Could not find a local video/audio file to analyze.');
  }
  if (!Array.isArray(phrases) || phrases.length < 2) {
    return phrases;
  }

  const { tempDir } = await import('@tauri-apps/api/path');
  const { readFile } = await import('@tauri-apps/plugin-fs');
  const osTemp = await tempDir();
  const tempPcmPath = joinPath(osTemp, `sub_sync_${crypto.randomUUID()}.pcm`);

  try {
    const sourceOffset = Number(mediaEntity?.sourceOffset) || 0;
    const maxPhraseEnd = phrases.reduce((m, p) => Math.max(m, Number(p.endTime) || 0), 0);
    const clipDuration = Number(mediaEntity?.duration) || maxPhraseEnd + 0.5;

    const args = ['-y', '-hide_banner', '-nostats'];
    if (sourceOffset > 0) args.push('-ss', String(sourceOffset));
    if (clipDuration > 0) args.push('-t', String(clipDuration));
    args.push(
      '-i',
      filePath,
      '-vn',
      '-af',
      'highpass=f=300,lowpass=f=3400',
      '-ac',
      '1',
      '-ar',
      '16000',
      '-f',
      's16le',
      tempPcmPath
    );

    await runFfmpeg(args);
    const pcmBytes = await readFile(tempPcmPath);
    const curve = computeRmsEnergyCurve(pcmBytes, { sampleRate: 16000, frameMs: 20 });
    return snapPhrasesToEnergyValleys(phrases, curve, {
      frameSeconds: 0.02,
      windowSeconds,
    });
  } finally {
    await removeFileIfExists(tempPcmPath);
  }
}
