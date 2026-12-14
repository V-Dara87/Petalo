/**
 * Review: lets an agent (and the user) see a finished edit.
 *
 * With an exported video it runs the Quality Check on the real output
 * (loudness, long pauses, black frames) and writes a contact sheet of
 * frames. Without one it still checks the project itself (subtitles,
 * clip structure). Results go to <project>/.blahblah-review/<stamp>/ as
 * report.json, REPORT.md and the sheet images.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { atomicWriteFile } from './fsutil.js';
import { loadProject } from './project.js';
import { findProjectProblems } from './validate.js';
import { findChildrenOutsideParent } from './timeline.js';
import { collectSubtitleCues, parseSilenceDetectLog } from './subtitles.js';
import {
  probeMedia,
  runFfmpeg,
  parseLoudnormJson,
  parseBlackDetect,
  contactSheetPlan,
  contactSheetFilter,
  writeContactSheet,
} from './media.js';

export const REVIEW_DIR = '.blahblah-review';

export const DEFAULT_REVIEW_LIMITS = {
  targetLufs: -14,
  lufsTolerance: 1,
  maxTruePeakDb: -1,
  longPauseSeconds: 1.5,
  pauseNoiseDb: -45,
  blackMinSeconds: 0.5,
  subtitleMaxUnits: 28,
  subtitleMaxUnitsPerSecond: 12,
  subtitleMinSeconds: 0.4,
};

/** Display width of text: full-width (CJK, kana, full-width forms) = 1, others ~0.55. */
export function textUnits(text) {
  let units = 0;
  for (const ch of String(text ?? '')) {
    const cp = ch.codePointAt(0);
    const wide =
      (cp >= 0x1100 && cp <= 0x115f) ||
      (cp >= 0x2e80 && cp <= 0xa4cf) ||
      (cp >= 0xac00 && cp <= 0xd7a3) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0xfe30 && cp <= 0xfe4f) ||
      (cp >= 0xff00 && cp <= 0xff60) ||
      (cp >= 0xffe0 && cp <= 0xffe6) ||
      cp >= 0x1f300;
    units += wide ? 1 : ch.trim() ? 0.55 : 0.3;
  }
  return Math.round(units * 10) / 10;
}

const fmtTime = (s) => {
  const t = Math.max(0, Number(s) || 0);
  const m = Math.floor(t / 60);
  return `${m}:${(t - m * 60).toFixed(1).padStart(4, '0')}`;
};

/** Subtitle cues that are too long for one line, too fast to read, or flash by. */
export function findSubtitleIssues(project, limits = {}) {
  const L = { ...DEFAULT_REVIEW_LIMITS, ...limits };
  const issues = [];
  for (const cue of collectSubtitleCues(project)) {
    const dur = cue.end - cue.start;
    const lines = cue.text.split(/\r?\n/);
    const widest = Math.max(...lines.map(textUnits));
    const total = lines.reduce((n, l) => n + textUnits(l), 0);
    const at = `${fmtTime(cue.start)} "${cue.text.replace(/\s+/g, ' ').slice(0, 30)}"`;
    if (widest > L.subtitleMaxUnits * 2) {
      issues.push({ check: 'subtitle-too-long', severity: 'warn', time: cue.start, message: `${at}: ${widest} characters wide, 3 or more lines at ${L.subtitleMaxUnits} per line; split it into two subtitles.` });
    } else if (widest > L.subtitleMaxUnits) {
      issues.push({ check: 'subtitle-wraps', severity: 'info', time: cue.start, message: `${at}: ${widest} characters wide, wraps to 2 lines at ${L.subtitleMaxUnits} per line.` });
    }
    if (dur < L.subtitleMinSeconds) {
      issues.push({ check: 'subtitle-flash', severity: 'warn', time: cue.start, message: `${at}: shown only ${dur.toFixed(2)}s.` });
    } else if (total / dur > L.subtitleMaxUnitsPerSecond) {
      issues.push({ check: 'subtitle-too-fast', severity: 'info', time: cue.start, message: `${at}: ${(total / dur).toFixed(1)} characters/s (limit ${L.subtitleMaxUnitsPerSecond}); hard to read in time.` });
    }
  }
  return issues;
}

/** Checks on project.json alone (no export needed). */
export function reviewProjectStructure(project, limits = {}) {
  const issues = [];
  for (const p of findProjectProblems(project)) {
    issues.push({ check: 'project-shape', severity: 'error', message: p });
  }
  for (const c of findChildrenOutsideParent(project)) {
    issues.push({
      check: 'child-outside-parent',
      severity: 'warn',
      message: `${c.name || c.id}: ${c.problem}${c.parentName ? ` of "${c.parentName}"` : ''} (silent/invisible there; timeline check --fix).`,
    });
  }
  issues.push(...findSubtitleIssues(project, limits));
  return issues;
}

/** Quality Check issues from the measurements of an exported video. */
export function judgeMeasurements({ loudness, pauses = [], black = [], duration = 0 }, limits = {}) {
  const L = { ...DEFAULT_REVIEW_LIMITS, ...limits };
  const issues = [];
  if (loudness?.integratedLufs != null) {
    const off = loudness.integratedLufs - L.targetLufs;
    if (Math.abs(off) > L.lufsTolerance) {
      issues.push({
        check: 'loudness',
        severity: 'warn',
        message: `Loudness is ${loudness.integratedLufs.toFixed(1)} LUFS; YouTube target is ${L.targetLufs} (${off > 0 ? 'too loud' : 'too quiet'} by ${Math.abs(off).toFixed(1)} dB). Export with "-14 LUFS (YouTube)".`,
      });
    }
  }
  if (loudness?.truePeakDb != null && loudness.truePeakDb > L.maxTruePeakDb) {
    issues.push({ check: 'true-peak', severity: 'warn', message: `True peak ${loudness.truePeakDb.toFixed(1)} dBTP is above ${L.maxTruePeakDb}; it may clip.` });
  }
  for (const p of pauses) {
    const len = p.end - p.start;
    if (len >= L.longPauseSeconds) {
      issues.push({ check: 'long-pause', severity: 'info', time: p.start, message: `${fmtTime(p.start)}–${fmtTime(p.end)}: ${len.toFixed(1)}s with almost no sound.` });
    }
  }
  for (const b of black) {
    const edge = b.start < 0.05 || (duration && b.end > duration - 0.05);
    issues.push({
      check: 'black-frames',
      severity: edge ? 'info' : 'warn',
      time: b.start,
      message: `${fmtTime(b.start)}–${fmtTime(b.end)}: black screen for ${b.duration.toFixed(1)}s${edge ? ' (at the start or end)' : ''}.`,
    });
  }
  return issues;
}

/** One decode of the video: loudness, pauses, black frames and the contact sheet. */
export async function measureVideo(videoPath, { sheetPath, every = 10, limits = {}, ffmpegPath } = {}) {
  const L = { ...DEFAULT_REVIEW_LIMITS, ...limits };
  const info = await probeMedia(videoPath);
  const parts = [];
  const maps = [];
  const plan = info.hasVideo && sheetPath ? contactSheetPlan(info.duration, { every }) : null;
  if (info.hasAudio) {
    parts.push(`[0:a]silencedetect=noise=${L.pauseNoiseDb}dB:d=${L.longPauseSeconds},loudnorm=print_format=json[aout]`);
    maps.push('-map', '[aout]', '-f', 'null', '-');
  }
  if (info.hasVideo) {
    if (plan) {
      parts.push(`[0:v]split[v1][v2]`, `[v1]scale=320:-2,blackdetect=d=${L.blackMinSeconds}:pix_th=0.10[vout]`, `[v2]${contactSheetFilter(plan)}[sheet]`);
      maps.push('-map', '[vout]', '-f', 'null', '-', '-map', '[sheet]', '-frames:v', '1', '-q:v', '3', '-y', sheetPath);
    } else {
      parts.push(`[0:v]scale=320:-2,blackdetect=d=${L.blackMinSeconds}:pix_th=0.10[vout]`);
      maps.push('-map', '[vout]', '-f', 'null', '-');
    }
  }
  if (parts.length === 0) throw new Error(`"${videoPath}" has no audio or video.`);
  const log = await runFfmpeg(['-i', videoPath, '-filter_complex', parts.join(';'), ...maps], { ffmpegPath });
  return {
    info,
    loudness: info.hasAudio ? parseLoudnormJson(log) : null,
    pauses: info.hasAudio ? parseSilenceDetectLog(log).silences : [],
    black: info.hasVideo ? parseBlackDetect(log) : [],
    sheet: plan ? { path: sheetPath, times: plan.times, cols: plan.cols } : null,
  };
}

function stampNow(d = new Date()) {
  return d.toISOString().replace(/[-:.]/g, '');
}

function reportMarkdown(r) {
  const lines = [`# Review — ${r.project}`, '', `Made: ${r.at}`, ''];
  if (r.video) {
    lines.push(`Video: ${r.video.path} (${r.video.duration.toFixed(1)}s)`);
    if (r.loudness) lines.push(`Loudness: ${r.loudness.integratedLufs} LUFS, true peak ${r.loudness.truePeakDb} dBTP, range ${r.loudness.lra} LU`);
  } else {
    lines.push('No video given: only the project itself was checked. Export, then run review --video <file> to check the result.');
  }
  lines.push('');
  const by = (s) => r.issues.filter((i) => i.severity === s);
  lines.push(`## Issues: ${by('error').length} error, ${by('warn').length} warning, ${by('info').length} note`, '');
  if (r.issues.length === 0) lines.push('None found.');
  for (const sev of ['error', 'warn', 'info']) {
    for (const i of by(sev)) lines.push(`- **${sev}** [${i.check}] ${i.message}`);
  }
  for (const [title, sheet] of [['Contact sheet', r.sheet], ['Reference sheet', r.referenceSheet]]) {
    if (!sheet) continue;
    lines.push('', `## ${title}`, '', `![${title}](${path.basename(sheet.path)})`, '');
    lines.push(`Tiles left to right, top to bottom, ${sheet.cols} per row; tile n shows the frame at about: ${sheet.times.map(fmtTime).join(', ')}`);
  }
  if (r.extra?.length) lines.push('', ...r.extra);
  lines.push('', 'Next: look at the sheet(s) yourself, fix what matters, then ask the user to check with Notes.');
  return lines.join('\n') + '\n';
}

/**
 * Runs the review and writes it to disk. Returns the report object
 * (also in report.json) with `dir` and `markdownPath`.
 * `extend(report)` may add checks (style comparison) before it is written.
 */
export async function runReview(projectDir, { video, reference, every = 10, limits = {}, outDir, extend } = {}) {
  const { project } = await loadProject(projectDir);
  const dir = outDir || path.join(projectDir, REVIEW_DIR, stampNow());
  await fs.mkdir(dir, { recursive: true });

  const report = {
    project: project.name || path.basename(projectDir),
    at: new Date().toISOString(),
    dir,
    limits: { ...DEFAULT_REVIEW_LIMITS, ...limits },
    video: null,
    loudness: null,
    sheet: null,
    referenceSheet: null,
    issues: reviewProjectStructure(project, limits),
    extra: [],
  };

  if (video) {
    const videoPath = path.resolve(projectDir, video);
    const m = await measureVideo(videoPath, { sheetPath: path.join(dir, 'sheet.jpg'), every, limits });
    report.video = { path: videoPath, duration: m.info.duration, width: m.info.width, height: m.info.height };
    report.loudness = m.loudness;
    report.sheet = m.sheet;
    report.pauses = m.pauses;
    report.black = m.black;
    report.issues.push(...judgeMeasurements({ ...m, duration: m.info.duration }, limits));
  }

  if (reference) {
    const refPath = path.resolve(projectDir, reference);
    const info = await probeMedia(refPath);
    if (info.hasVideo && info.duration > 0.2) {
      const plan = await writeContactSheet(refPath, path.join(dir, 'reference-sheet.jpg'), { duration: info.duration, every });
      report.referenceSheet = { path: path.join(dir, 'reference-sheet.jpg'), times: plan.times, cols: plan.cols, source: refPath };
    } else {
      report.referenceSheet = null;
      report.extra.push(`Reference image: ${refPath} (open it next to the contact sheet).`);
    }
  }

  if (extend) await extend(report);

  const order = { error: 0, warn: 1, info: 2 };
  report.issues.sort((a, b) => order[a.severity] - order[b.severity] || (a.time ?? 0) - (b.time ?? 0));
  report.markdownPath = path.join(dir, 'REPORT.md');
  await atomicWriteFile(path.join(dir, 'report.json'), JSON.stringify(report, null, 2));
  await atomicWriteFile(report.markdownPath, reportMarkdown(report));
  return report;
}
