import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  initLibrary,
  refreshLibraryTemplates,
  listLibrarySkills,
  linkLibrarySkills,
  libraryStatus,
  libraryDiff,
  acceptLibraryChanges,
  rejectLibraryChanges,
  createLibrarySkill,
  addLesson,
  removeLesson,
  listLessons,
  loadPreferences,
  parseLessonValue,
} from '../src/index.js';

let hasGit = true;
try {
  execFileSync('git', ['--version'], { stdio: 'ignore' });
} catch {
  hasGit = false;
}

const tmp = (p) => fs.mkdtemp(path.join(os.tmpdir(), p));

test('initLibrary writes the templates with the CLI and Library paths filled in', async () => {
  const dir = await tmp('bb-lib-');
  const res = await initLibrary({ dir, useGit: false });
  assert.ok(res.created.includes('RULES.md'));
  const skill = await fs.readFile(path.join(dir, 'skills', 'petalo-devlog-edit', 'SKILL.md'), 'utf8');
  assert.ok(!skill.includes('{{'), 'no placeholder left');
  assert.ok(skill.includes(`${dir.replace(/\\/g, '/')}/RULES.md`));
  assert.match(await fs.readFile(path.join(dir, 'RULES.md'), 'utf8'), /blahblah\.mjs/);
  // Running it again keeps the user's edits.
  await fs.writeFile(path.join(dir, 'RULES.md'), 'mine');
  assert.deepEqual((await initLibrary({ dir, useGit: false })).created, []);
  assert.equal(await fs.readFile(path.join(dir, 'RULES.md'), 'utf8'), 'mine');
  // refresh proposes the template again.
  assert.ok((await refreshLibraryTemplates({ dir })).changed.includes('RULES.md'));
  const names = (await listLibrarySkills({ dir })).map((s) => s.name);
  for (const n of ['petalo-devlog-edit', 'petalo-make-skill']) assert.ok(names.includes(n), n);
});

test('linkLibrarySkills links each Skill once and leaves foreign names alone', async () => {
  const dir = await tmp('bb-lib-');
  const target = await tmp('bb-claude-');
  await initLibrary({ dir, useGit: false });
  await fs.mkdir(path.join(target, 'petalo-make-skill'));
  const first = await linkLibrarySkills({ dir, target });
  assert.ok(first.linked.includes('petalo-devlog-edit'));
  assert.ok(!first.linked.includes('petalo-make-skill'));
  assert.deepEqual(first.conflicts.map((c) => c.name), ['petalo-make-skill']);
  assert.match(await fs.readFile(path.join(target, 'petalo-devlog-edit', 'SKILL.md'), 'utf8'), /Devlog edit/);
  assert.deepEqual((await linkLibrarySkills({ dir, target })).already, first.linked);
});

test('a new Skill is a proposal: diff, reject, accept', { skip: !hasGit && 'git not installed' }, async () => {
  const dir = await tmp('bb-lib-');
  await initLibrary({ dir });
  await createLibrarySkill({ dir, name: 'Petalo Shorts!', description: 'Cuts a short. Use when asked for a short.' });
  assert.deepEqual((await libraryStatus({ dir })).changes.map((c) => c.file), ['skills/petalo-shorts/SKILL.md']);
  assert.match(await libraryDiff({ dir }), /\+description: Cuts a short/);
  await rejectLibraryChanges({ dir });
  assert.deepEqual((await libraryStatus({ dir })).changes, []);
  await createLibrarySkill({ dir, name: 'petalo-shorts' });
  const res = await acceptLibraryChanges({ dir, message: 'add shorts skill' });
  assert.equal(res.committed, true);
  assert.deepEqual((await libraryStatus({ dir })).changes, []);
  await assert.rejects(createLibrarySkill({ dir, name: 'petalo-shorts' }), /already exists/);
});

test('Lessons: library and project, same key replaced, project wins, CLI preferences', { skip: !hasGit && 'git not installed' }, async () => {
  const libraryDir = await tmp('bb-lib-');
  const projectDir = await tmp('bb-proj-');
  await initLibrary({ dir: libraryDir });
  const a = await addLesson({ libraryDir, text: 'Softer cut', key: 'cut-silence.noise-db', value: '-38' });
  assert.equal(a.lesson.value, -38);
  assert.equal(a.committed, true);
  const b = await addLesson({ libraryDir, text: 'Even softer', key: 'cut-silence.noise-db', value: '-40' });
  assert.deepEqual(b.replaced, [a.lesson.id]);
  await addLesson({ libraryDir, text: 'Keep the intro jingle' });
  await addLesson({ libraryDir, projectDir, scope: 'project', text: 'This one is noisy', key: 'cut-silence.noise-db', value: '-30' });

  const { lessons, preferences } = await listLessons({ libraryDir, projectDir });
  assert.equal(lessons.length, 3);
  assert.equal(preferences['cut-silence.noise-db'], -30);
  assert.equal((await loadPreferences({ libraryDir })).num('cut-silence.noise-db', -35), -40);
  assert.equal((await loadPreferences({ libraryDir })).num('missing', 7), 7);
  assert.match(await fs.readFile(path.join(libraryDir, 'LESSONS.md'), 'utf8'), /Even softer/);
  assert.deepEqual((await libraryStatus({ dir: libraryDir })).changes, []);

  await removeLesson(b.lesson.id, { libraryDir });
  assert.equal((await listLessons({ libraryDir })).lessons.length, 1);
  await assert.rejects(addLesson({ libraryDir, text: '  ' }), /needs text/);
});

test('parseLessonValue', () => {
  assert.equal(parseLessonValue('-0.5'), -0.5);
  assert.equal(parseLessonValue('true'), true);
  assert.equal(parseLessonValue('soft'), 'soft');
});
