/**
 * SRT import/export — pure functions, no UI/engine dependencies, per
 * step 2 of the subtitle-track implementation plan. Testable
 * independent of everything else the feature touches.
 *
 * SRT is the interchange format for SubtitleTrack.phrases (see
 * subtitleTrack.js) because it already matches the
 * `{ startTime, endTime, text }` shape and has an existing tooling
 * ecosystem — Whisper and other transcription tools output SRT.
 *
 * Word-level timing (`phrase.words`) is a BlahBlah-only extension.
 * Plain SRT carries no word timing, so `parseSrt` never populates
 * `words`, and `toSrt` never emits it — round-tripping a hand-authored
 * or externally-imported SRT file through parse -> export is lossless
 * for the fields SRT actually has, and silently drops `words`/
 * `emphasis`/`language` (BlahBlah-only fields) since those have no SRT
 * representation. Project-native persistence (project.json) keeps the
 * full phrase object including those fields; SRT is only ever the
 * exchange format at the edges (import/export), not the storage format.
 */
import { createPhrase } from './subtitleTrack.js';

// Hours may exceed 2 digits and the fraction may be 1-9 digits long. Standard SRT
// is milliseconds (3 digits), but we accept finer fractions so high-precision
// files round-trip without losing sub-millisecond timing.
const SRT_TIME_RE = /(\d{2,}):(\d{2}):(\d{2})[,.](\d{1,9})/;

/** Default number of fractional-second digits written by `toSrt` (6 = microseconds). */
export const DEFAULT_SRT_DIGITS = 6;
const SRT_TIMING_LINE_RE = new RegExp(
  `${SRT_TIME_RE.source}\\s*-->\\s*${SRT_TIME_RE.source}`
);

function srtTimeToSeconds(h, m, s, frac) {
  // `frac` is the digit string after the separator ("5" = .5s, "0405" = .0405s).
  const fraction = Number(`0.${frac}`);
  return Number(h) * 3600 + Number(m) * 60 + Number(s) + fraction;
}

function clampDigits(digits) {
  const n = Math.round(Number(digits));
  if (!Number.isFinite(n)) return DEFAULT_SRT_DIGITS;
  return Math.min(9, Math.max(0, n));
}

function secondsToSrtTime(totalSeconds, digits = DEFAULT_SRT_DIGITS) {
  const d = clampDigits(digits);
  const scale = 10 ** d;
  // Work in whole fraction-units so rounding can never produce "1000" ms
  // or a 60-second field (carry propagates through the integer maths).
  const totalUnits = Math.round(Math.max(0, Number(totalSeconds) || 0) * scale);
  const wholeSeconds = Math.floor(totalUnits / scale);
  const fracUnits = totalUnits - wholeSeconds * scale;
  const h = Math.floor(wholeSeconds / 3600);
  const m = Math.floor((wholeSeconds % 3600) / 60);
  const s = wholeSeconds % 60;
  const pad2 = (n) => String(n).padStart(2, '0');
  const base = `${pad2(h)}:${pad2(m)}:${pad2(s)}`;
  return d === 0 ? base : `${base},${String(fracUnits).padStart(d, '0')}`;
}

/**
 * Parse SRT text into an array of phrase objects (see
 * subtitleTrack.js's createPhrase for the shape). Tolerant of the usual
 * real-world SRT variations: CRLF or LF line endings, a `.` instead of
 * `,` before milliseconds, blank-line-separated blocks with or without
 * a trailing blank line, and a missing/non-numeric index line (some
 * transcription tools omit it or restart numbering — the index itself
 * isn't used for anything here, phrases are ordered by parse order and
 * then re-sorted by startTime like every other phrase mutation).
 *
 * Malformed blocks (no parseable timing line) are skipped rather than
 * throwing, so one bad block in an otherwise-good file doesn't lose the
 * rest of the import.
 */
export function parseSrt(srtText) {
  if (!srtText || typeof srtText !== 'string') return [];

  const normalized = srtText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const blocks = normalized.split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean);

  const phrases = [];
  for (const block of blocks) {
    const lines = block.split('\n');
    // Find the timing line — usually line 1 (after an index line), but
    // don't assume position; scan for whichever line actually matches.
    const timingLineIndex = lines.findIndex((l) => SRT_TIMING_LINE_RE.test(l));
    if (timingLineIndex === -1) continue;

    const match = lines[timingLineIndex].match(SRT_TIMING_LINE_RE);
    if (!match) continue;
    const [, h1, m1, s1, f1, h2, m2, s2, f2] = match;
    const startTime = srtTimeToSeconds(h1, m1, s1, f1);
    const endTime = srtTimeToSeconds(h2, m2, s2, f2);

    const text = lines
      .slice(timingLineIndex + 1)
      .join('\n')
      .trim();
    if (!text) continue;

    phrases.push(createPhrase({ startTime, endTime, text }));
  }

  return phrases.sort((a, b) => a.startTime - b.startTime);
}

/**
 * Serialize phrases to SRT text. Only the fields SRT actually
 * represents (timing + text) are emitted — `words`/`emphasis`/
 * `language` have no SRT equivalent and are dropped here (they live on
 * long-term in project.json, not in exported SRT). Multi-line phrase
 * text is preserved as-is inside a block.
 *
 * `options.digits` sets how many fractional-second digits are written
 * (default 6; 3 = classic millisecond SRT for strict players).
 */
export function toSrt(phrases, options = {}) {
  const digits = options.digits ?? DEFAULT_SRT_DIGITS;
  if (!phrases || phrases.length === 0) return '';

  const sorted = [...phrases].sort((a, b) => a.startTime - b.startTime);
  return sorted
    .map((phrase, i) => {
      const index = i + 1;
      const timing = `${secondsToSrtTime(phrase.startTime, digits)} --> ${secondsToSrtTime(phrase.endTime, digits)}`;
      return `${index}\n${timing}\n${phrase.text || ''}`;
    })
    .join('\n\n') + '\n';
}
const CJK = /[\u3000-\u30ff\u3400-\u9fff\uf900-\ufaff\uff00-\uffef\u1780-\u17ff]/;

function joinAccumulated(a, b) {
  if (!a) return b;
  // Japanese / Chinese / Khmer run on without spaces.
  return CJK.test(a.slice(-1)) || CJK.test(b[0]) ? a + b : `${a} ${b}`;
}

/**
 * SRT for uploading next to the exported video (YouTube, translators): times
 * are on the VIDEO's timeline (clip start + phrase time), phrases past the
 * clip's end are dropped or cut, and "add"-mode phrases carry the text they
 * accumulate onto, exactly as the viewer sees them. Milliseconds, the
 * precision players expect.
 *
 * (`toSrt` stays clip-relative so Export -> Import round-trips a clip.)
 */
export function toTimelineSrt(entity, component) {
  const clipStart = Number(entity?.startTime) || 0;
  const clipLen = Number(entity?.duration) > 0 ? Number(entity.duration) : Infinity;
  const phrases = [...(component?.phrases || [])].sort((a, b) => a.startTime - b.startTime);
  const cues = [];
  let accumulated = '';
  for (const ph of phrases) {
    const text = String(ph.text || '').trim();
    if (!text) continue;
    accumulated = ph.mode === 'add' || component?.displayMode === 'add' ? joinAccumulated(accumulated, text) : text;
    if (ph.startTime >= clipLen) continue;
    cues.push({ start: clipStart + ph.startTime, end: clipStart + Math.min(ph.endTime, clipLen), text: accumulated });
  }
  for (let i = 0; i < cues.length - 1; i++) {
    if (cues[i].end > cues[i + 1].start) cues[i].end = Math.max(cues[i].start + 0.01, cues[i + 1].start - 0.001);
  }
  if (cues.length === 0) return '';
  return cues
    .map((c, i) => `${i + 1}\n${secondsToSrtTime(c.start, 3)} --> ${secondsToSrtTime(c.end, 3)}\n${c.text}`)
    .join('\n\n') + '\n';
}
