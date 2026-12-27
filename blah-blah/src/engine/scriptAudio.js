/**
 * Sound for scripts: how loud a track is right now, its bass / mid / treble,
 * and its beats, so a script can move with the voice or cut on the music.
 *
 *   onUpdate({ audio, draw }) {
 *     const s = 1 + 0.2 * audio.level('Voiceover');
 *     const flash = audio.beat('Music');
 *   }
 *
 * Every value comes from an analysis of the SOURCE file (done once per file and
 * kept in memory), looked up at the media time under the playhead. So it is a
 * pure function of the timeline position: preview and export agree, and
 * scrubbing works. It never reads the live output.
 */
import { collectAudioSources } from './audioRenderPlan.js';

/** Envelope samples per second. */
export const AUDIO_FRAME_RATE = 100;
const ANALYSIS_SAMPLE_RATE = 11025;
/** Longer files are not analysed: decoding them needs hundreds of MB. */
export const MAX_ANALYSIS_SECONDS = 30 * 60;
const MAX_CACHED_FILES = 24;
const RELEASE_SECONDS = 0.12;

const clamp01 = (v) => Math.min(1, Math.max(0, v));

/** Scale to 0..1 by the 95th percentile, then let peaks fall smoothly. */
function finishEnvelope(raw) {
  const sorted = Float32Array.from(raw).sort();
  const top = sorted[Math.floor((sorted.length - 1) * 0.95)] || 0;
  const loudest = sorted[sorted.length - 1] || 0;
  // A mostly silent file (one short pop) has a 95th percentile near zero.
  const scale = top > loudest * 0.05 ? top : loudest;
  const out = new Float32Array(raw.length);
  if (!(scale > 1e-5)) return out;
  const fall = Math.exp(-1 / (RELEASE_SECONDS * AUDIO_FRAME_RATE));
  let held = 0;
  for (let i = 0; i < raw.length; i += 1) {
    held = Math.max(raw[i] / scale, held * fall);
    out[i] = clamp01(held);
  }
  return out;
}

/** Rise in log energy per frame: high where a note or a drum starts. */
function onsetStrength(energies) {
  const n = energies[0]?.length || 0;
  const out = new Float32Array(n);
  for (const band of energies) {
    let peak = 0;
    for (let i = 0; i < n; i += 1) peak = Math.max(peak, band[i]);
    if (!(peak > 1e-5)) continue;
    const floor = peak * 0.01;
    for (let i = 1; i < n; i += 1) {
      out[i] += Math.max(0, Math.log((band[i] + floor) / (band[i - 1] + floor)));
    }
  }
  return out;
}

/** The beat period in frames (60 to 190 BPM), or 0 when nothing repeats. */
function beatPeriod(onsets) {
  const n = onsets.length;
  const min = Math.round((60 / 190) * AUDIO_FRAME_RATE);
  const max = Math.round((60 / 60) * AUDIO_FRAME_RATE);
  if (n < max * 3) return 0;
  let mean = 0;
  for (let i = 0; i < n; i += 1) mean += onsets[i];
  mean /= n;
  let zero = 0;
  for (let i = 0; i < n; i += 1) zero += (onsets[i] - mean) ** 2;
  if (!(zero > 0)) return 0;
  let best = 0;
  let bestScore = 0;
  for (let lag = min; lag <= max; lag += 1) {
    let sum = 0;
    for (let i = lag; i < n; i += 1) sum += (onsets[i] - mean) * (onsets[i - lag] - mean);
    // Lean towards ~120 BPM, so half and double tempo do not win by accident.
    const octaves = Math.log2((60 * AUDIO_FRAME_RATE) / lag / 120);
    const score = (sum / zero) * Math.exp(-0.5 * (octaves / 0.9) ** 2);
    if (score > bestScore) { bestScore = score; best = lag; }
  }
  return bestScore > 0.05 ? best : 0;
}

/**
 * Beat times by dynamic programming (Ellis 2007): the chain of frames that
 * lands on strong onsets while keeping close to one period.
 */
function trackBeats(onsets) {
  const period = beatPeriod(onsets);
  if (!period) return { beats: [], bpm: 0 };
  const n = onsets.length;
  let variance = 0;
  for (let i = 0; i < n; i += 1) variance += onsets[i] ** 2;
  const norm = Math.sqrt(variance / n) || 1;
  const score = new Float32Array(n);
  const prev = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i += 1) {
    let best = 0;
    for (let j = Math.max(0, i - 2 * period); j <= i - Math.round(period / 2); j += 1) {
      const s = score[j] - 100 * Math.log((i - j) / period) ** 2;
      if (s > best) { best = s; prev[i] = j; }
    }
    score[i] = onsets[i] / norm + best;
  }
  let end = Math.max(0, n - period);
  for (let i = end; i < n; i += 1) if (score[i] > score[end]) end = i;
  const beats = [];
  for (let i = end; i >= 0; i = prev[i]) beats.push(i / AUDIO_FRAME_RATE);
  return { beats: beats.reverse(), bpm: Math.round((60 * AUDIO_FRAME_RATE) / period) };
}

/** Pure analysis of mono samples. Exported for tests. */
export function analyzeSamples(samples, sampleRate) {
  const hop = sampleRate / AUDIO_FRAME_RATE;
  const frames = Math.max(1, Math.ceil(samples.length / hop));
  const all = new Float32Array(frames);
  const bass = new Float32Array(frames);
  const mid = new Float32Array(frames);
  const treble = new Float32Array(frames);
  const kLow = 1 - Math.exp((-2 * Math.PI * 180) / sampleRate);
  const kHigh = 1 - Math.exp((-2 * Math.PI * 2000) / sampleRate);
  let low1 = 0;
  let low2 = 0;
  let high1 = 0;
  let high2 = 0;
  for (let f = 0; f < frames; f += 1) {
    const from = Math.floor(f * hop);
    const to = Math.min(samples.length, Math.floor((f + 1) * hop));
    let sa = 0;
    let sb = 0;
    let sm = 0;
    let st = 0;
    for (let i = from; i < to; i += 1) {
      const v = samples[i];
      low1 += kLow * (v - low1);
      low2 += kLow * (low1 - low2);
      high1 += kHigh * (v - high1);
      high2 += kHigh * (high1 - high2);
      const m = high2 - low2;
      const t = v - high2;
      sa += v * v;
      sb += low2 * low2;
      sm += m * m;
      st += t * t;
    }
    const count = Math.max(1, to - from);
    all[f] = Math.sqrt(sa / count);
    bass[f] = Math.sqrt(sb / count);
    mid[f] = Math.sqrt(sm / count);
    treble[f] = Math.sqrt(st / count);
  }
  const { beats, bpm } = trackBeats(onsetStrength([bass, mid, treble]));
  return {
    level: finishEnvelope(all),
    bass: finishEnvelope(bass),
    mid: finishEnvelope(mid),
    treble: finishEnvelope(treble),
    beats,
    bpm,
  };
}

async function decodeMono(src) {
  const res = await fetch(src);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const buffer = await new OfflineAudioContext(1, 1, ANALYSIS_SAMPLE_RATE).decodeAudioData(await res.arrayBuffer());
  const mono = new Float32Array(buffer.length);
  for (let ch = 0; ch < buffer.numberOfChannels; ch += 1) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < mono.length; i += 1) mono[i] += data[i] / buffer.numberOfChannels;
  }
  return { samples: mono, sampleRate: buffer.sampleRate };
}

const files = new Map(); // src -> { data, promise }

function requestAnalysis(src, durationSec, decode) {
  const hit = files.get(src);
  if (hit) return hit;
  const entry = { data: null, promise: null };
  if (durationSec > MAX_ANALYSIS_SECONDS) {
    console.warn(`[script] audio: ${src} is longer than ${MAX_ANALYSIS_SECONDS / 60} minutes, so scripts cannot react to it.`);
  } else {
    entry.promise = decode(src).then(
      ({ samples, sampleRate }) => { entry.data = analyzeSamples(samples, sampleRate); },
      (err) => console.warn(`[script] audio: could not read ${src}:`, err?.message || err),
    ).then(() => { entry.promise = null; });
  }
  files.set(src, entry);
  while (files.size > MAX_CACHED_FILES) files.delete(files.keys().next().value);
  return entry;
}

/** Test hook. */
export function clearScriptAudioCache() {
  files.clear();
}

// The audible clips of the whole timeline, kept until the project changes.
const sourcesMemo = new WeakMap(); // entities -> { tracks, sources }
function audibleSources(entities, tracks) {
  const hit = sourcesMemo.get(entities);
  if (hit && hit.tracks === tracks) return hit.sources;
  const sources = collectAudioSources({ entities, tracks, exportStartTime: 0, exportDuration: Number.MAX_SAFE_INTEGER });
  sourcesMemo.set(entities, { tracks, sources });
  return sources;
}

function transformSpeed(entity, entities) {
  const own = entity.components?.find((c) => c.type === 'Transform')?.speed;
  if (own !== undefined) return own;
  const parent = entity.parentId ? entities.find((e) => e.id === entity.parentId) : null;
  return parent?.components?.find((c) => c.type === 'Transform')?.speed ?? 1;
}

/** The `audio` helper a script receives for one frame. */
export function makeAudioReader({ entities = [], tracks = [], mediaAssets = [], time = 0, host = null, decode = decodeMono }) {
  const wants = (target) => {
    if (target === undefined || target === null || target === '') return () => true;
    if (typeof target === 'object') return (s) => s.entity.id === target.id;
    const name = String(target).toLowerCase();
    const trackIds = new Set(tracks.filter((t) => String(t.name || '').toLowerCase() === name || t.id === target).map((t) => t.id));
    return (s) => trackIds.has(s.entity.trackId)
      || s.entity.id === target
      || String(s.entity.name || '').toLowerCase() === name;
  };

  /** Analysed clips sounding now that match `target`, with their media time. */
  const playing = (target) => {
    const match = wants(target);
    const out = [];
    for (const s of audibleSources(entities, tracks)) {
      if (time < s.window.start || time >= s.window.end || !match(s)) continue;
      const asset = mediaAssets.find((a) => (a.url || a.src) === s.src);
      const entry = requestAnalysis(s.src, asset?.duration || 0, decode);
      if (entry.promise) host?.track(entry.promise);
      if (!entry.data) continue;
      const rate = (s.comp.speed || 1) * transformSpeed(s.entity, entities);
      out.push({ data: entry.data, rate, at: (time - s.entity.startTime) * rate + (s.comp.mediaOffset || 0) });
    }
    return out;
  };

  const sample = (band) => (target) => {
    let value = 0;
    for (const { data, at } of playing(target)) {
      const env = data[band];
      const x = at * AUDIO_FRAME_RATE;
      const i = Math.floor(x);
      if (i < 0 || i >= env.length) continue;
      const next = env[Math.min(env.length - 1, i + 1)];
      value = Math.max(value, env[i] + (next - env[i]) * (x - i));
    }
    return value;
  };

  /** Index of the last beat at or before `at` (-1: none yet). */
  const lastBeat = (beats, at) => {
    let lo = 0;
    let hi = beats.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (beats[m] <= at + 1e-6) lo = m + 1;
      else hi = m;
    }
    return lo - 1;
  };

  return {
    level: sample('level'),
    bass: sample('bass'),
    mid: sample('mid'),
    treble: sample('treble'),
    /** 1 on a beat, falling to 0 over `decay` seconds. */
    beat(target, decay = 0.25) {
      let value = 0;
      for (const { data, at, rate } of playing(target)) {
        const i = lastBeat(data.beats, at);
        if (i < 0 || !(decay > 0)) continue;
        value = Math.max(value, 1 - (at - data.beats[i]) / (rate || 1) / decay);
      }
      return clamp01(value);
    },
    /** Beats so far in the sound file: use it to alternate things. */
    beatCount(target) {
      const p = playing(target)[0];
      return p ? lastBeat(p.data.beats, p.at) + 1 : 0;
    },
    /** Tempo of the first matching clip (0: unknown). */
    bpm(target) {
      const p = playing(target)[0];
      return p ? Math.round(p.data.bpm * p.rate) : 0;
    },
    isPlaying(target) {
      const match = wants(target);
      return audibleSources(entities, tracks).some((s) => time >= s.window.start && time < s.window.end && match(s));
    },
  };
}
