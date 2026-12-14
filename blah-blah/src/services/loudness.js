/**
 * Loudness (EBU R128 / ITU BS.1770) measured with FFmpeg's `ebur128` filter,
 * and the static gain that brings a mix to a delivery target such as
 * YouTube's -14 LUFS without pushing its true peak over a ceiling.
 *
 * The parsing and gain math are pure (unit-tested); only measureLoudness
 * needs the FFmpeg sidecar.
 */
import { runFfmpeg } from './ffmpegRunner.js';

/** YouTube, Spotify and most streaming services normalise to about -14 LUFS. */
export const DEFAULT_LOUDNESS_TARGET_LUFS = -14;
/** Headroom kept under 0 dBFS for lossy encoders (AAC overshoots a little). */
export const DEFAULT_TRUE_PEAK_CEILING_DB = -1;

/**
 * Reads the summary FFmpeg's ebur128 filter prints at the end of a run:
 *
 *   Integrated loudness:
 *     I:         -18.3 LUFS
 *   Loudness range:
 *     LRA:         6.1 LU
 *   True peak:
 *     Peak:       -2.4 dBFS
 *
 * Returns numbers, or null for a value the text does not contain (silence
 * reports I as -70 LUFS and a -inf peak, which come back as -70 / null).
 */
export function parseEbur128Summary(text) {
  const src = String(text || '');
  const summaryAt = src.lastIndexOf('Summary:');
  const summary = summaryAt >= 0 ? src.slice(summaryAt) : src;
  const read = (re) => {
    const m = re.exec(summary);
    if (!m) return null;
    const n = Number(m[1]);
    return Number.isFinite(n) ? n : null;
  };
  return {
    integratedLufs: read(/\bI:\s*(-?[\d.]+)\s*LUFS/),
    loudnessRangeLu: read(/\bLRA:\s*(-?[\d.]+)\s*LU\b/),
    truePeakDb: read(/\bPeak:\s*(-?[\d.]+)\s*dBFS/),
  };
}

/**
 * The gain (dB) that moves `integratedLufs` to `targetLufs`, reduced when
 * needed so the true peak stays at or below `peakCeilingDb`. Returns 0 for
 * silence or an unmeasurable mix (nothing sensible to normalise).
 */
export function computeNormalizationGainDb({
  integratedLufs,
  truePeakDb,
  targetLufs = DEFAULT_LOUDNESS_TARGET_LUFS,
  peakCeilingDb = DEFAULT_TRUE_PEAK_CEILING_DB,
}) {
  if (!Number.isFinite(integratedLufs) || integratedLufs <= -69) return 0;
  let gain = targetLufs - integratedLufs;
  if (Number.isFinite(truePeakDb)) {
    gain = Math.min(gain, peakCeilingDb - truePeakDb);
  }
  return Math.round(gain * 100) / 100;
}

/**
 * Measure an audio (or video) file on disk. `path` must be absolute (the
 * sidecar refuses relative inputs).
 */
export async function measureLoudness(path) {
  const output = await runFfmpeg([
    '-hide_banner',
    '-nostats',
    '-i', path,
    '-vn',
    '-af', 'ebur128=peak=true',
    '-f', 'null',
    '-',
  ]);
  return parseEbur128Summary(output);
}
