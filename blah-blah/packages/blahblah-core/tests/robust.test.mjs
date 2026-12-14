import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  initProject,
  loadProject,
  updateProject,
  previewProjectUpdate,
  findProjectProblems,
  ProjectValidationError,
  summarizeProjectChange,
  formatProjectChange,
  createCheckpoint,
  listCheckpoints,
  restoreCheckpoint,
  textUnits,
  findSubtitleIssues,
  judgeMeasurements,
  parseLoudnormJson,
  parseBlackDetect,
  contactSheetPlan,
  runReview,
} from '../src/index.js';

async function tempProject(name = 'Robust') {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bb-robust-'));
  await initProject({ dir, name });
  return dir;
}

const clip = (id, extra = {}) => ({ id, name: id, trackId: 'track-1', startTime: 0, duration: 2, components: [], ...extra });

test('a save that would break project.json is refused and nothing is written', async () => {
  const dir = await tempProject();
  await updateProject(dir, (p) => { p.entities.push(clip('a')); });
  const before = await fs.readFile(path.join(dir, 'project.json'), 'utf8');
  await assert.rejects(
    updateProject(dir, (p) => { p.entities.push(clip('b', { trackId: 'nope', duration: NaN })); }),
    (err) => err instanceof ProjectValidationError && err.problems.length === 2,
  );
  assert.equal(await fs.readFile(path.join(dir, 'project.json'), 'utf8'), before);
});

test('old oddities do not block unrelated edits', async () => {
  const dir = await tempProject();
  // An older file with a clip on a missing track: the editor tolerates it.
  await updateProject(dir, (p) => { p.entities.push(clip('old', { trackId: 'gone' })); }, { validate: false });
  await updateProject(dir, (p) => { p.name = 'Still editable'; });
  const { project } = await loadProject(dir);
  assert.equal(project.name, 'Still editable');
  assert.deepEqual(findProjectProblems(project), ['clip "old": track "gone" does not exist']);
});

test('findProjectProblems catches the usual breakages', () => {
  const problems = findProjectProblems({
    tracks: [{ id: 't' }, { id: 't' }],
    entities: [clip('x', { trackId: 't', parentId: 'x' }), clip('x', { trackId: 't', startTime: -1 }),
      { id: 'y', trackId: 't', startTime: 0, duration: 1, components: [{ type: 'SubtitleTrack', phrases: [{ id: 'p', startTime: 2, endTime: 1 }] }] }],
  });
  assert.ok(problems.includes('track id "t" is used twice'));
  assert.ok(problems.includes('clip id "x" is used twice'));
  assert.ok(problems.includes('clip "x": is its own parent'));
  assert.ok(problems.includes('clip "x": startTime is negative'));
  assert.ok(problems.includes('clip "y": subtitle phrase "p" has bad times'));
});

test('previewProjectUpdate reports the change and writes nothing', async () => {
  const dir = await tempProject();
  await updateProject(dir, (p) => { p.entities.push(clip('a'), clip('b')); });
  const before = await fs.readFile(path.join(dir, 'project.json'), 'utf8');
  const { changes, problems, result } = await previewProjectUpdate(dir, (p) => {
    p.entities = p.entities.filter((e) => e.id !== 'a');
    p.entities[0].startTime = 5;
    return 'ok';
  });
  assert.equal(result, 'ok');
  assert.deepEqual(problems, []);
  assert.deepEqual(changes.clips.removed.map((c) => c.id), ['a']);
  assert.deepEqual(changes.clips.changed, [{ id: 'b', name: 'b', fields: ['startTime'] }]);
  assert.match(formatProjectChange(changes), /1 clip\(s\) REMOVED: a \(a\)/);
  assert.equal(await fs.readFile(path.join(dir, 'project.json'), 'utf8'), before);
});

test('summarizeProjectChange ignores lastModified', () => {
  assert.equal(summarizeProjectChange({ lastModified: 1, entities: [] }, { lastModified: 2, entities: [] }).empty, true);
});

test('a checkpoint undoes a whole session, scripts included', async () => {
  const dir = await tempProject();
  await fs.writeFile(path.join(dir, 'scripts', 'Title.js'), 'export default 1;');
  await updateProject(dir, (p) => { p.entities.push(clip('keep')); });
  const cp = await createCheckpoint(dir, { label: 'AI session' });
  assert.equal(cp.scripts, 2); // Title.js + jsconfig.json

  await updateProject(dir, (p) => { p.entities = [clip('new')]; });
  await fs.writeFile(path.join(dir, 'scripts', 'Title.js'), 'export default 2;');
  await fs.writeFile(path.join(dir, 'scripts', 'Extra.js'), 'export default 3;');

  const dry = await restoreCheckpoint(dir, 'latest', { dryRun: true });
  assert.equal(dry.dryRun, true);
  assert.deepEqual(dry.scriptsChanged, ['Title.js']);
  assert.equal((await loadProject(dir)).project.entities[0].id, 'new');

  const res = await restoreCheckpoint(dir, 'ai-session');
  assert.deepEqual(res.scriptsAddedSince, ['Extra.js']);
  assert.deepEqual((await loadProject(dir)).project.entities.map((e) => e.id), ['keep']);
  assert.equal(await fs.readFile(path.join(dir, 'scripts', 'Title.js'), 'utf8'), 'export default 1;');
  assert.equal((await listCheckpoints(dir))[0].label, 'AI session');
});

test('old checkpoints are pruned', async () => {
  const dir = await tempProject();
  for (let i = 0; i < 4; i++) await createCheckpoint(dir, { label: `c${i}`, now: new Date(Date.UTC(2026, 0, 1, 0, 0, i)), keep: 2 });
  assert.deepEqual((await listCheckpoints(dir)).map((c) => c.label), ['c3', 'c2']);
});

test('textUnits counts Japanese as full width', () => {
  assert.equal(textUnits('はじめまして'), 6);
  assert.equal(textUnits('abc'), 1.7);
});

test('subtitle checks: too long, flashing, too fast', () => {
  const project = {
    entities: [{ id: 's', startTime: 10, duration: 30, components: [{ type: 'SubtitleTrack', phrases: [
      { startTime: 0, endTime: 4.99, text: 'あ'.repeat(58) },
      { startTime: 5, endTime: 5.2, text: 'はい' },
      { startTime: 6, endTime: 7, text: 'あ'.repeat(20) },
      { startTime: 8, endTime: 12, text: 'ちょうどいい長さ' },
    ] }] }],
  };
  const checks = findSubtitleIssues(project).map((i) => i.check);
  assert.deepEqual(checks, ['subtitle-too-long', 'subtitle-flash', 'subtitle-too-fast']);
});

test('judgeMeasurements: loudness, peak, pauses, black frames', () => {
  const issues = judgeMeasurements({
    loudness: { integratedLufs: -20, truePeakDb: 0.2 },
    pauses: [{ start: 3, end: 3.5 }, { start: 10, end: 13 }],
    black: [{ start: 0, end: 0.6, duration: 0.6 }, { start: 20, end: 21, duration: 1 }],
    duration: 60,
  });
  assert.deepEqual(issues.map((i) => `${i.check}:${i.severity}`),
    ['loudness:warn', 'true-peak:warn', 'long-pause:info', 'black-frames:info', 'black-frames:warn']);
});

test('ffmpeg log parsers', () => {
  const log = '[Parsed_loudnorm_1 @ 0]\n{\n\t"input_i" : "-22.02",\n\t"input_tp" : "-17.65",\n\t"input_lra" : "4.80"\n}\n'
    + '[blackdetect @ 0] black_start:5 black_end:6.5 black_duration:1.5\n';
  assert.deepEqual(parseLoudnormJson(log), { integratedLufs: -22.02, truePeakDb: -17.65, lra: 4.8 });
  assert.deepEqual(parseBlackDetect(log), [{ start: 5, end: 6.5, duration: 1.5 }]);
  assert.equal(parseLoudnormJson('nothing'), null);
});

test('contactSheetPlan caps the tile count', () => {
  const short = contactSheetPlan(12, { every: 2 });
  assert.deepEqual(short.times, [1, 3, 5, 7, 9, 11]);
  const long = contactSheetPlan(3600, { every: 10 });
  assert.equal(long.times.length, 40);
  assert.equal(long.rows, 8);
});

let hasFfmpeg = true;
try {
  execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
} catch {
  hasFfmpeg = false;
}

test('runReview checks a real video and writes the report', { skip: !hasFfmpeg && 'ffmpeg not installed' }, async () => {
  const dir = await tempProject('Review');
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=15:d=8', '-f', 'lavfi', '-i', 'sine=f=440:d=8',
    '-filter_complex', "[0:v]drawbox=enable='between(t,3,4.5)':c=black:t=fill[v];[1:a]volume=enable='between(t,5,7.5)':volume=0[a]",
    '-map', '[v]', '-map', '[a]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', path.join(dir, 'out.mp4')]);
  const report = await runReview(dir, { video: 'out.mp4', every: 2 });
  const checks = report.issues.map((i) => i.check);
  assert.ok(checks.includes('loudness'));
  assert.ok(checks.includes('black-frames'));
  assert.ok(checks.includes('long-pause'));
  assert.ok((await fs.stat(report.sheet.path)).size > 1000);
  assert.match(await fs.readFile(report.markdownPath, 'utf8'), /## Contact sheet/);
});
