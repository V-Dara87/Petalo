/**
 * Gain envelopes on top of a clip's volume: clip fades and track ducking.
 *
 * Both are piecewise linear in amplitude, so the export can describe them
 * exactly with a few gain points (the Render Plan's `gain`), and the preview
 * evaluates the same functions at the playhead. Pure module: no DOM.
 *
 * Fades live on the clip's audio component (`AudioSource`, or a
 * `VideoRenderer` that plays its own sound): `fadeIn` / `fadeOut` in
 * seconds from the clip's own edges.
 *
 * Ducking lives on a track: `track.ducking = { by: [trackId...], amountDb,
 * attack, release }` lowers that track by `amountDb` while any clip on the
 * `by` tracks is sounding, ramping down over `attack` seconds BEFORE the
 * speech starts (so the first word is already clear) and back up over
 * `release` seconds after it ends.
 */

const EPS = 1e-6;
const clamp01 = (n) => (n < 0 ? 0 : n > 1 ? 1 : n);

export const DEFAULT_DUCKING = Object.freeze({ amountDb: -12, attack: 0.25, release: 0.6 });

/** The clip's fade, clamped so fade in + fade out never exceed the clip. Null when it has none. */
export function clipFadeOf(entity, comp) {
  let fadeIn = Math.max(0, Number(comp?.fadeIn) || 0);
  let fadeOut = Math.max(0, Number(comp?.fadeOut) || 0);
  if (fadeIn <= EPS && fadeOut <= EPS) return null;
  const start = Number(entity?.startTime) || 0;
  const duration = Math.max(0, Number(entity?.duration) || 0);
  if (duration <= EPS) return null;
  if (fadeIn + fadeOut > duration) {
    const k = duration / (fadeIn + fadeOut);
    fadeIn *= k;
    fadeOut *= k;
  }
  return { start, end: start + duration, fadeIn, fadeOut };
}

/** 0..1 gain of a fade at timeline time t (1 with no fade). */
export function fadeGainAt(fade, t) {
  if (!fade) return 1;
  let g = 1;
  if (fade.fadeIn > EPS) g = Math.min(g, (t - fade.start) / fade.fadeIn);
  if (fade.fadeOut > EPS) g = Math.min(g, (fade.end - t) / fade.fadeOut);
  return clamp01(g);
}

/** Timeline times where the fade's slope changes. */
export function fadeBreakpoints(fade) {
  if (!fade) return [];
  return [fade.start, fade.start + fade.fadeIn, fade.end - fade.fadeOut, fade.end];
}

/** The track's ducking settings with defaults filled in, or null. */
export function duckingOf(track) {
  const d = track?.ducking;
  if (!d || d.enabled === false) return null;
  const by = Array.isArray(d.by) ? d.by.filter((id) => id && id !== track.id) : [];
  if (by.length === 0) return null;
  const amountDb = Number.isFinite(Number(d.amountDb)) ? Math.min(0, Number(d.amountDb)) : DEFAULT_DUCKING.amountDb;
  const attack = Number(d.attack) >= 0 ? Number(d.attack) : DEFAULT_DUCKING.attack;
  const release = Number(d.release) >= 0 ? Number(d.release) : DEFAULT_DUCKING.release;
  return { by, amountDb, level: 10 ** (amountDb / 20), attack, release };
}

/**
 * Sounding windows ([{start, end}], any order) merged so two windows whose
 * ramps would touch become one: the music stays down through short pauses
 * instead of pumping between words.
 */
export function mergeDuckWindows(windows, duck) {
  const gap = (duck?.attack || 0) + (duck?.release || 0);
  const sorted = (windows || [])
    .filter((w) => w && w.end > w.start)
    .map((w) => ({ start: w.start, end: w.end }))
    .sort((a, b) => a.start - b.start);
  const out = [];
  for (const w of sorted) {
    const last = out[out.length - 1];
    if (last && w.start - last.end <= gap + EPS) {
      last.end = Math.max(last.end, w.end);
    } else {
      out.push(w);
    }
  }
  return out;
}

/** 0..1 gain of a ducked track at time t; `windows` must be merged. */
export function duckGainAt(duck, windows, t) {
  if (!duck || !windows?.length) return 1;
  let g = 1;
  for (const w of windows) {
    if (t < w.start - duck.attack - EPS) break;
    if (t > w.end + duck.release + EPS) continue;
    let k; // 0 = not ducked, 1 = fully ducked
    if (t < w.start) k = duck.attack > EPS ? 1 - (w.start - t) / duck.attack : 1;
    else if (t <= w.end) k = 1;
    else k = duck.release > EPS ? 1 - (t - w.end) / duck.release : 0;
    g = Math.min(g, 1 - clamp01(k) * (1 - duck.level));
  }
  return g;
}

/** Timeline times where the ducking slope changes. */
export function duckBreakpoints(duck, windows) {
  if (!duck) return [];
  const out = [];
  for (const w of windows || []) out.push(w.start - duck.attack, w.start, w.end, w.end + duck.release);
  return out;
}

/**
 * Gain points `[secondsFromClipStart, gain]` for [clipStart, clipEnd] from
 * a piecewise-linear `gainAt(t)` and the times its slope changes. Points
 * outside the range are dropped; the ends are always present.
 */
export function envelopePoints(gainAt, breakpoints, clipStart, clipEnd) {
  const times = new Set([clipStart, clipEnd]);
  for (const t of breakpoints) if (t > clipStart && t < clipEnd) times.add(t);
  const sorted = [...times].sort((a, b) => a - b);
  const point = (t) => [Math.round((t - clipStart) * 1e6) / 1e6, Math.max(0, gainAt(t))];
  const out = [point(sorted[0])];
  // A fade and a duck ramp that overlap multiply into a curve; split such a
  // segment until a straight line is within 0.5% of it.
  const refine = (t0, g0, t1, g1, depth) => {
    const tm = (t0 + t1) / 2;
    const gm = gainAt(tm);
    if (depth < 8 && t1 - t0 > 0.01 && Math.abs(gm - (g0 + g1) / 2) > 0.005) {
      refine(t0, g0, tm, gm, depth + 1);
      refine(tm, gm, t1, g1, depth + 1);
    } else {
      out.push(point(t1));
    }
  };
  for (let i = 1; i < sorted.length; i++) {
    refine(sorted[i - 1], gainAt(sorted[i - 1]), sorted[i], gainAt(sorted[i]), 0);
  }
  return out;
}
