/**
 * Where an export spends its time: sequential phases (preload, audio, frames,
 * flush, …) and, inside the frame loop, per-step totals (seek, draw, encode,
 * encoderWait). One summary line goes to the console after every export; dev
 * builds also append the full record to `window.__PETALO_TEST__.exportLog`
 * for the export benchmark (perf/e2e/export.e2e.mjs).
 */
export function createExportProfile(meta = {}) {
  const now = () => performance.now();
  const startedAt = now();
  const phases = {};
  const steps = {};
  const notes = {};
  let current = null;
  let currentStart = 0;

  const closePhase = (at) => {
    if (current) phases[current] = (phases[current] || 0) + (at - currentStart);
    current = null;
  };

  return {
    /** Start a phase; ends the previous one. */
    begin(name) {
      const at = now();
      closePhase(at);
      current = name;
      currentStart = at;
    },
    /** Attach extra data to the record (e.g. the Rust audio render report). */
    note(key, value) {
      notes[key] = value;
    },
    /** Add the time since `since` to a frame-loop step; returns the new mark. */
    lap(step, since) {
      const at = now();
      steps[step] = (steps[step] || 0) + (at - since);
      return at;
    },
    finish(result = {}) {
      const at = now();
      closePhase(at);
      const round = (obj) => Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, Math.round(v)]));
      const record = {
        ...meta,
        ...result,
        totalMs: Math.round(at - startedAt),
        phases: round(phases),
        steps: round(steps),
        notes,
      };
      const frames = meta.frames || 1;
      const perFrame = Object.entries(steps)
        .map(([k, v]) => `${k} ${(v / frames).toFixed(1)}`)
        .join(', ');
      console.info(
        `Export profile: ${(record.totalMs / 1000).toFixed(1)} s for ${meta.duration?.toFixed?.(1)} s video ` +
          `(${JSON.stringify(record.phases)}; per frame ms: ${perFrame})`
      );
      if (import.meta.env?.DEV && typeof window !== 'undefined') {
        const root = (window.__PETALO_TEST__ ||= {});
        (root.exportLog ||= []).push(record);
      }
      return record;
    },
  };
}
