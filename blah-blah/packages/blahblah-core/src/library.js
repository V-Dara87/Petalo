/**
 * The Library: the user's single store of Skills, Lessons, Style Profiles and
 * reusable Scripts, shared by every project. It is a plain folder (default
 * Documents/Petalo Library) kept in git, so anything an agent changes there
 * can be reviewed (library diff), accepted or thrown away.
 *
 * Skills are Claude Code skills (skills/<name>/SKILL.md), linked into
 * ~/.claude/skills so Claude Code finds them in any folder.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { atomicWriteFile } from './fsutil.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const LIBRARY_TEMPLATE_DIR = path.resolve(HERE, '..', 'library-template');
export const CLI_ENTRY = path.resolve(HERE, '..', '..', 'blahblah-cli', 'bin', 'blahblah.mjs');

export function defaultLibraryDir(env = process.env) {
  if (env.PETALO_LIBRARY) return path.resolve(env.PETALO_LIBRARY);
  return path.join(os.homedir(), 'Documents', 'Petalo Library');
}

export function claudeSkillsDir(env = process.env) {
  if (env.PETALO_CLAUDE_SKILLS) return path.resolve(env.PETALO_CLAUDE_SKILLS);
  return path.join(os.homedir(), '.claude', 'skills');
}

/** The command an agent runs, written into the Skills when the Library is made. */
export function cliCommand() {
  return `node "${CLI_ENTRY.replace(/\\/g, '/')}"`;
}

export function git(dir, args) {
  return new Promise((resolve, reject) => {
    execFile('git', ['-C', dir, ...args], { windowsHide: true, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(`git ${args[0]} failed: ${String(stderr || err.message).trim()}`));
      else resolve(String(stdout));
    });
  });
}

async function exists(p) {
  return fs.access(p).then(() => true, () => false);
}

async function isGitRepo(dir) {
  return exists(path.join(dir, '.git'));
}

async function listTemplateFiles(root, rel = '') {
  const out = [];
  for (const e of await fs.readdir(path.join(root, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await listTemplateFiles(root, r)));
    else out.push(r);
  }
  return out.sort();
}

/** Template text with {{CLI}} and {{LIBRARY}} filled in. */
async function renderTemplate(rel, dir) {
  const text = await fs.readFile(path.join(LIBRARY_TEMPLATE_DIR, rel), 'utf8');
  return text.replaceAll('{{CLI}}', cliCommand()).replaceAll('{{LIBRARY}}', dir.replace(/\\/g, '/'));
}

/**
 * Creates the Library (or fills in what is missing). Never overwrites a file:
 * use refreshLibraryTemplates to propose template updates.
 */
export async function initLibrary({ dir = defaultLibraryDir(), useGit = true } = {}) {
  await fs.mkdir(dir, { recursive: true });
  for (const sub of ['skills', 'styles', 'scripts']) await fs.mkdir(path.join(dir, sub), { recursive: true });
  const created = [];
  for (const rel of await listTemplateFiles(LIBRARY_TEMPLATE_DIR)) {
    const to = path.join(dir, rel);
    if (await exists(to)) continue;
    await fs.mkdir(path.dirname(to), { recursive: true });
    await atomicWriteFile(to, await renderTemplate(rel, dir));
    created.push(rel);
  }
  if (!(await exists(path.join(dir, 'lessons.json')))) {
    await atomicWriteFile(path.join(dir, 'lessons.json'), '[]\n');
    created.push('lessons.json');
  }

  let gitReady = false;
  if (useGit) {
    if (!(await isGitRepo(dir))) await git(dir, ['init', '-q']);
    if (created.length > 0) {
      await git(dir, ['add', '-A']);
      await git(dir, ['commit', '-q', '-m', 'library: initial templates']).catch(() => {});
    }
    gitReady = true;
  }
  return { dir, created, git: gitReady };
}

/**
 * Writes the current templates over the Library's copies that differ, as
 * uncommitted changes: the user reviews them with library diff, then accepts
 * or rejects them like any other proposed Skill change.
 */
export async function refreshLibraryTemplates({ dir = defaultLibraryDir() } = {}) {
  const changed = [];
  for (const rel of await listTemplateFiles(LIBRARY_TEMPLATE_DIR)) {
    const to = path.join(dir, rel);
    const next = await renderTemplate(rel, dir);
    const now = await fs.readFile(to, 'utf8').catch(() => null);
    if (now === next) continue;
    await fs.mkdir(path.dirname(to), { recursive: true });
    await atomicWriteFile(to, next);
    changed.push(rel);
  }
  return { dir, changed };
}

export async function requireLibrary(dir = defaultLibraryDir()) {
  if (!(await exists(path.join(dir, 'skills')))) {
    throw new Error(`No Library at "${dir}". Create it with: library init`);
  }
  return dir;
}

/** Skills in the Library: [{ name, description, dir }]. */
export async function listLibrarySkills({ dir = defaultLibraryDir() } = {}) {
  await requireLibrary(dir);
  const out = [];
  for (const e of await fs.readdir(path.join(dir, 'skills'), { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    const text = await fs.readFile(path.join(dir, 'skills', e.name, 'SKILL.md'), 'utf8').catch(() => null);
    if (text === null) continue;
    const desc = /^description:\s*(.+)$/m.exec(text)?.[1]?.trim() ?? '';
    out.push({ name: e.name, description: desc, dir: path.join(dir, 'skills', e.name) });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Links every Library Skill into ~/.claude/skills (a junction on Windows).
 * A name already taken by something else there is left alone and reported.
 */
export async function linkLibrarySkills({ dir = defaultLibraryDir(), target = claudeSkillsDir() } = {}) {
  await fs.mkdir(target, { recursive: true });
  const linked = [];
  const already = [];
  const conflicts = [];
  for (const skill of await listLibrarySkills({ dir })) {
    const link = path.join(target, skill.name);
    let current = null;
    try {
      current = await fs.realpath(link);
    } catch {
      // nothing there yet
    }
    if (current) {
      if (path.resolve(current) === path.resolve(await fs.realpath(skill.dir))) already.push(skill.name);
      else conflicts.push({ name: skill.name, existing: link });
      continue;
    }
    await fs.symlink(skill.dir, link, 'junction');
    linked.push(skill.name);
  }
  return { target, linked, already, conflicts };
}

/** Files changed in the Library since the last accept. */
export async function libraryStatus({ dir = defaultLibraryDir() } = {}) {
  await requireLibrary(dir);
  if (!(await isGitRepo(dir))) return { dir, git: false, changes: [] };
  const out = await git(dir, ['status', '--porcelain', '--untracked-files=all']);
  const changes = out.split(/\r?\n/).filter(Boolean).map((line) => ({ status: line.slice(0, 2).trim(), file: line.slice(3).replace(/^"|"$/g, '') }));
  return { dir, git: true, changes };
}

/** The proposed changes as a diff (new files included). */
export async function libraryDiff({ dir = defaultLibraryDir(), paths = [] } = {}) {
  await requireLibrary(dir);
  if (!(await isGitRepo(dir))) throw new Error('The Library is not a git repository; run library init.');
  await git(dir, ['add', '-A', '--intent-to-add', ...(paths.length ? ['--', ...paths] : [])]);
  return git(dir, ['diff', '--no-color', ...(paths.length ? ['--', ...paths] : [])]);
}

/** Commits the proposed changes (all, or only `paths`). */
export async function acceptLibraryChanges({ dir = defaultLibraryDir(), message = 'library: accept changes', paths = [] } = {}) {
  const { changes } = await libraryStatus({ dir });
  if (changes.length === 0) return { committed: false, files: [] };
  await git(dir, ['add', '-A', ...(paths.length ? ['--', ...paths] : [])]);
  await git(dir, ['commit', '-q', '-m', message, ...(paths.length ? ['--', ...paths] : [])]);
  return { committed: true, files: paths.length ? paths : changes.map((c) => c.file) };
}

/** Throws the proposed changes away (all, or only `paths`). */
export async function rejectLibraryChanges({ dir = defaultLibraryDir(), paths = [] } = {}) {
  const { changes } = await libraryStatus({ dir });
  const scope = paths.length ? ['--', ...paths] : [];
  // Undo intent-to-add entries first so new files count as untracked again.
  await git(dir, ['reset', '-q', ...scope]).catch(() => {});
  await git(dir, ['checkout', '--', ...(paths.length ? paths : ['.'])]).catch(() => {});
  await git(dir, ['clean', '-fdq', ...scope]);
  return { discarded: changes.map((c) => c.file).filter((f) => !paths.length || paths.some((p) => f.startsWith(p))) };
}

/** Commits just these Library files at once (used for Lessons and Style Profiles). */
export async function commitLibraryFiles(dir, files, message) {
  if (!(await isGitRepo(dir))) return false;
  await git(dir, ['add', '--', ...files]);
  const staged = await git(dir, ['diff', '--cached', '--name-only', '--', ...files]);
  if (!staged.trim()) return false;
  await git(dir, ['commit', '-q', '-m', message, '--', ...files]);
  return true;
}

/** A new Skill folder from the skeleton, left uncommitted for review. */
export async function createLibrarySkill({ dir = defaultLibraryDir(), name, description = '' } = {}) {
  await requireLibrary(dir);
  const clean = String(name || '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
  if (!clean) throw new Error('A Skill needs a name (letters, numbers and dashes).');
  const skillDir = path.join(dir, 'skills', clean);
  if (await exists(skillDir)) throw new Error(`Skill "${clean}" already exists: edit ${path.join(skillDir, 'SKILL.md')}.`);
  const text = `---
name: ${clean}
description: ${String(description || 'TODO: what it does. Use when <the trigger the user says>.').replace(/\r?\n/g, ' ')}
---

# ${clean}

Read \`${dir.replace(/\\/g, '/')}/RULES.md\` first: the session rules every Skill follows (Checkpoint, Lessons, review).

## Steps

1. TODO: first step; end it on a check the agent can see (a command output, a frame).

## Done when

TODO: the observable state that means the work is finished.
`;
  await fs.mkdir(skillDir, { recursive: true });
  await atomicWriteFile(path.join(skillDir, 'SKILL.md'), text);
  return { name: clean, file: path.join(skillDir, 'SKILL.md') };
}
