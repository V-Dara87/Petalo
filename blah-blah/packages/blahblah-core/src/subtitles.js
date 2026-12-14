import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createDefaultTransform, findEntity, requireTrack } from './entities.js';

const execFileAsync = promisify(execFile);

export function createSubtitleTrackComponent(overrides = {}) {
  return {
    type: 'SubtitleTrack',
    phrases: [],
    timingMode: 'range',
    displayMode: 'set',
    ...overrides,
  };
}

export function createSubtitlePhrase({
  startTime,
  endTime,
  text,
  words,
  emphasis,
  language,
  id,
} = {}) {
  const start = Number(startTime);
  const end = Number(endTime);
  const cleanText = String(text ?? '').trim();

  if (!Number.isFinite(start) || start < 0) {
    throw new Error(`Phrase startTime must be a number >= 0 (got ${JSON.stringify(startTime)}).`);
  }
  if (!Number.isFinite(end) || end <= start) {
    throw new Error(`Phrase endTime (${endTime}) must be > startTime (${startTime}).`);
  }
  if (!cleanText) {
    throw new Error('Phrase text must be a non-empty string.');
  }

  const phrase = {
    id: id || `phrase-${crypto.randomUUID()}`,
    startTime: Number(start.toFixed(6)),
    endTime: Number(end.toFixed(6)),
    text: cleanText,
  };

  if (Array.isArray(words) && words.length > 0) phrase.words = words;
  if (emphasis !== undefined) phrase.emphasis = Boolean(emphasis);
  if (language) phrase.language = String(language).trim();
  return phrase;
}

function parseSrtTimestamp(ts) {
  const match = String(ts ?? '')
    .trim()
    .match(/^(\d{1,}):(\d{2}):(\d{2})[,.](\d{1,9})$/);
  if (!match) return NaN;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  const fraction = Number(`0.${match[4]}`);
  return hours * 3600 + minutes * 60 + seconds + fraction;
}

/**
 * Parses an SRT string into `{ startTime, endTime, text }` objects.
 */
export function parseSrtSubtitles(srtText) {
  const normalized = String(srtText ?? '').replace(/\r\n/g, '\n').trim();
  if (!normalized) return [];

  const blocks = normalized.split(/\n{2,}/);
  const out = [];

  for (const block of blocks) {
    const lines = block.split('\n').map((l) => l.trimEnd());
    if (lines.length < 2) continue;

    let timeLineIdx = 0;
    if (/^\d+$/.test(lines[0].trim())) {
      timeLineIdx = 1;
    }
    const timeLine = lines[timeLineIdx] || '';
    const timeParts = timeLine.split(/\s*-->\s*/);
    if (timeParts.length !== 2) continue;

    const startTime = parseSrtTimestamp(timeParts[0]);
    const endTime = parseSrtTimestamp(timeParts[1].split(/\s+/)[0]);
    const text = lines
      .slice(timeLineIdx + 1)
      .join('\n')
      .trim();

    if (Number.isFinite(startTime) && Number.isFinite(endTime) && endTime > startTime && text) {
      out.push({ startTime, endTime, text });
    }
  }

  return out;
}

function normalizePhraseInputs({ phrases, srt }) {
  const rawList = Array.isArray(phrases)
    ? phrases
    : typeof srt === 'string'
      ? parseSrtSubtitles(srt)
      : null;

  if (!rawList) {
    throw new Error('Provide either a `phrases` array or an `srt` string.');
  }

  return rawList.map((item) =>
    createSubtitlePhrase({
      id: item?.id,
      startTime: item?.startTime ?? item?.start,
      endTime: item?.endTime ?? item?.end,
      text: item?.text,
      words: item?.words,
      emphasis: item?.emphasis,
      language: item?.language,
    })
  );
}

function getOrCreateSubtitleComponent(entity) {
  if (!Array.isArray(entity.components)) {
    entity.components = [];
  }
  let comp = entity.components.find((c) => c?.type === 'SubtitleTrack');
  if (!comp) {
    comp = createSubtitleTrackComponent();
    entity.components.push(comp);
  }
  if (!Array.isArray(comp.phrases)) {
    comp.phrases = [];
  }
  return comp;
}

function tokenizeSubtitleText(text, language) {
  const clean = String(text ?? '').trim();
  if (!clean) return [];

  // Intl.Segmenter natively segments Khmer, Japanese, Chinese, etc. without spaces.
  if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
    const locale = language || (/\p{Script=Khmer}/u.test(clean) ? 'km' : 'en');
    const segmenter = new Intl.Segmenter(locale, { granularity: 'word' });
    const tokens = [];
    for (const seg of segmenter.segment(clean)) {
      const val = seg.segment.trim();
      if (!val) continue;
      if (seg.isWordLike) {
        tokens.push(val);
      } else if (tokens.length > 0 && /^[,.;:!?។៕៖ៗ…)\]]+$/.test(val)) {
        // Attach trailing punctuation to the preceding word.
        tokens[tokens.length - 1] += val;
      }
    }
    if (tokens.length > 0) return tokens;
  }

  return clean.split(/[\s\u200b]+/).filter(Boolean);
}

/**
 * Splits phrases into shorter word-by-word or N-word chunks.
 * Uses explicit `words` timings when present, or distributes phrase duration
 * proportionally by character weight.
 */
export function splitPhrasesIntoShortChunks(
  phrases,
  { granularity = 'phrase', maxWords } = {}
) {
  if (!Array.isArray(phrases) || granularity === 'phrase') return phrases;
  if (granularity !== 'short' && granularity !== 'word') {
    throw new Error(`Invalid granularity "${granularity}". Use "phrase", "short", or "word".`);
  }

  const chunkSize =
    Number.isFinite(Number(maxWords)) && Number(maxWords) >= 1
      ? Math.floor(Number(maxWords))
      : granularity === 'word'
        ? 1
        : 3;

  const out = [];
  for (const phrase of phrases) {
    if (Array.isArray(phrase.words) && phrase.words.length > 0) {
      for (let i = 0; i < phrase.words.length; i += chunkSize) {
        const group = phrase.words.slice(i, i + chunkSize);
        const startTime = Number(group[0].start ?? group[0].startTime ?? phrase.startTime);
        const endTime = Number(group[group.length - 1].end ?? group[group.length - 1].endTime ?? phrase.endTime);
        const text = group.map((w) => w.word).join(' ').trim();
        if (text && endTime > startTime) {
          out.push(
            createSubtitlePhrase({
              startTime,
              endTime,
              text,
              emphasis: phrase.emphasis,
              language: phrase.language,
            })
          );
        }
      }
      continue;
    }

    const tokens = tokenizeSubtitleText(phrase.text, phrase.language);
    if (tokens.length <= chunkSize) {
      out.push(phrase);
      continue;
    }

    const groups = [];
    for (let i = 0; i < tokens.length; i += chunkSize) {
      const slice = tokens.slice(i, i + chunkSize);
      // Khmer words have no spaces between adjacent Khmer words, but keep spaces around Latin/ASCII words.
      let joined = slice[0] || '';
      for (let j = 1; j < slice.length; j += 1) {
        const prevKhmer = /\p{Script=Khmer}$/u.test(joined);
        const nextKhmer = /^\p{Script=Khmer}/u.test(slice[j]);
        joined += prevKhmer && nextKhmer ? slice[j] : ` ${slice[j]}`;
      }
      groups.push(joined);
    }

    const totalWeight = groups.reduce((sum, g) => sum + Math.max(1, g.length), 0);
    const totalDur = phrase.endTime - phrase.startTime;
    let cursor = phrase.startTime;

    for (let i = 0; i < groups.length; i += 1) {
      const weight = Math.max(1, groups[i].length);
      const isLast = i === groups.length - 1;
      const nextEnd = isLast
        ? phrase.endTime
        : Math.min(phrase.endTime, cursor + totalDur * (weight / totalWeight));
      if (nextEnd > cursor + 0.02) {
        out.push(
          createSubtitlePhrase({
            startTime: cursor,
            endTime: nextEnd,
            text: groups[i],
            emphasis: phrase.emphasis,
            language: phrase.language,
          })
        );
      }
      cursor = nextEnd;
    }
  }

  return out;
}

/**
 * Parses ffmpeg `silencedetect` stderr into `{ duration, silences, speechSpans }`.
 */
export function parseSilenceDetectLog(log, { minSpeechSeconds = 0.15 } = {}) {
  const text = String(log ?? '');
  let duration = 0;
  const durMatch = text.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  if (durMatch) {
    duration = Number(durMatch[1]) * 3600 + Number(durMatch[2]) * 60 + Number(durMatch[3]);
  }

  const silences = [];
  let openStart = null;
  let lastEnd = 0;

  for (const line of text.split(/\r?\n/)) {
    const startMatch = line.match(/silence_start:\s*(-?\d+(?:\.\d+)?)/);
    if (startMatch) {
      const start = Math.max(0, Number(startMatch[1]));
      if (openStart !== null && start > openStart) {
        silences.push({ start: openStart, end: start });
      }
      openStart = start;
      continue;
    }
    const endMatch = line.match(/silence_end:\s*(-?\d+(?:\.\d+)?)/);
    if (endMatch) {
      const end = Math.max(0, Number(endMatch[1]));
      lastEnd = Math.max(lastEnd, end);
      if (openStart !== null) {
        if (end > openStart) silences.push({ start: openStart, end });
        openStart = null;
      }
    }
  }

  if (openStart !== null && duration > openStart) {
    silences.push({ start: openStart, end: duration });
  }

  const totalDuration = duration || lastEnd;
  const speechSpans = [];
  let cursor = 0;
  for (const s of silences) {
    if (s.start - cursor >= minSpeechSeconds) {
      speechSpans.push({
        start: Number(cursor.toFixed(3)),
        end: Number(s.start.toFixed(3)),
      });
    }
    cursor = Math.max(cursor, s.end);
  }
  if (totalDuration - cursor >= minSpeechSeconds) {
    speechSpans.push({
      start: Number(cursor.toFixed(3)),
      end: Number(totalDuration.toFixed(3)),
    });
  }

  return { duration: Number(totalDuration.toFixed(3)), silences, speechSpans };
}

/**
 * Runs ffmpeg `silencedetect` on a media file to extract exact physical speech spans.
 */
export async function analyzeAudioSpeechSpans(
  mediaPath,
  {
    startTime = 0,
    duration,
    noiseDb = -32,
    minSilenceSeconds = 0.25,
    minSpeechSeconds = 0.15,
    voiceOnly = true,
    ffmpegPath = 'ffmpeg',
  } = {}
) {
  if (!mediaPath) {
    throw new Error('mediaPath is required.');
  }

  const args = ['-hide_banner', '-nostats'];
  if (Number(startTime) > 0) {
    args.push('-ss', String(Number(startTime)));
  }
  if (duration !== undefined && Number(duration) > 0) {
    args.push('-t', String(Number(duration)));
  }
  const filterChain = voiceOnly
    ? `highpass=f=300,lowpass=f=3400,silencedetect=noise=${Number(noiseDb)}dB:d=${Number(minSilenceSeconds)}`
    : `silencedetect=noise=${Number(noiseDb)}dB:d=${Number(minSilenceSeconds)}`;

  args.push(
    '-i',
    mediaPath,
    '-vn',
    '-af',
    filterChain,
    '-f',
    'null',
    '-'
  );

  // ffmpeg writes silencedetect output to stderr.
  const { stderr } = await execFileAsync(ffmpegPath, args, { maxBuffer: 10 * 1024 * 1024 });
  const parsed = parseSilenceDetectLog(stderr, { minSpeechSeconds });
  if (duration !== undefined && Number(duration) > 0) {
    const windowDur = Number(duration);
    parsed.duration = Number(Math.min(parsed.duration || windowDur, windowDur).toFixed(3));
    parsed.speechSpans = parsed.speechSpans
      .map((s) => ({
        start: s.start,
        end: Number(Math.min(s.end, windowDur).toFixed(3)),
      }))
      .filter((s) => s.end - s.start >= minSpeechSeconds);
  }
  return parsed;
}

/**
 * Computes an RMS energy curve (one value per `frameMs` window) from 16-bit signed PCM.
 */
export function computeRmsEnergyCurve(pcmBuffer, { sampleRate = 16000, frameMs = 20 } = {}) {
  if (!pcmBuffer || pcmBuffer.length < 2) return [];
  const samplesPerFrame = Math.max(1, Math.floor((sampleRate * frameMs) / 1000));
  const totalSamples = Math.floor(pcmBuffer.length / 2);
  const view = new DataView(pcmBuffer.buffer, pcmBuffer.byteOffset, totalSamples * 2);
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
 * Snaps internal boundaries between adjacent phrases (where prev.endTime ~= next.startTime)
 * to the lowest RMS energy valley within `±windowSeconds`.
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
    // Only snap shared/tight boundaries (gap <= 0.1s). Pause boundaries are already anchored by silencedetect.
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

    const snapped = Number((bestIdx * frameSeconds).toFixed(6));
    if (snapped > minTime && snapped < maxTime) {
      prev.endTime = snapped;
      next.startTime = snapped;
    }
  }

  return out;
}

/**
 * Extracts a voice-band-filtered 16 kHz mono PCM stream via ffmpeg and snaps
 * phrase boundaries to local acoustic energy valleys.
 */
export async function snapSubtitlesToAudio(
  mediaPath,
  phrases,
  {
    startTime = 0,
    duration,
    voiceOnly = true,
    windowSeconds = 0.25,
    minPhraseSeconds = 0.12,
    ffmpegPath = 'ffmpeg',
  } = {}
) {
  if (!mediaPath || !Array.isArray(phrases) || phrases.length < 2) {
    return phrases;
  }

  const maxPhraseEnd = phrases.reduce((m, p) => Math.max(m, Number(p.endTime) || 0), 0);
  const windowDur = duration !== undefined && Number(duration) > 0 ? Number(duration) : maxPhraseEnd + 0.5;

  const args = ['-hide_banner', '-nostats'];
  if (Number(startTime) > 0) {
    args.push('-ss', String(Number(startTime)));
  }
  if (windowDur > 0) {
    args.push('-t', String(windowDur));
  }
  args.push('-i', mediaPath, '-vn');
  if (voiceOnly) {
    args.push('-af', 'highpass=f=300,lowpass=f=3400');
  }
  args.push('-ac', '1', '-ar', '16000', '-f', 's16le', '-');

  const { stdout } = await execFileAsync(ffmpegPath, args, {
    encoding: 'buffer',
    maxBuffer: 64 * 1024 * 1024,
  });

  const curve = computeRmsEnergyCurve(stdout, { sampleRate: 16000, frameMs: 20 });
  return snapPhrasesToEnergyValleys(phrases, curve, {
    frameSeconds: 0.02,
    windowSeconds,
    minPhraseSeconds,
  });
}

/**
 * Sets or appends subtitle phrases on an existing entity (by `entityId`), or
 * creates a new subtitle entity on `trackId` when `entityId` is omitted.
 */
export function setSubtitles(
  project,
  {
    entityId,
    phrases,
    srt,
    mode = 'replace',
    granularity = 'phrase',
    maxWords,
    trackId,
    name = 'Subtitles',
    startTime = 0,
    duration,
  } = {}
) {
  if (mode !== 'replace' && mode !== 'append') {
    throw new Error(`Invalid subtitle mode "${mode}". Use "replace" or "append".`);
  }

  const parsedPhrases = normalizePhraseInputs({ phrases, srt });
  const normalized = splitPhrasesIntoShortChunks(parsedPhrases, { granularity, maxWords });
  let entity;

  if (entityId) {
    entity = findEntity(project, entityId);
    if (!entity) {
      throw new Error(`Entity "${entityId}" not found.`);
    }
  } else {
    const resolvedTrackId = trackId || project.tracks?.[0]?.id;
    if (!resolvedTrackId) {
      throw new Error('Project has no tracks. Add a track first or pass trackId.');
    }
    requireTrack(project, resolvedTrackId);

    const maxEnd = normalized.reduce((m, p) => Math.max(m, p.endTime), 0);
    const resolvedStart = Number(startTime) || 0;
    const resolvedDuration =
      duration !== undefined ? Number(duration) : Math.max(1, maxEnd || 5);

    if (!Number.isFinite(resolvedStart) || resolvedStart < 0) {
      throw new Error(`startTime must be >= 0 (got ${JSON.stringify(startTime)}).`);
    }
    if (!Number.isFinite(resolvedDuration) || resolvedDuration <= 0) {
      throw new Error(`duration must be > 0 (got ${JSON.stringify(duration)}).`);
    }

    entity = {
      id: `go-${crypto.randomUUID()}`,
      name,
      tag: 'Untagged',
      layer: 'Default',
      active: true,
      parentId: null,
      trackId: resolvedTrackId,
      startTime: resolvedStart,
      duration: resolvedDuration,
      type: 'empty',
      src: '',
      color: '#38bdf8',
      components: [createDefaultTransform(), createSubtitleTrackComponent()],
      keyframes: {},
    };
    project.entities = project.entities || [];
    project.entities.push(entity);
  }

  const comp = getOrCreateSubtitleComponent(entity);
  comp.timingMode = 'range';

  const combined =
    mode === 'append' ? [...comp.phrases, ...normalized] : [...normalized];
  combined.sort((a, b) => a.startTime - b.startTime);
  comp.phrases = combined;

  return {
    entityId: entity.id,
    entityName: entity.name,
    trackId: entity.trackId,
    count: comp.phrases.length,
    phrases: comp.phrases,
  };
}

/**
 * Adds a single timed subtitle phrase to an existing entity's SubtitleTrack.
 */
export function addSubtitlePhrase(
  project,
  { entityId, startTime, endTime, text, words, emphasis, language } = {}
) {
  if (!entityId) {
    throw new Error('entityId is required.');
  }
  const entity = findEntity(project, entityId);
  if (!entity) {
    throw new Error(`Entity "${entityId}" not found.`);
  }

  const phrase = createSubtitlePhrase({
    startTime,
    endTime,
    text,
    words,
    emphasis,
    language,
  });

  const comp = getOrCreateSubtitleComponent(entity);
  comp.timingMode = 'range';
  comp.phrases = [...comp.phrases, phrase].sort((a, b) => a.startTime - b.startTime);

  return {
    entityId: entity.id,
    phrase,
    count: comp.phrases.length,
  };
}

/**
 * Lists subtitle tracks/phrases for one entity or all subtitle entities in the project.
 */
export function listSubtitles(project, { entityId } = {}) {
  if (entityId) {
    const entity = findEntity(project, entityId);
    if (!entity) {
      throw new Error(`Entity "${entityId}" not found.`);
    }
    const comp = (entity.components || []).find((c) => c?.type === 'SubtitleTrack');
    return {
      entityId: entity.id,
      entityName: entity.name,
      hasSubtitleTrack: Boolean(comp),
      phrases: comp?.phrases || [],
    };
  }

  const tracks = [];
  for (const entity of project.entities || []) {
    const comp = (entity.components || []).find((c) => c?.type === 'SubtitleTrack');
    if (!comp) continue;
    tracks.push({
      entityId: entity.id,
      entityName: entity.name,
      trackId: entity.trackId,
      startTime: entity.startTime,
      duration: entity.duration,
      count: (comp.phrases || []).length,
      phrases: comp.phrases || [],
    });
  }
  return tracks;
}

/**
 * Removes all subtitle phrases from an entity's SubtitleTrack.
 */
export function clearSubtitles(project, { entityId } = {}) {
  if (!entityId) {
    throw new Error('entityId is required.');
  }
  const entity = findEntity(project, entityId);
  if (!entity) {
    throw new Error(`Entity "${entityId}" not found.`);
  }
  const comp = (entity.components || []).find((c) => c?.type === 'SubtitleTrack');
  if (!comp) {
    return { entityId: entity.id, removed: 0 };
  }
  const removed = Array.isArray(comp.phrases) ? comp.phrases.length : 0;
  comp.phrases = [];
  return { entityId: entity.id, removed };
}
// ─── SRT / chapter export ────────────────────────────────────────────────

/** 3725.5 -> "01:02:05,500" */
export function formatSrtTimestamp(seconds) {
  const ms = Math.max(0, Math.round(Number(seconds) * 1000));
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
}

const CJK = /[\u3000-\u30ff\u3400-\u9fff\uf900-\ufaff\uff00-\uffef\u1780-\u17ff]/;

function joinAccumulated(a, b) {
  if (!a) return b;
  // Japanese / Chinese / Khmer run on without spaces.
  return CJK.test(a.slice(-1)) || CJK.test(b[0]) ? a + b : `${a} ${b}`;
}

/**
 * The cues a viewer actually sees, on the project timeline: phrase times
 * made absolute (clip start + phrase time), cut to the clip's length, and
 * "add"-mode phrases shown together with the phrases they accumulate onto
 * (the same rule the editor's subtitle renderer uses).
 *
 * `entityId` picks one subtitle clip; without it every subtitle clip is
 * included, in time order.
 */
export function collectSubtitleCues(project, { entityId } = {}) {
  const entities = (project.entities || []).filter((e) =>
    (e.components || []).some((c) => c?.type === 'SubtitleTrack'),
  );
  const chosen = entityId ? [findEntity(project, entityId)].filter(Boolean) : entities;
  if (entityId && chosen.length === 0) throw new Error(`Entity "${entityId}" not found.`);

  const cues = [];
  for (const entity of chosen) {
    const comp = (entity.components || []).find((c) => c?.type === 'SubtitleTrack');
    if (!comp) continue;
    const clipStart = Number(entity.startTime) || 0;
    const clipLen = Number(entity.duration) || Infinity;
    const phrases = [...(comp.phrases || [])].sort((a, b) => a.startTime - b.startTime);
    let accumulated = '';
    for (const ph of phrases) {
      const text = String(ph.text || '').trim();
      if (!text) continue;
      accumulated = ph.mode === 'add' || comp.displayMode === 'add' ? joinAccumulated(accumulated, text) : text;
      if (ph.startTime >= clipLen) continue;
      cues.push({
        start: clipStart + ph.startTime,
        end: clipStart + Math.min(ph.endTime, clipLen),
        text: accumulated,
      });
    }
  }
  cues.sort((a, b) => a.start - b.start);
  // A cue never runs into the next one (players stack overlapping cues).
  for (let i = 0; i < cues.length - 1; i++) {
    if (cues[i].end > cues[i + 1].start) cues[i].end = Math.max(cues[i].start + 0.01, cues[i + 1].start - 0.001);
  }
  return cues;
}

/** SubRip text of the project's subtitles (see collectSubtitleCues). */
export function subtitlesToSrt(project, options = {}) {
  return collectSubtitleCues(project, options)
    .map((c, i) => `${i + 1}\n${formatSrtTimestamp(c.start)} --> ${formatSrtTimestamp(c.end)}\n${c.text}\n`)
    .join('\n');
}
