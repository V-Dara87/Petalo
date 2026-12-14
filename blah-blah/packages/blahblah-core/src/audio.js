/**
 * Clip fades and track auto-ducking, as stored in project.json. The app
 * reads the same fields (src/engine/audioEnvelope.js): fadeIn / fadeOut
 * seconds on the clip's sound component, and track.ducking.
 */

function soundComponent(entity) {
  return entity?.components?.find((c) => c.type === 'AudioSource')
    || entity?.components?.find((c) => c.type === 'VideoRenderer' && (c.volume ?? 0) > 0)
    || null;
}

/**
 * Set a clip's fades. A video clip whose sound is a linked audio child gets
 * the fade on that child. Undefined values are left as they are.
 * @returns {{ id: string, fadeIn: number, fadeOut: number }[]} the clips changed
 */
export function setClipFade(project, { id, fadeIn, fadeOut } = {}) {
  const entities = project.entities || [];
  const clip = entities.find((e) => e.id === id);
  if (!clip) throw new Error(`Clip not found: ${id}`);
  let targets = soundComponent(clip) ? [clip] : entities.filter((e) => e.parentId === clip.id && soundComponent(e));
  if (targets.length === 0) throw new Error(`Clip "${clip.name || id}" has no sound to fade.`);
  const check = (v, name) => {
    if (v === undefined) return undefined;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) throw new Error(`${name} must be seconds >= 0.`);
    return Math.round(n * 1000) / 1000;
  };
  const fi = check(fadeIn, 'fade in');
  const fo = check(fadeOut, 'fade out');
  return targets.map((entity) => {
    const comp = soundComponent(entity);
    if (fi !== undefined) comp.fadeIn = fi;
    if (fo !== undefined) comp.fadeOut = fo;
    return { id: entity.id, name: entity.name, fadeIn: comp.fadeIn || 0, fadeOut: comp.fadeOut || 0 };
  });
}

/**
 * Make `trackId` duck while any clip on `under` tracks sounds, or turn it
 * off (`off: true`).
 */
export function setTrackDucking(project, { trackId, under, amountDb, attack, release, off = false } = {}) {
  const tracks = project.tracks || [];
  const track = tracks.find((t) => t.id === trackId);
  if (!track) throw new Error(`Track not found: ${trackId}`);
  if (off) {
    delete track.ducking;
    return { trackId, ducking: null };
  }
  const by = (Array.isArray(under) ? under : [under]).filter(Boolean);
  if (by.length === 0) throw new Error('Name the track(s) to duck under (the voice track).');
  for (const id of by) {
    if (id === trackId) throw new Error('A track cannot duck under itself.');
    if (!tracks.some((t) => t.id === id)) throw new Error(`Track not found: ${id}`);
  }
  const num = (v, fallback, name) => {
    if (v === undefined) return fallback;
    const n = Number(v);
    if (!Number.isFinite(n)) throw new Error(`${name} must be a number.`);
    return n;
  };
  const prev = track.ducking || {};
  track.ducking = {
    enabled: true,
    by,
    amountDb: Math.min(0, num(amountDb, prev.amountDb ?? -12, 'amount')),
    attack: Math.max(0, num(attack, prev.attack ?? 0.25, 'attack')),
    release: Math.max(0, num(release, prev.release ?? 0.6, 'release')),
  };
  return { trackId, ducking: track.ducking };
}
