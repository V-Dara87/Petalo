/**
 * YouTube chapters ("0:00 Intro" lines for a video description) from the
 * timeline.
 *
 * A chapter starts at a clip that is either
 *   - marked with `entity.chapter = "Title"` (see markChapter), or
 *   - one of the given scripts' clips (e.g. the section title card script),
 *     titled by its `title` / `text` / `heading` prop or else the clip name.
 *
 * YouTube only shows chapters when the list starts at 0:00, has at least
 * three entries and each lasts at least 10 seconds, so the list is made to
 * follow those rules and `warnings` explains anything it had to change.
 */
import { findEntity } from './entities.js';

export const YOUTUBE_MIN_CHAPTER_SECONDS = 10;
export const YOUTUBE_MIN_CHAPTERS = 3;

const TITLE_PROPS = ['title', 'text', 'heading', 'label'];

function scriptNameOf(project, entity) {
  const comp = (entity.components || []).find((c) => c?.type === 'ScriptComponent');
  if (!comp) return null;
  if (comp.scriptName) return String(comp.scriptName);
  const entry = (project.scriptIndex || []).find((s) => s?.id === comp.scriptId);
  return entry?.name || null;
}

const bareScriptName = (name) => String(name || '').replace(/\.(jsx?|tsx?)$/i, '').toLowerCase();

function titleOf(entity) {
  if (typeof entity.chapter === 'string' && entity.chapter.trim()) return entity.chapter.trim();
  const comp = (entity.components || []).find((c) => c?.type === 'ScriptComponent');
  for (const key of TITLE_PROPS) {
    const v = comp?.props?.[key];
    if (typeof v === 'string' && v.trim()) return v.replace(/\s*\n\s*/g, ' ').trim();
  }
  return String(entity.name || 'Chapter').trim();
}

/** 3725 -> "1:02:05", 65 -> "1:05" (YouTube's own format). */
export function formatChapterTime(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor(s / 60) % 60;
  const sec = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

/**
 * @param {object} project
 * @param {object} [options]
 * @param {string[]} [options.fromScripts]  script names whose clips start chapters
 * @param {string[]} [options.ids]          clip ids/names that start chapters
 * @param {string}   [options.intro]        title for the 0:00 chapter when nothing starts there
 * @returns {{ chapters: {time:number,title:string}[], text: string, warnings: string[] }}
 */
export function buildChapters(project, { fromScripts = [], ids = [], intro = 'Intro' } = {}) {
  const wanted = new Set(fromScripts.map(bareScriptName));
  const picked = new Map();
  for (const e of project.entities || []) {
    const marked = typeof e.chapter === 'string' && e.chapter.trim();
    const byScript = wanted.size > 0 && wanted.has(bareScriptName(scriptNameOf(project, e)));
    if (marked || byScript) picked.set(e.id, e);
  }
  for (const id of ids) {
    const e = findEntity(project, id);
    if (!e) throw new Error(`Clip "${id}" not found.`);
    picked.set(e.id, e);
  }

  const warnings = [];
  let chapters = [...picked.values()]
    .map((e) => ({ time: Math.max(0, Number(e.startTime) || 0), title: titleOf(e) }))
    .sort((a, b) => a.time - b.time);

  // Floor to whole seconds the way they are shown, then start at 0:00.
  chapters = chapters.map((c) => ({ ...c, time: Math.floor(c.time) }));
  if (chapters.length > 0 && chapters[0].time > 0 && chapters[0].time < YOUTUBE_MIN_CHAPTER_SECONDS) {
    // A title card a few seconds in (after a teaser) is the real first chapter.
    chapters[0] = { ...chapters[0], time: 0 };
  } else if (chapters.length === 0 || chapters[0].time > 0) {
    chapters.unshift({ time: 0, title: intro });
  }

  // Each chapter must last >= 10 s: drop a chapter that starts too soon after
  // the one kept before it.
  const kept = [];
  for (const c of chapters) {
    const prev = kept[kept.length - 1];
    if (prev && c.time - prev.time < YOUTUBE_MIN_CHAPTER_SECONDS) {
      warnings.push(`Dropped "${c.title}" at ${formatChapterTime(c.time)}: less than ${YOUTUBE_MIN_CHAPTER_SECONDS}s after "${prev.title}".`);
      continue;
    }
    kept.push(c);
  }
  const end = Math.max(0, ...(project.entities || []).map((e) => (e.startTime || 0) + (e.duration || 0)));
  const last = kept[kept.length - 1];
  if (kept.length > 1 && end - last.time < YOUTUBE_MIN_CHAPTER_SECONDS) {
    warnings.push(`The last chapter "${last.title}" is shorter than ${YOUTUBE_MIN_CHAPTER_SECONDS}s; YouTube may ignore the list.`);
  }
  if (kept.length < YOUTUBE_MIN_CHAPTERS) {
    warnings.push(`YouTube needs at least ${YOUTUBE_MIN_CHAPTERS} chapters (have ${kept.length}).`);
  }

  return {
    chapters: kept,
    text: kept.map((c) => `${formatChapterTime(c.time)} ${c.title}`).join('\n'),
    warnings,
  };
}

/** Mark (or with an empty title, unmark) a clip as a chapter start. */
export function markChapter(project, idOrName, title) {
  const e = findEntity(project, idOrName);
  if (!e) throw new Error(`Clip "${idOrName}" not found.`);
  const clean = String(title ?? '').trim();
  if (clean) e.chapter = clean;
  else delete e.chapter;
  return { id: e.id, name: e.name, chapter: e.chapter ?? null };
}
