/** Small ffmpeg / ffprobe helpers shared by review and style analysis. */
import { execFile } from 'node:child_process';

/** Runs ffmpeg and resolves with its stderr (where its filters log). */
export function runFfmpeg(args, { ffmpegPath = 'ffmpeg', maxBuffer = 64 * 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    execFile(ffmpegPath, ['-hide_banner', '-nostats', ...args], { maxBuffer, windowsHide: true }, (err, _stdout, stderr) => {
      if (err) {
        const tail = String(stderr || '').trim().split(/\r?\n/).slice(-4).join('\n');
        reject(new Error(`ffmpeg failed: ${tail || err.message}`));
      } else {
        resolve(String(stderr || ''));
      }
    });
  });
}

/** { duration, hasVideo, hasAudio, width, height, fps } of a media file. */
export function probeMedia(file, { ffprobePath = 'ffprobe' } = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      ffprobePath,
      ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,width,height,avg_frame_rate', '-of', 'json', file],
      { windowsHide: true },
      (err, stdout) => {
        if (err) return reject(new Error(`Cannot read "${file}": ${err.message}`));
        let info;
        try {
          info = JSON.parse(stdout);
        } catch {
          return reject(new Error(`ffprobe gave no readable answer for "${file}".`));
        }
        const streams = info.streams || [];
        const video = streams.find((s) => s.codec_type === 'video');
        const [n, d] = String(video?.avg_frame_rate || '0/1').split('/').map(Number);
        resolve({
          duration: Number(info.format?.duration) || 0,
          hasVideo: Boolean(video),
          hasAudio: streams.some((s) => s.codec_type === 'audio'),
          width: video?.width || 0,
          height: video?.height || 0,
          fps: d ? n / d : 0,
        });
      }
    );
  });
}

/** The JSON block loudnorm prints with print_format=json. */
export function parseLoudnormJson(log) {
  const text = String(log ?? '');
  const start = text.lastIndexOf('"input_i"');
  if (start < 0) return null;
  const open = text.lastIndexOf('{', start);
  const close = text.indexOf('}', start);
  if (open < 0 || close < 0) return null;
  try {
    const j = JSON.parse(text.slice(open, close + 1));
    const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
    return { integratedLufs: num(j.input_i), truePeakDb: num(j.input_tp), lra: num(j.input_lra) };
  } catch {
    return null;
  }
}

/** blackdetect lines -> [{ start, end, duration }]. */
export function parseBlackDetect(log) {
  const out = [];
  const re = /black_start:\s*(-?[\d.]+)\s+black_end:\s*(-?[\d.]+)\s+black_duration:\s*([\d.]+)/g;
  let m;
  while ((m = re.exec(String(log ?? '')))) {
    out.push({ start: Number(m[1]), end: Number(m[2]), duration: Number(m[3]) });
  }
  return out;
}

/** Frame times from `showinfo` lines (pts_time:...). */
export function parseShowinfoTimes(log) {
  const out = [];
  const re = /\[Parsed_showinfo[^\]]*\][^\n]*?pts_time:\s*([\d.]+)/g;
  let m;
  while ((m = re.exec(String(log ?? '')))) out.push(Number(m[1]));
  return out;
}

/**
 * Picks the sampling step and grid for a contact sheet of a `duration`
 * seconds video: at most `maxTiles` tiles, never closer than `every`.
 */
export function contactSheetPlan(duration, { every = 10, maxTiles = 40, cols = 5 } = {}) {
  const step = Math.max(Number(every) || 10, duration / maxTiles, 0.5);
  const tiles = Math.max(1, Math.min(maxTiles, Math.ceil(duration / step)));
  const rows = Math.ceil(tiles / cols);
  // The fps filter samples each step around its middle.
  const times = Array.from({ length: tiles }, (_, i) => Math.round(Math.min(duration, (i + 0.5) * step) * 100) / 100);
  return { step, cols: Math.min(cols, tiles), rows, times };
}

/** ffmpeg filter that turns a video stream into one contact-sheet image. */
export function contactSheetFilter(plan, { tileWidth = 384 } = {}) {
  return `fps=1/${plan.step.toFixed(4)},scale=${tileWidth}:-2,tile=${plan.cols}x${plan.rows}:padding=4:margin=4`;
}

/** Writes a contact sheet of `file` to `outPath`; returns the plan (tile times). */
export async function writeContactSheet(file, outPath, { duration, every, maxTiles, cols, tileWidth, ffmpegPath } = {}) {
  const dur = duration ?? (await probeMedia(file)).duration;
  const plan = contactSheetPlan(dur, { every, maxTiles, cols });
  await runFfmpeg(['-y', '-i', file, '-an', '-vf', contactSheetFilter(plan, { tileWidth }), '-frames:v', '1', '-q:v', '3', outPath], { ffmpegPath });
  return plan;
}

/** One frame of a video as PNG (for looking at a Reference moment closely). */
export async function extractFrame(file, time, outPath, { maxWidth = 1920, ffmpegPath } = {}) {
  await runFfmpeg(['-y', '-ss', String(Math.max(0, Number(time) || 0)), '-i', file, '-frames:v', '1',
    '-vf', `scale='min(${maxWidth},iw)':-2`, outPath], { ffmpegPath });
  return outPath;
}
