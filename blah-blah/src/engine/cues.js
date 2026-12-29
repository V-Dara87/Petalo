/**
 * Cues — named moments inside a clip ("the grass appears here").
 *
 * A script used to hard-code its timing (`t < 5.15`), so retiming a video meant
 * editing code. A Cue lives on the clip instead (`entity.cues`), is drawn as a
 * flag on the timeline where it can be dragged, and the script reads it by name:
 *
 *   onUpdate({ cue }) {
 *     const p = cue.progress('grass', 0.35);   // 0 → 1 over 0.35 s from the flag
 *   }
 *
 * Stored shape: `entity.cues = [{ id, name, time }]`, `time` in seconds from
 * the clip's start (entity-local, like keyframes and subtitle phrases), so
 * moving a clip moves its Cues. Everything here is pure.
 */

const round = (t) => Math.round(t * 1e4) / 1e4;
const clamp01 = (v) => Math.min(1, Math.max(0, v));

let nextId = 0;
export function makeCueId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return `cue-${crypto.randomUUID().slice(0, 8)}`;
  nextId += 1;
  return `cue-${nextId}`;
}

/** The clip's valid Cues in time order (never null). */
export function cuesOf(entity) {
  const list = Array.isArray(entity?.cues) ? entity.cues : [];
  return list
    .filter((c) => c && typeof c.name === 'string' && c.name && Number.isFinite(c.time))
    .sort((a, b) => a.time - b.time);
}

/**
 * The `cue` helper a script receives. `fallback` is the time (seconds from the
 * clip's start) to use while the clip has no Cue of that name, so a script can
 * ship with sensible timing: `cue('grass', 7.08)`.
 */
export function makeCueReader(cues, localTime = 0) {
  const list = cuesOf({ cues });
  const at = (name, fallback = null) => {
    const hit = list.find((c) => c.name === name);
    if (hit) return hit.time;
    // Infinity is a real answer: "never, unless there is a flag".
    return typeof fallback === 'number' && !Number.isNaN(fallback) ? fallback : null;
  };
  const cue = (name, fallback) => at(name, fallback);
  cue.list = list.map(({ name, time }) => ({ name, time }));
  cue.has = (name) => list.some((c) => c.name === name);
  cue.passed = (name, fallback) => {
    const t = at(name, fallback);
    return t !== null && localTime >= t;
  };
  cue.since = (name, fallback) => {
    const t = at(name, fallback);
    return t === null ? -Infinity : localTime - t;
  };
  cue.progress = (name, duration = 0.5, fallback = undefined) => {
    const t = at(name, fallback);
    if (t === null) return 0;
    if (!(duration > 0)) return localTime >= t ? 1 : 0;
    return clamp01((localTime - t) / duration);
  };
  cue.current = (fallback = null) => {
    let name = fallback;
    for (const c of list) {
      if (c.time > localTime) break;
      name = c.name;
    }
    return name;
  };
  return cue;
}

/** Cheap identity of a clip's Cues, for frame-cache keys. */
export function cueStamp(cues) {
  const list = cuesOf({ cues });
  return list.length === 0 ? '' : list.map((c) => `${c.name}@${c.time}`).join('|');
}

/** A name not used by the clip yet: "cue 1", "cue 2", … or `base`, `base 2`, … */
export function uniqueCueName(cues, base = '') {
  const used = new Set(cuesOf({ cues }).map((c) => c.name));
  if (base && !used.has(base)) return base;
  for (let i = base ? 2 : 1; ; i += 1) {
    const name = `${base || 'cue'} ${i}`;
    if (!used.has(name)) return name;
  }
}

/** Add a Cue, or move the one that already has this name. Returns a new array. */
export function withCue(cues, name, time, duration = Infinity) {
  const t = round(Math.min(Math.max(0, time), duration));
  const list = cuesOf({ cues });
  const hit = list.find((c) => c.name === name);
  const next = hit
    ? list.map((c) => (c === hit ? { ...c, time: t } : c))
    : [...list, { id: makeCueId(), name, time: t }];
  return next.sort((a, b) => a.time - b.time);
}

export function moveCueById(cues, id, time, duration = Infinity) {
  const t = round(Math.min(Math.max(0, time), duration));
  return cuesOf({ cues }).map((c) => (c.id === id ? { ...c, time: t } : c)).sort((a, b) => a.time - b.time);
}

/**
 * Cues after the clip's START moved by `delta` seconds (left-edge trim): a Cue
 * marks a moment of the video, so it stays where it is on the timeline. Cues
 * that end up before the clip are kept at negative time: dragging the edge back
 * brings them back.
 */
export function shiftCues(cues, delta) {
  if (!Array.isArray(cues) || cues.length === 0 || !delta) return cues;
  return cues.map((c) => ({ ...c, time: round(c.time - delta) }));
}

/** [first half, second half] of a clip split `at` seconds from its start. */
export function splitCues(cues, at) {
  const list = cuesOf({ cues });
  return [
    list.filter((c) => c.time < at),
    list.filter((c) => c.time >= at).map((c) => ({ ...c, id: makeCueId(), time: round(c.time - at) })),
  ];
}

/** The Cues inside [from, from + duration) of a clip, for a slice cut out of it. */
export function cropCues(cues, from, duration) {
  return cuesOf({ cues })
    .filter((c) => c.time >= from && c.time < from + duration)
    .map((c) => ({ ...c, id: makeCueId(), time: round(c.time - from) }));
}

/**
 * The Cues a script asks for, read from its source: `cue('grass', 7.08)`,
 * `cue.progress("grass", 0.35, 7.08)`, … → [{ name, time|null }]. Used by the
 * Inspector to offer the missing ones. A name built at runtime is not seen.
 */
export function findScriptCues(code) {
  const out = new Map();
  const NUM = '(-?\\d*\\.?\\d+)';
  const patterns = [
    new RegExp(`\\bcue(?:\\.(?:passed|since))?\\(\\s*(['"\`])([^'"\`$]+)\\1\\s*(?:,\\s*${NUM}\\s*)?[,)]`, 'g'),
    new RegExp(`\\bcue\\.progress\\(\\s*(['"\`])([^'"\`$]+)\\1\\s*(?:,\\s*[^,()]+?\\s*(?:,\\s*${NUM}\\s*)?)?[,)]`, 'g'),
  ];
  for (const re of patterns) {
    for (const m of String(code || '').matchAll(re)) {
      const time = m[3] === undefined ? null : Number(m[3]);
      if (!out.has(m[2]) || (out.get(m[2]) === null && time !== null)) out.set(m[2], time);
    }
  }
  return [...out].map(([name, time]) => ({ name, time }));
}
