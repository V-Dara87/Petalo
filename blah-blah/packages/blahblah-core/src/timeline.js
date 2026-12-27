/**
 * Whole-timeline edits that keep everything after an edit point in sync:
 * ripple insert (open a gap) and ripple close (remove a stretch and pull the
 * rest left), plus the parent/child sanity check.
 *
 * Times on the timeline are absolute `startTime`s; keyframes, subtitle
 * phrases and media offsets are relative to their clip, so moving a clip's
 * startTime moves all of them with it.
 *
 * Clips move as families: a child (parentId) always moves with its root, so
 * an attached sound or overlay never gets separated from its clip.
 */

const EPS = 1e-6;
const round = (t) => Math.round(t * 1e6) / 1e6;

function rootOf(byId, entity) {
  let cur = entity;
  const seen = new Set();
  while (cur?.parentId && byId.has(cur.parentId) && !seen.has(cur.id)) {
    seen.add(cur.id);
    cur = byId.get(cur.parentId);
  }
  return cur;
}

function families(entities) {
  const byId = new Map(entities.map((e) => [e.id, e]));
  const groups = new Map(); // rootId -> entity[]
  for (const e of entities) {
    const root = rootOf(byId, e);
    if (!groups.has(root.id)) groups.set(root.id, []);
    groups.get(root.id).push(e);
  }
  return { byId, groups };
}

function trackFilter(trackIds) {
  if (!trackIds || trackIds.length === 0) return () => true;
  const set = new Set(trackIds);
  return (e) => set.has(e.trackId);
}

const endOf = (e) => (e.startTime || 0) + (e.duration || 0);

/**
 * Open a gap of `amount` seconds at time `at`: every clip family whose root
 * starts at or after `at` moves right by `amount`. A clip that is running
 * at `at` (starts before, ends after) is not split; it is reported in
 * `straddling` so the caller can decide.
 *
 * `trackIds` limits the edit to those tracks (default: all tracks).
 */
export function rippleInsert(project, { at, amount, trackIds = null } = {}) {
  if (!Number.isFinite(at) || at < 0) throw new Error('ripple insert needs --at <seconds> (>= 0).');
  if (!Number.isFinite(amount) || amount <= 0) throw new Error('ripple insert needs --amount <seconds> (> 0).');
  const entities = project.entities || [];
  const onTrack = trackFilter(trackIds);
  const { groups, byId } = families(entities);

  const moved = [];
  const straddling = [];
  for (const [rootId, members] of groups) {
    const root = byId.get(rootId);
    if (!onTrack(root)) continue;
    if ((root.startTime || 0) >= at - EPS) {
      for (const e of members) {
        e.startTime = round((e.startTime || 0) + amount);
        moved.push(e.id);
      }
    } else if (endOf(root) > at + EPS) {
      straddling.push({ id: root.id, name: root.name, startTime: root.startTime, endTime: round(endOf(root)) });
    }
  }
  return { moved: moved.length, movedIds: moved, straddling };
}

/**
 * Remove the stretch [start, end) and pull everything after it left by
 * (end - start).
 *
 * Clips inside the stretch are a problem: by default the edit is refused and
 * they are listed (`blockers`), so nothing is deleted by surprise. With
 * `removeInside: true`, families lying entirely inside the stretch are
 * deleted; a clip that only partly overlaps it still blocks the edit (trim
 * it first).
 */
export function rippleClose(project, { start, end, trackIds = null, removeInside = false } = {}) {
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) {
    throw new Error('ripple close needs --start and --end with end > start.');
  }
  const amount = end - start;
  const entities = project.entities || [];
  const onTrack = trackFilter(trackIds);
  const { groups, byId } = families(entities);

  const blockers = [];
  const inside = [];
  for (const [rootId] of groups) {
    const root = byId.get(rootId);
    if (!onTrack(root)) continue;
    const s = root.startTime || 0;
    const e = endOf(root);
    const overlaps = s < end - EPS && e > start + EPS;
    if (!overlaps) continue;
    const fullyInside = s >= start - EPS && e <= end + EPS;
    if (fullyInside && removeInside) inside.push(rootId);
    else blockers.push({ id: root.id, name: root.name, startTime: s, endTime: round(e) });
  }
  if (blockers.length > 0) {
    const list = blockers.map((b) => `  - ${b.name || b.id} (${b.startTime}–${b.endTime}s)`).join('\n');
    const hint = removeInside
      ? 'Trim or move these clips out of the range first.'
      : 'Move or trim them first, or pass --remove-inside to delete clips lying entirely inside the range.';
    const err = new Error(`These clips are inside ${start}–${end}s:\n${list}\n${hint}`);
    err.blockers = blockers;
    throw err;
  }

  const removeIds = new Set(inside.flatMap((rootId) => groups.get(rootId).map((e) => e.id)));
  project.entities = entities.filter((e) => !removeIds.has(e.id));

  let moved = 0;
  for (const [rootId, members] of groups) {
    const root = byId.get(rootId);
    if (removeIds.has(rootId) || !onTrack(root)) continue;
    if ((root.startTime || 0) >= end - EPS) {
      for (const e of members) {
        e.startTime = round((e.startTime || 0) - amount);
        moved += 1;
      }
    }
  }
  return { moved, removed: [...removeIds] };
}

/**
 * Play the whole video `speed` times faster (or slower, below 1), keeping
 * everything in sync: clip positions and lengths, media playback speed,
 * keyframes, Cues, subtitle phrases and words, and fades.
 *
 * Clips on `keepSpeedTracks` (typically music) are re-placed and re-timed too
 * but their media keeps playing at its own speed, so a song is not sped up; it
 * just ends earlier.
 *
 * Times written into a script's code cannot be changed from here; the clips
 * whose scripts may have some are returned as `scriptClips`.
 */
export function retimeTimeline(project, { speed, keepSpeedTracks = [] } = {}) {
  if (!Number.isFinite(speed) || speed <= 0) throw new Error('retime needs a speed above 0 (1.2 = 20% faster).');
  if (speed < 0.1 || speed > 10) throw new Error('retime speed must be between 0.1 and 10.');
  const known = new Set((project.tracks || []).map((t) => t.id));
  for (const id of keepSpeedTracks) if (!known.has(id)) throw new Error(`Track "${id}" not found.`);
  const keep = new Set(keepSpeedTracks);
  const scale = (t) => (Number.isFinite(t) ? round(t / speed) : t);
  const scaleKeys = (obj, keys) => {
    for (const k of keys) if (Number.isFinite(obj[k])) obj[k] = scale(obj[k]);
  };

  const scriptClips = [];
  for (const e of project.entities || []) {
    // Ends are scaled, not lengths, so clips that touched still touch exactly.
    const end = scale(endOf(e));
    e.startTime = scale(e.startTime || 0);
    e.duration = round(end - e.startTime);

    for (const c of e.components || []) {
      if (c?.type === 'VideoRenderer' || c?.type === 'AudioSource') {
        if (!keep.has(e.trackId)) c.speed = round((c.speed || 1) * speed);
        scaleKeys(c, ['fadeIn', 'fadeOut']);
      } else if (c?.type === 'SubtitleTrack') {
        for (const p of c.phrases || []) {
          scaleKeys(p, ['startTime', 'endTime', 'duration']);
          for (const w of p.words || []) scaleKeys(w, ['startTime', 'endTime', 'start', 'end']);
        }
      } else if (c?.type === 'ScriptComponent') {
        scriptClips.push({ id: e.id, name: e.name, script: c.scriptName || c.scriptId, cues: (e.cues || []).length });
      }
    }
    for (const fields of Object.values(e.keyframes || {})) {
      for (const list of Object.values(fields || {})) {
        if (Array.isArray(list)) for (const k of list) scaleKeys(k, ['time']);
      }
    }
    for (const c of e.cues || []) scaleKeys(c, ['time']);
  }
  const duration = Math.max(0, ...(project.entities || []).map(endOf));
  return { speed, clips: (project.entities || []).length, duration: round(duration), scriptClips };
}

/**
 * Children that sit (partly) outside their parent's time range. Such a child
 * is cut to its parent's window at playback and export, so the part outside
 * is silent / invisible, which is easy to miss.
 */
export function findChildrenOutsideParent(project) {
  const entities = project.entities || [];
  const byId = new Map(entities.map((e) => [e.id, e]));
  const out = [];
  for (const e of entities) {
    if (!e.parentId) continue;
    const parent = byId.get(e.parentId);
    if (!parent) {
      out.push({ id: e.id, name: e.name, parentId: e.parentId, problem: 'parent-missing' });
      continue;
    }
    const ps = parent.startTime || 0;
    const pe = endOf(parent);
    const cs = e.startTime || 0;
    const ce = endOf(e);
    if (cs >= pe - EPS || ce <= ps + EPS) {
      out.push({ id: e.id, name: e.name, parentId: parent.id, parentName: parent.name, problem: 'outside' });
    } else if (cs < ps - EPS || ce > pe + EPS) {
      out.push({ id: e.id, name: e.name, parentId: parent.id, parentName: parent.name, problem: 'partly-outside' });
    }
  }
  return out;
}

/** Detach children (make them top-level clips) so they play on their own. */
export function detachChildren(project, ids) {
  const set = new Set(ids);
  let count = 0;
  for (const e of project.entities || []) {
    if (set.has(e.id) && e.parentId) {
      e.parentId = null;
      count += 1;
    }
  }
  return { detached: count };
}
