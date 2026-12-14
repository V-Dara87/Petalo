/**
 * A child clip (parentId) only plays / shows inside its parent's time range
 * (engine/audioRenderPlan.js resolveAudibleWindow, and the same window for
 * visuals). Moving one of them so the child sits outside that range silently
 * mutes or hides it, which is very hard to notice. These helpers find such
 * children so the editor can say so.
 */
const EPS = 1e-6;
const endOf = (e) => (Number(e.startTime) || 0) + (Number(e.duration) || 0);

/**
 * Children that are entirely ('outside') or partly ('partly-outside') out of
 * their parent's range. Missing parents are ignored here (the editor treats
 * such a clip as top-level).
 */
export function findChildrenOutsideParent(entities = []) {
  const byId = new Map(entities.map((e) => [e.id, e]));
  const out = [];
  for (const e of entities) {
    if (!e?.parentId) continue;
    const parent = byId.get(e.parentId);
    if (!parent) continue;
    const ps = Number(parent.startTime) || 0;
    const pe = endOf(parent);
    const cs = Number(e.startTime) || 0;
    const ce = endOf(e);
    if (cs >= pe - EPS || ce <= ps + EPS) {
      out.push({ id: e.id, name: e.name, parentId: parent.id, parentName: parent.name, problem: 'outside' });
    } else if (cs < ps - EPS || ce > pe + EPS) {
      out.push({ id: e.id, name: e.name, parentId: parent.id, parentName: parent.name, problem: 'partly-outside' });
    }
  }
  return out;
}

/**
 * The problems in `current` that were not already present in `previous`
 * (same child, same kind), so a warning is shown once when it starts, not on
 * every later edit.
 */
export function newParentWindowProblems(previous = [], current = []) {
  const seen = new Set(previous.map((p) => `${p.id}:${p.problem}`));
  return current.filter((p) => !seen.has(`${p.id}:${p.problem}`));
}

export function describeParentWindowProblem(p) {
  const child = p.name || 'A clip';
  const parent = p.parentName || 'its parent';
  return p.problem === 'outside'
    ? `"${child}" is outside its parent "${parent}", so it does not play there. Right-click it > Unlink Parent to let it play on its own.`
    : `Part of "${child}" is outside its parent "${parent}"; that part does not play. Right-click it > Unlink Parent to let it play in full.`;
}
