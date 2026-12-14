/**
 * Shape checks for project.json, run before every CLI / MCP save.
 *
 * Older projects can already carry small oddities that the editor tolerates,
 * so a save is refused only when an edit *adds* a problem: compare the
 * problems before and after the edit with newProjectProblems().
 */

export class ProjectValidationError extends Error {
  constructor(problems) {
    super(
      `This edit would break project.json, so nothing was saved:\n  - ${problems.join('\n  - ')}`
    );
    this.name = 'ProjectValidationError';
    this.code = 'EPROJECT_INVALID';
    this.problems = problems;
  }
}

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Every problem found, as stable strings (the same problem reads the same twice). */
export function findProjectProblems(project) {
  const problems = [];
  if (!isObj(project)) return ['project.json is not a JSON object'];

  const res = project.resolution;
  if (res !== undefined && !(isObj(res) && isNum(res.width) && res.width > 0 && isNum(res.height) && res.height > 0)) {
    problems.push('resolution must have a positive width and height');
  }

  if (!Array.isArray(project.tracks)) problems.push('tracks must be a list');
  if (!Array.isArray(project.entities)) problems.push('entities must be a list');
  const tracks = Array.isArray(project.tracks) ? project.tracks : [];
  const entities = Array.isArray(project.entities) ? project.entities : [];

  const trackIds = new Set();
  tracks.forEach((t, i) => {
    if (!isObj(t) || typeof t.id !== 'string' || !t.id) {
      problems.push(`track #${i} has no id`);
      return;
    }
    if (trackIds.has(t.id)) problems.push(`track id "${t.id}" is used twice`);
    trackIds.add(t.id);
  });

  const entityIds = new Set();
  for (const e of entities) {
    if (isObj(e) && typeof e.id === 'string' && e.id) {
      if (entityIds.has(e.id)) problems.push(`clip id "${e.id}" is used twice`);
      entityIds.add(e.id);
    }
  }

  entities.forEach((e, i) => {
    if (!isObj(e) || typeof e.id !== 'string' || !e.id) {
      problems.push(`clip #${i} has no id`);
      return;
    }
    const who = `clip "${e.id}"`;
    if (!isNum(e.startTime)) problems.push(`${who}: startTime is not a number`);
    else if (e.startTime < -1e-6) problems.push(`${who}: startTime is negative`);
    if (!isNum(e.duration)) problems.push(`${who}: duration is not a number`);
    else if (e.duration <= 0) problems.push(`${who}: duration is not positive`);
    if (e.trackId != null && !trackIds.has(e.trackId)) problems.push(`${who}: track "${e.trackId}" does not exist`);
    if (e.parentId != null) {
      if (e.parentId === e.id) problems.push(`${who}: is its own parent`);
      else if (!entityIds.has(e.parentId)) problems.push(`${who}: parent "${e.parentId}" does not exist`);
    }
    if (e.components !== undefined && !Array.isArray(e.components)) problems.push(`${who}: components must be a list`);
    if (e.keyframes !== undefined && e.keyframes !== null && !isObj(e.keyframes)) problems.push(`${who}: keyframes must be an object`);

    for (const c of Array.isArray(e.components) ? e.components : []) {
      if (!isObj(c) || typeof c.type !== 'string') {
        problems.push(`${who}: a component has no type`);
        continue;
      }
      if (c.type === 'SubtitleTrack' && Array.isArray(c.phrases)) {
        for (const ph of c.phrases) {
          if (!isObj(ph) || !isNum(ph.startTime) || !isNum(ph.endTime) || ph.endTime <= ph.startTime) {
            problems.push(`${who}: subtitle phrase "${ph?.id ?? '?'}" has bad times`);
          }
        }
      }
    }
  });

  return problems;
}

/** Problems in `after` that `before` did not have. */
export function newProjectProblems(beforeProblems, afterProject) {
  const old = new Set(beforeProblems);
  return findProjectProblems(afterProject).filter((p) => !old.has(p));
}
