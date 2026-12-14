/**
 * What an edit changed in project.json, in words a person (or an agent)
 * can check before saying yes: used by --dry-run and checkpoint restore.
 */

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const label = (x) => (x?.name ? `${x.name} (${x.id})` : String(x?.id));

function diffList(before = [], after = []) {
  const byIdBefore = new Map(before.filter((x) => x && x.id).map((x) => [x.id, x]));
  const byIdAfter = new Map(after.filter((x) => x && x.id).map((x) => [x.id, x]));
  const added = [];
  const removed = [];
  const changed = [];
  for (const [id, a] of byIdAfter) {
    const b = byIdBefore.get(id);
    if (!b) {
      added.push({ id, name: a.name ?? null });
      continue;
    }
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    const fields = [...keys].filter((k) => !same(a[k], b[k])).sort();
    if (fields.length > 0) changed.push({ id, name: a.name ?? null, fields });
  }
  for (const [id, b] of byIdBefore) {
    if (!byIdAfter.has(id)) removed.push({ id, name: b.name ?? null });
  }
  return { added, removed, changed };
}

export function summarizeProjectChange(before, after) {
  const IGNORED = new Set(['lastModified']);
  const LISTS = new Set(['entities', 'tracks']);
  const keys = new Set([...Object.keys(before || {}), ...Object.keys(after || {})]);
  const other = [...keys]
    .filter((k) => !IGNORED.has(k) && !LISTS.has(k) && !same(before?.[k], after?.[k]))
    .sort();
  const clips = diffList(before?.entities, after?.entities);
  const tracks = diffList(before?.tracks, after?.tracks);
  const count = (d) => d.added.length + d.removed.length + d.changed.length;
  return { clips, tracks, other, empty: count(clips) + count(tracks) + other.length === 0 };
}

/** Short readable lines; long lists are cut to `limit` names. */
export function formatProjectChange(summary, { limit = 8 } = {}) {
  if (summary.empty) return 'No change.';
  const lines = [];
  const names = (list) => {
    const shown = list.slice(0, limit).map(label).join(', ');
    return list.length > limit ? `${shown}, … (+${list.length - limit})` : shown;
  };
  for (const [what, d] of [['clip', summary.clips], ['track', summary.tracks]]) {
    if (d.added.length) lines.push(`+ ${d.added.length} ${what}(s) added: ${names(d.added)}`);
    if (d.removed.length) lines.push(`- ${d.removed.length} ${what}(s) REMOVED: ${names(d.removed)}`);
    if (d.changed.length) {
      const fields = [...new Set(d.changed.flatMap((c) => c.fields))].join(', ');
      lines.push(`~ ${d.changed.length} ${what}(s) changed (${fields}): ${names(d.changed)}`);
    }
  }
  if (summary.other.length) lines.push(`~ project settings changed: ${summary.other.join(', ')}`);
  return lines.join('\n');
}
