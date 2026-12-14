/**
 * Lessons: corrections the user once made, kept so later edits follow them
 * from the start. A Lesson may carry a preferred value under a key
 * (e.g. cut-silence.noise-db = -38); the CLI uses those as its defaults.
 *
 * Library Lessons (lessons.json in the Library) apply to every project;
 * a project's own (<project>/.petalo/lessons.json) win over them.
 * Each store has a readable LESSONS.md mirror next to it.
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { atomicWriteFile, withLock } from './fsutil.js';
import { defaultLibraryDir, commitLibraryFiles } from './library.js';

export const PROJECT_AI_DIR = '.petalo';

function storeFile(scope, { projectDir, libraryDir }) {
  if (scope === 'project') {
    if (!projectDir) throw new Error('A project folder is needed for a project Lesson.');
    return path.join(projectDir, PROJECT_AI_DIR, 'lessons.json');
  }
  return path.join(libraryDir || defaultLibraryDir(), 'lessons.json');
}

async function readStore(file) {
  try {
    const list = JSON.parse(await fs.readFile(file, 'utf8'));
    return Array.isArray(list) ? list : [];
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw new Error(`Cannot read Lessons in "${file}": ${err.message}`);
  }
}

function lessonsMarkdown(list, title) {
  const lines = [`# ${title}`, '', 'Written by the blahblah CLI from lessons.json: edit that (or use `lesson add/remove`), not this file.', ''];
  if (list.length === 0) lines.push('No Lessons yet.');
  for (const l of list) {
    const value = l.key ? ` \`${l.key} = ${JSON.stringify(l.value)}\`` : '';
    const skill = l.skill ? ` (${l.skill})` : '';
    lines.push(`- **${l.id}**${skill}: ${l.text}${value}`);
  }
  return lines.join('\n') + '\n';
}

/** Parses "-38" as a number, "true" as a boolean, anything else stays text. */
export function parseLessonValue(raw) {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string') return raw;
  if (/^-?\d+(\.\d+)?$/.test(raw.trim())) return Number(raw);
  if (raw === 'true' || raw === 'false') return raw === 'true';
  return raw;
}

async function writeStore(file, list, title) {
  await atomicWriteFile(file, `${JSON.stringify(list, null, 2)}\n`);
  await atomicWriteFile(path.join(path.dirname(file), 'LESSONS.md'), lessonsMarkdown(list, title));
}

/**
 * Adds a Lesson. A Lesson with the same key in the same store is replaced
 * (the newer correction wins). Library Lessons are committed at once: they
 * are small and the user asked for them to be kept without asking.
 */
export async function addLesson({ text, key, value, skill, scope = 'library', projectDir, libraryDir, from } = {}) {
  const cleanText = String(text ?? '').trim();
  if (!cleanText) throw new Error('A Lesson needs text: what to do differently, in one sentence.');
  if (key && value === undefined) throw new Error(`Lesson key "${key}" needs a value.`);
  const file = storeFile(scope, { projectDir, libraryDir });
  return withLock(file, async () => {
    const list = await readStore(file);
    const lesson = {
      id: `l-${crypto.randomBytes(3).toString('hex')}`,
      text: cleanText,
      ...(key ? { key: String(key), value: parseLessonValue(value) } : {}),
      ...(skill ? { skill: String(skill) } : {}),
      ...(from ? { from: String(from) } : {}),
      at: new Date().toISOString(),
    };
    const replaced = key ? list.filter((l) => l.key === key) : [];
    const next = [...list.filter((l) => !(key && l.key === key)), lesson];
    await writeStore(file, next, scope === 'project' ? 'Project Lessons' : 'Library Lessons');
    let committed = false;
    if (scope !== 'project') {
      committed = await commitLibraryFiles(path.dirname(file), ['lessons.json', 'LESSONS.md'], `lesson: ${cleanText.slice(0, 60)}`).catch(() => false);
    }
    return { lesson, scope, file, replaced: replaced.map((l) => l.id), committed };
  });
}

export async function removeLesson(id, { scope = 'library', projectDir, libraryDir } = {}) {
  const file = storeFile(scope, { projectDir, libraryDir });
  return withLock(file, async () => {
    const list = await readStore(file);
    const next = list.filter((l) => l.id !== id);
    if (next.length === list.length) throw new Error(`No ${scope} Lesson "${id}".`);
    await writeStore(file, next, scope === 'project' ? 'Project Lessons' : 'Library Lessons');
    if (scope !== 'project') {
      await commitLibraryFiles(path.dirname(file), ['lessons.json', 'LESSONS.md'], `lesson removed: ${id}`).catch(() => false);
    }
    return { removed: id, scope };
  });
}

/**
 * Every Lesson that applies to a project: Library ones, then the project's.
 * `preferences` maps key -> value with project Lessons winning.
 */
export async function listLessons({ projectDir, libraryDir } = {}) {
  const library = (await readStore(storeFile('library', { libraryDir }))).map((l) => ({ ...l, scope: 'library' }));
  const project = projectDir
    ? (await readStore(storeFile('project', { projectDir }))).map((l) => ({ ...l, scope: 'project' }))
    : [];
  const preferences = {};
  for (const l of [...library, ...project]) if (l.key) preferences[l.key] = l.value;
  return { lessons: [...library, ...project], preferences };
}

/** Preference lookup with a fallback; never throws (a broken store means no preferences). */
export async function loadPreferences({ projectDir, libraryDir } = {}) {
  let prefs = {};
  try {
    prefs = (await listLessons({ projectDir, libraryDir })).preferences;
  } catch {
    prefs = {};
  }
  return {
    values: prefs,
    num(key, fallback) {
      const v = Number(prefs[key]);
      return prefs[key] !== undefined && Number.isFinite(v) ? v : fallback;
    },
  };
}
