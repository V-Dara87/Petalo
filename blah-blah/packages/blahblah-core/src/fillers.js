/**
 * Finds "umm / uhh / えー" in a voice recording by its sound, not its words:
 * a filled pause is one vowel held steady (same pitch, same mouth shape),
 * while real speech changes shape several times in the same time. That works
 * in any language and needs no speech model.
 *
 * It suggests; a long drawn-out word can sound the same, so the app lists
 * every find with a checkbox and the CLI has --dry-run.
 *
 * Pure (Float32 samples in, seconds out), shared by the app and the CLI.
 */

const RATE = 8000;
const SIZE = 256; // 32 ms
const HOP = 80; // 10 ms
const BANDS = 14;
const JOIN = 14; // frames between the two parts of an "u-mmm"
const PART = 8; // shortest such part, frames
const GLIDE = 1.9; // how far the shape may drift over one held vowel

const round = (n) => Math.round(n * 1000) / 1000;

/** Mean-filter resample to 8 kHz (speech pitch and vowel shape live below 4 kHz). */
export function toAnalysisRate(samples, sampleRate) {
  if (sampleRate === RATE) return samples;
  const step = sampleRate / RATE;
  const out = new Float32Array(Math.floor(samples.length / step));
  for (let i = 0; i < out.length; i += 1) {
    const a = Math.floor(i * step);
    const b = Math.max(a + 1, Math.floor((i + 1) * step));
    let s = 0;
    for (let k = a; k < b; k += 1) s += samples[k];
    out[i] = s / (b - a);
  }
  return out;
}

function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i += 1) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    for (let i = 0; i < n; i += len) {
      for (let k = 0; k < len / 2; k += 1) {
        const c = Math.cos(ang * k);
        const s = Math.sin(ang * k);
        const a = i + k;
        const b = a + len / 2;
        const tr = re[b] * c - im[b] * s;
        const ti = re[b] * s + im[b] * c;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
      }
    }
  }
}

const HANN = Float32Array.from({ length: SIZE }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (SIZE - 1)));
// Band edges in FFT bins, 150 Hz to 3.6 kHz, evenly spaced on the mel scale.
const EDGES = (() => {
  const mel = (f) => 2595 * Math.log10(1 + f / 700);
  const hz = (m) => 700 * (10 ** (m / 2595) - 1);
  const lo = mel(150);
  const hi = mel(3600);
  return Array.from({ length: BANDS + 1 }, (_, i) => Math.round((hz(lo + ((hi - lo) * i) / BANDS) * SIZE) / RATE));
})();

/** Per 10 ms: loudness (dB), voicing 0..1, pitch lag, vowel shape. */
function analyse(x) {
  const frames = Math.max(0, Math.floor((x.length - SIZE) / HOP) + 1);
  const db = new Float32Array(frames);
  const voiced = new Float32Array(frames);
  const lag = new Float32Array(frames);
  const shape = [];
  const re = new Float64Array(SIZE);
  const im = new Float64Array(SIZE);
  for (let f = 0; f < frames; f += 1) {
    const o = f * HOP;
    let e = 0;
    for (let i = 0; i < SIZE; i += 1) e += x[o + i] * x[o + i];
    db[f] = 10 * Math.log10(e / SIZE + 1e-10);
    if (db[f] < -60) {
      shape.push(null);
      continue;
    }
    // Pitch 75-400 Hz by normalized autocorrelation.
    let best = 0;
    let at = 0;
    for (let L = 20; L <= 106; L += 1) {
      let s = 0;
      let e1 = 0;
      let e2 = 0;
      for (let i = 0; i < SIZE - 106; i += 1) {
        const a = x[o + i];
        const b = x[o + i + L];
        s += a * b;
        e1 += a * a;
        e2 += b * b;
      }
      const r = s / Math.sqrt(e1 * e2 + 1e-12);
      if (r > best + 0.02) {
        best = r;
        at = L;
      }
    }
    voiced[f] = best;
    lag[f] = at;
    for (let i = 0; i < SIZE; i += 1) {
      re[i] = x[o + i] * HANN[i];
      im[i] = 0;
    }
    fft(re, im);
    const bands = new Float32Array(BANDS);
    let mean = 0;
    for (let b = 0; b < BANDS; b += 1) {
      let p = 0;
      const to = Math.max(EDGES[b] + 1, EDGES[b + 1]);
      for (let k = EDGES[b]; k < to; k += 1) p += re[k] * re[k] + im[k] * im[k];
      bands[b] = 10 * Math.log10(p / (to - EDGES[b]) + 1e-7);
      mean += bands[b] / BANDS;
    }
    for (let b = 0; b < BANDS; b += 1) bands[b] -= mean;
    shape.push(bands);
  }
  return { frames, db, voiced, lag, shape };
}

function shapeDistance(a, b) {
  if (!a || !b) return 99;
  let s = 0;
  for (let i = 0; i < a.length; i += 1) s += Math.abs(a[i] - b[i]);
  return s / a.length;
}

/**
 * @param {Float32Array} samples mono voice
 * @param {number} sampleRate
 * @param {{ sensitivity?: number, minDuration?: number }} [opts]
 *   sensitivity 0..1 (default 0.5): higher finds more and is wrong more often.
 *   minDuration: shortest held sound that counts, seconds (default 0.18).
 * @returns {{start:number,end:number,duration:number,confidence:number}[]}
 */
export function detectFillers(samples, sampleRate, { sensitivity = 0.5, minDuration = 0.18 } = {}) {
  const x = toAnalysisRate(samples, sampleRate);
  const { frames, db, voiced, lag, shape } = analyse(x);
  if (frames < 20) return [];
  const sorted = Float32Array.from(db).sort();
  const loud = sorted[Math.floor(frames * 0.95)];
  const floor = Math.max(loud - 32, -55);
  const quiet = loud - 27;
  const maxShape = 3.2 + sensitivity * 2.4;
  const minVoice = 0.85 - sensitivity * 0.26;

  // Steady = voiced, and the same vowel and pitch 40 ms before and after.
  const steady = new Uint8Array(frames);
  for (let f = 4; f < frames - 4; f += 1) {
    if (db[f] < floor || voiced[f] < minVoice) continue;
    const ratio = lag[f - 4] > 0 && lag[f + 4] > 0 ? lag[f + 4] / lag[f - 4] : 9;
    if (ratio < 0.9 || ratio > 1.11) continue;
    if (shapeDistance(shape[f - 4], shape[f + 4]) <= maxShape) steady[f] = 1;
  }

  let runs = [];
  let from = -1;
  let last = -1;
  for (let f = 0; f <= frames; f += 1) {
    if (f < frames && steady[f]) {
      if (from < 0) from = f;
      last = f;
    } else if (from >= 0 && f - last > 3) {
      runs.push([from, last]);
      from = -1;
    }
  }

  // "u-mmm", "うーん": a held vowel that closes into a hum is two steady parts
  // joined by one short change, with the voice never stopping.
  runs = runs.reduce((acc, run) => {
    const prev = acc[acc.length - 1];
    let joined = Boolean(prev) && !prev[2] && run[0] - prev[1] <= JOIN && prev[1] - prev[0] >= PART && run[1] - run[0] >= PART;
    for (let f = prev ? prev[1] : 0; joined && f < run[0]; f += 1) joined = voiced[f] > 0.6 && db[f] > floor;
    if (joined) acc[acc.length - 1] = [prev[0], run[1], true];
    else acc.push(run);
    return acc;
  }, []);

  const out = [];
  for (const [a, b, twoParts] of runs) {
    // One vowel all the way through, not a slow glide between two.
    const mid = (a + b) >> 1;
    if (!twoParts && (shapeDistance(shape[a], shape[mid]) > maxShape * GLIDE || shapeDistance(shape[mid], shape[b]) > maxShape * GLIDE)) continue;
    // Take in the attack and release: out to the pause, or 60 ms at most into speech.
    let s = a;
    let e = b;
    while (s > 0 && a - s < 12 && db[s - 1] > quiet && (a - s < 6 || db[s - 1] < db[s])) s -= 1;
    while (e < frames - 1 && e - b < 12 && db[e + 1] > quiet && (e - b < 6 || db[e + 1] < db[e])) e += 1;
    const pauseBefore = s < 3 || Math.min(...db.subarray(Math.max(0, s - 12), s)) < quiet;
    const pauseAfter = e > frames - 4 || Math.min(...db.subarray(e + 1, Math.min(frames, e + 13))) < quiet;
    const held = ((b - a + 9) * HOP) / RATE;
    // Next to a pause it is probably a filler; in the middle of speech it has
    // to be held much longer than a normal vowel.
    const need = minDuration + (pauseBefore && pauseAfter ? 0 : pauseBefore || pauseAfter ? 0.08 : 0.2);
    if (held < need) continue;
    const start = (s * HOP) / RATE;
    const end = Math.min(x.length / RATE, (e * HOP + SIZE) / RATE);
    const prev = out[out.length - 1];
    if (prev && start <= prev.end + 0.03) {
      // One long "uhhmmm" that changed in the middle.
      prev.end = round(end);
      prev.duration = round(end - prev.start);
      prev.confidence = 1;
      continue;
    }
    out.push({
      start: round(start),
      end: round(end),
      duration: round(end - start),
      confidence: round(Math.min(1, 0.45 + (held - need) * 1.2 + (pauseBefore ? 0.12 : 0) + (pauseAfter ? 0.12 : 0))),
    });
  }
  return out;
}

/** Joins two lists of cuts; cuts closer than `gap` seconds become one, so no sliver of sound is left between. */
export function mergeCuts(a, b, { gap = 0.12 } = {}) {
  const all = [...(a || []), ...(b || [])].map((c) => ({ start: c.start, end: c.end })).sort((p, q) => p.start - q.start);
  const out = [];
  for (const c of all) {
    const prev = out[out.length - 1];
    if (prev && c.start <= prev.end + gap) prev.end = Math.max(prev.end, c.end);
    else out.push(c);
  }
  return out.map((c) => ({ start: round(c.start), end: round(c.end), duration: round(c.end - c.start) }));
}

/** What is left of 0..duration once `cuts` are taken out. */
export function keptFromCuts(cuts, duration, { minKeep = 0.05 } = {}) {
  const kept = [];
  let at = 0;
  for (const c of [...(cuts || [])].sort((p, q) => p.start - q.start)) {
    const s = Math.max(0, c.start);
    if (s - at >= minKeep) kept.push({ start: round(at), duration: round(s - at) });
    at = Math.max(at, Math.min(duration, c.end));
  }
  if (duration - at >= minKeep) kept.push({ start: round(at), duration: round(duration - at) });
  return kept;
}
