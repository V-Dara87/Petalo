/**
 * Cues: named moments inside a clip that its scripts read by name
 * (`cue.progress('grass', 0.35)`), shown as draggable flags on the timeline.
 * Stored as `entity.cues = [{ id, name, time }]`, `time` in seconds from the
 * clip's start. The app's side of this is src/engine/cues.js.
 */
import crypto from 'node:crypto';
import { findEntity } from './entities.js';

const round = (t) => Math.round(t * 1e4) / 1e4;

function clipOf(project, idOrName) {
  const e = findEntity(project, idOrName);
  if (!e) throw new Error(`Clip "${idOrName}" not found.`);
  return e;
}

/** Every Cue (of one clip, or of the whole project) with its timeline time. */
export function listCues(project, idOrName = null) {
  const entities = idOrName ? [clipOf(project, idOrName)] : project.entities || [];
  return entities.flatMap((e) => (Array.isArray(e.cues) ? e.cues : []).map((c) => ({
    clipId: e.id,
    clip: e.name,
    name: c.name,
    time: c.time,
    at: round((e.startTime || 0) + c.time),
  }))).sort((a, b) => a.at - b.at);
}

/**
 * Add a Cue, or move the clip's Cue of that name. Give either `time` (seconds
 * from the clip's start) or `at` (seconds on the timeline).
 */
export function setCue(project, idOrName, { name, time, at } = {}) {
  const e = clipOf(project, idOrName);
  const clean = String(name ?? '').trim();
  if (!clean) throw new Error('A cue needs a name.');
  if (Number.isFinite(time) === Number.isFinite(at)) {
    throw new Error('Give the cue either a time (from the clip start) or an at (timeline time).');
  }
  const local = round(Number.isFinite(time) ? time : at - (e.startTime || 0));
  if (local < 0 || local > (e.duration || 0)) {
    throw new Error(`${local}s is outside "${e.name}" (0 to ${e.duration}s from its start).`);
  }
  const cues = Array.isArray(e.cues) ? e.cues : [];
  const existing = cues.find((c) => c.name === clean);
  if (existing) existing.time = local;
  else cues.push({ id: `cue-${crypto.randomUUID().slice(0, 8)}`, name: clean, time: local });
  e.cues = cues.sort((a, b) => a.time - b.time);
  return { clipId: e.id, clip: e.name, name: clean, time: local, at: round((e.startTime || 0) + local), moved: Boolean(existing) };
}

export function removeCue(project, idOrName, name) {
  const e = clipOf(project, idOrName);
  const before = Array.isArray(e.cues) ? e.cues : [];
  const next = before.filter((c) => c.name !== name);
  if (next.length === before.length) throw new Error(`"${e.name}" has no cue "${name}".`);
  if (next.length > 0) e.cues = next;
  else delete e.cues;
  return { clipId: e.id, clip: e.name, name };
}
