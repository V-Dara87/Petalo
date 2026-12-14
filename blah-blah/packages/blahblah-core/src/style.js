/**
 * Style Profiles: the measurable editing style of one or more References.
 *
 * Tools measure what numbers can hold (cut tempo, loudness, pauses); the
 * agent looks at the saved frames and fills the `look` part (subtitle look,
 * title and emphasis motion, music and sound-effect use). A profile keeps
 * numbers, rules and small frames for study, never the Reference itself.
 *
 * <Library>/styles/<name>/style.json, STYLE.md, sheet.jpg, waveform.png, frames/
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { atomicWriteFile } from './fsutil.js';
import { defaultLibraryDir, requireLibrary } from './library.js';
import { parseSilenceDetectLog } from './subtitles.js';
import { probeMedia, runFfmpeg, parseLoudnormJson, parseShowinfoTimes, writeContactSheet, extractFrame } from './media.js';

export const LOOK_FIELDS = {
  subtitles: 'font, weight, size (% of frame height), colour, outline/shadow, position, lines, how they appear',
  titles: 'section titles: look, position, how they enter and leave, how long they hold',
  emphasis: 'zoom punch-ins, shakes, pop-up words, colour flashes: what and how often',
  music: 'music under the voice: how loud, when it swells or stops, ducking',
  sfx: 'sound effects: where (cuts, pop-ups, jokes) and how often',
  layout: 'face cam, game footage, overlays: where things sit on screen',
};

const round = (n, d = 2) => (Number.isFinite(n) ? Math.round(n * 10 ** d) / 10 ** d : null);

function median(xs) {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

const slugName = (name) =>
  String(name || '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');

/** Cut tempo from scene-change times: shot lengths and cuts per minute. */
export function cutStats(cutTimes, duration, { hookSeconds = 60 } = {}) {
  const cuts = [...new Set(cutTimes.map((t) => round(t, 3)))].filter((t) => t > 0.05 && t < duration - 0.05).sort((a, b) => a - b);
  const bounds = [0, ...cuts, duration];
  const shots = bounds.slice(1).map((t, i) => t - bounds[i]).filter((x) => x > 0);
  const minutes = duration / 60;
  const hook = Math.min(hookSeconds, duration);
  return {
    cuts: cuts.length,
    cutsPerMinute: minutes > 0 ? round(cuts.length / minutes, 1) : null,
    hookCutsPerMinute: hook > 0 ? round(cuts.filter((t) => t < hook).length / (hook / 60), 1) : null,
    shotMedian: round(median(shots)),
    shotMean: shots.length ? round(shots.reduce((a, b) => a + b, 0) / shots.length) : null,
    shotShortest: shots.length ? round(Math.min(...shots)) : null,
    shotLongest: shots.length ? round(Math.max(...shots)) : null,
    times: cuts,
  };
}

/** How the voice paces: pauses per minute, their typical length, share of sound. */
export function pauseStats(silences, duration) {
  const lens = silences.map((s) => s.end - s.start).filter((x) => x > 0);
  const silent = lens.reduce((a, b) => a + b, 0);
  return {
    pausesPerMinute: duration > 0 ? round(lens.length / (duration / 60), 1) : null,
    pauseMedian: round(median(lens)),
    soundShare: duration > 0 ? round(1 - silent / duration) : null,
  };
}

/** Measures one video: cuts, loudness, pauses; optionally a waveform image. */
export async function measureStyle(file, { sceneThreshold = 0.3, pauseDb = -35, minPause = 0.3, waveformPath, ffmpegPath } = {}) {
  const info = await probeMedia(file);
  const parts = [];
  const maps = [];
  if (info.hasVideo) {
    parts.push(`[0:v]scale=320:-2,select='gt(scene,${sceneThreshold})',showinfo[v]`);
    maps.push('-map', '[v]', '-f', 'null', '-');
  }
  if (info.hasAudio) {
    if (waveformPath) {
      parts.push('[0:a]asplit[a1][a2]', `[a1]silencedetect=noise=${pauseDb}dB:d=${minPause},loudnorm=print_format=json[a]`, '[a2]showwavespic=s=1600x200:colors=0x5ad1ff[w]');
      maps.push('-map', '[a]', '-f', 'null', '-', '-map', '[w]', '-frames:v', '1', '-y', waveformPath);
    } else {
      parts.push(`[0:a]silencedetect=noise=${pauseDb}dB:d=${minPause},loudnorm=print_format=json[a]`);
      maps.push('-map', '[a]', '-f', 'null', '-');
    }
  }
  if (parts.length === 0) throw new Error(`"${file}" has no audio or video.`);
  const log = await runFfmpeg(['-i', file, '-filter_complex', parts.join(';'), ...maps], { ffmpegPath });
  return {
    file,
    duration: round(info.duration),
    width: info.width,
    height: info.height,
    cuts: info.hasVideo ? cutStats(parseShowinfoTimes(log), info.duration) : null,
    loudness: info.hasAudio ? parseLoudnormJson(log) : null,
    pauses: info.hasAudio ? pauseStats(parseSilenceDetectLog(log).silences, info.duration) : null,
  };
}

/** Pools several References into one set of numbers (weighted by length). */
export function combineMeasurements(list) {
  const total = list.reduce((a, m) => a + (m.duration || 0), 0) || 1;
  const avg = (get) => {
    const vals = list.map((m) => [get(m), m.duration || 0]).filter(([v]) => Number.isFinite(v));
    const w = vals.reduce((a, [, d]) => a + d, 0);
    return w > 0 ? round(vals.reduce((a, [v, d]) => a + v * d, 0) / w) : null;
  };
  return {
    duration: round(total),
    cutsPerMinute: avg((m) => m.cuts?.cutsPerMinute),
    hookCutsPerMinute: avg((m) => m.cuts?.hookCutsPerMinute),
    shotMedian: avg((m) => m.cuts?.shotMedian),
    loudnessLufs: avg((m) => m.loudness?.integratedLufs),
    loudnessRange: avg((m) => m.loudness?.lra),
    pausesPerMinute: avg((m) => m.pauses?.pausesPerMinute),
    pauseMedian: avg((m) => m.pauses?.pauseMedian),
    soundShare: avg((m) => m.pauses?.soundShare),
  };
}

function styleDir(libraryDir, name) {
  return path.join(libraryDir, 'styles', slugName(name));
}

function styleMarkdown(style) {
  const m = style.measured;
  const lines = [
    `# Style: ${style.name}`,
    '',
    `From ${style.references.length} Reference(s): ${style.references.map((r) => `${path.basename(r.file)} (${r.duration}s)`).join(', ')}.`,
    'The References themselves are not kept here: only these numbers, rules and study frames.',
    '',
    '## Measured',
    '',
    `- Cuts: ${m.cutsPerMinute ?? '?'} per minute (${m.hookCutsPerMinute ?? '?'} in the first minute); typical shot ${m.shotMedian ?? '?'} s`,
    `- Loudness: ${m.loudnessLufs ?? '?'} LUFS, range ${m.loudnessRange ?? '?'} LU`,
    `- Voice pacing: ${m.pausesPerMinute ?? '?'} pauses per minute, typical pause ${m.pauseMedian ?? '?'} s, sound ${m.soundShare != null ? Math.round(m.soundShare * 100) : '?'}% of the time`,
    '',
    '## Look',
    '',
  ];
  for (const [key, hint] of Object.entries(LOOK_FIELDS)) {
    const v = style.look?.[key];
    lines.push(`- **${key}**: ${v ? (typeof v === 'string' ? v : JSON.stringify(v)) : `_not filled yet_ (${hint})`}`);
  }
  if (style.rules?.length) lines.push('', '## Rules', '', ...style.rules.map((r) => `- ${r}`));
  lines.push('', '## Study material', '', '![sheet](sheet.jpg)', '');
  if (style.waveform) lines.push('![waveform](waveform.png)', '');
  if (style.frames?.length) lines.push(`Frames after cuts: ${style.frames.map((f) => `[${f.time}s](${f.file})`).join(', ')}`, '');
  return lines.join('\n');
}

/**
 * Measures the References and writes a Style Profile into the Library (a
 * proposal until library accept). An existing profile keeps its look/rules.
 */
export async function analyzeStyle({ name, files, libraryDir = defaultLibraryDir(), frames = 8, every } = {}) {
  await requireLibrary(libraryDir);
  if (!slugName(name)) throw new Error('A Style Profile needs a name.');
  if (!files?.length) throw new Error('Give at least one Reference video.');
  const dir = styleDir(libraryDir, name);
  await fs.mkdir(path.join(dir, 'frames'), { recursive: true });

  const measured = [];
  for (const [i, file] of files.entries()) {
    measured.push(await measureStyle(file, { waveformPath: i === 0 ? path.join(dir, 'waveform.png') : undefined }));
  }

  const first = measured[0];
  const sheetEvery = every ?? Math.max(2, first.duration / 30);
  const sheet = first.width ? await writeContactSheet(first.file, path.join(dir, 'sheet.jpg'), { duration: first.duration, every: sheetEvery, maxTiles: 30 }) : null;

  // Frames just after evenly spread cuts: where subtitles and titles are easiest to read.
  const frameList = [];
  const cutTimes = first.cuts?.times?.length ? first.cuts.times : Array.from({ length: frames }, (_, k) => ((k + 0.5) * first.duration) / frames);
  const pick = Array.from({ length: Math.min(frames, cutTimes.length) }, (_, k) => cutTimes[Math.floor((k * cutTimes.length) / Math.min(frames, cutTimes.length))]);
  if (first.width) {
    for (const t of pick) {
      const at = round(Math.min(first.duration - 0.05, t + 0.4));
      const file = `frames/${String(at).replace('.', '_')}.jpg`;
      await extractFrame(first.file, at, path.join(dir, file), { maxWidth: 960 });
      frameList.push({ time: at, file });
    }
  }

  const previous = await readStyle(name, { libraryDir }).catch(() => null);
  const style = {
    name: slugName(name),
    references: measured.map((m) => ({ file: m.file, duration: m.duration, width: m.width, height: m.height })),
    measured: combineMeasurements(measured),
    perReference: measured.map(({ cuts, ...rest }) => ({ ...rest, cuts: cuts ? { ...cuts, times: undefined } : null })),
    look: previous?.look ?? {},
    rules: previous?.rules ?? [],
    sheet: sheet ? { file: 'sheet.jpg', times: sheet.times, cols: sheet.cols } : null,
    waveform: first.loudness ? 'waveform.png' : null,
    frames: frameList,
    at: new Date().toISOString(),
  };
  await writeStyle(dir, style);
  return { dir, style };
}

async function writeStyle(dir, style) {
  await atomicWriteFile(path.join(dir, 'style.json'), JSON.stringify(style, null, 2));
  await atomicWriteFile(path.join(dir, 'STYLE.md'), styleMarkdown(style));
}

export async function readStyle(name, { libraryDir = defaultLibraryDir() } = {}) {
  const file = path.join(styleDir(libraryDir, name), 'style.json');
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') throw new Error(`No Style Profile "${name}". See: style list.`);
    throw err;
  }
}

export async function listStyles({ libraryDir = defaultLibraryDir() } = {}) {
  await requireLibrary(libraryDir);
  const out = [];
  for (const d of await fs.readdir(path.join(libraryDir, 'styles')).catch(() => [])) {
    try {
      const s = JSON.parse(await fs.readFile(path.join(libraryDir, 'styles', d, 'style.json'), 'utf8'));
      const filled = Object.keys(LOOK_FIELDS).filter((k) => s.look?.[k]);
      out.push({ name: s.name, references: s.references.length, measured: s.measured, lookFilled: filled });
    } catch {
      // not a profile
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Fills the agent-observed part: `look` fields (subtitles, titles, ...) and
 * `rules` (short sentences an edit should follow). Returns the updated style.
 */
export async function updateStyleLook(name, { look = {}, rules, libraryDir = defaultLibraryDir() } = {}) {
  const style = await readStyle(name, { libraryDir });
  for (const [key, value] of Object.entries(look)) {
    if (!(key in LOOK_FIELDS)) throw new Error(`Unknown look field "${key}". Use: ${Object.keys(LOOK_FIELDS).join(', ')}.`);
    if (value === null || value === '') delete style.look[key];
    else style.look[key] = value;
  }
  if (Array.isArray(rules)) style.rules = rules.map(String).filter(Boolean);
  await writeStyle(styleDir(libraryDir, name), style);
  return style;
}

/** Review issues: how an exported edit differs from a Style Profile's numbers. */
export function compareToStyle(own, style, { tolerance = 0.35 } = {}) {
  const issues = [];
  const want = style.measured || {};
  const check = (label, have, target, unit, advice) => {
    if (!Number.isFinite(have) || !Number.isFinite(target) || target === 0) return;
    const off = (have - target) / target;
    if (Math.abs(off) > tolerance) {
      issues.push({
        check: 'style',
        severity: 'info',
        message: `${label}: yours ${have}${unit}, style "${style.name}" ${target}${unit} (${off > 0 ? '+' : ''}${Math.round(off * 100)}%). ${advice(off)}`,
      });
    }
  };
  check('Typical shot length', own.cuts?.shotMedian, want.shotMedian, ' s', (o) => (o > 0 ? 'Cut more often.' : 'Hold shots longer.'));
  check('Cuts in the first minute', own.cuts?.hookCutsPerMinute, want.hookCutsPerMinute, '/min', (o) => (o < 0 ? 'Open with faster cuts.' : 'Calm the opening.'));
  check('Pauses per minute', own.pauses?.pausesPerMinute, want.pausesPerMinute, '/min', (o) => (o > 0 ? 'Tighten pauses (cut-silence).' : 'Leave more breathing room.'));
  check('Typical pause', own.pauses?.pauseMedian, want.pauseMedian, ' s', (o) => (o > 0 ? 'Pauses run long.' : 'Pauses are clipped short.'));
  return issues;
}
