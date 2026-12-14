import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  cutStats,
  pauseStats,
  combineMeasurements,
  compareToStyle,
  initLibrary,
  analyzeStyle,
  readStyle,
  listStyles,
  updateStyleLook,
  parseShowinfoTimes,
} from '../src/index.js';

test('cutStats: shot lengths and tempo', () => {
  const c = cutStats([2, 5, 7, 7.0001, 0.01], 10);
  assert.equal(c.cuts, 3);
  assert.equal(c.shotMedian, 2.5);
  assert.equal(c.cutsPerMinute, 18);
  assert.equal(c.shotShortest, 2);
  assert.equal(c.shotLongest, 3);
});

test('pauseStats and combineMeasurements', () => {
  const p = pauseStats([{ start: 1, end: 1.5 }, { start: 3, end: 4 }], 60);
  assert.deepEqual(p, { pausesPerMinute: 2, pauseMedian: 0.75, soundShare: 0.98 });
  const m = combineMeasurements([
    { duration: 60, cuts: { shotMedian: 2 }, pauses: { pausesPerMinute: 10 } },
    { duration: 180, cuts: { shotMedian: 4 }, pauses: { pausesPerMinute: 2 } },
  ]);
  assert.equal(m.shotMedian, 3.5);
  assert.equal(m.pausesPerMinute, 4);
});

test('compareToStyle notes big differences only', () => {
  const style = { name: 'fast', measured: { shotMedian: 2.5, hookCutsPerMinute: 20, pausesPerMinute: 10, pauseMedian: 0.4 } };
  const issues = compareToStyle({ cuts: { shotMedian: 6, hookCutsPerMinute: 19 }, pauses: { pausesPerMinute: 11, pauseMedian: 0.9 } }, style);
  assert.deepEqual(issues.map((i) => i.message.split(':')[0]), ['Typical shot length', 'Typical pause']);
  assert.match(issues[0].message, /Cut more often/);
});

test('parseShowinfoTimes', () => {
  const log = '[Parsed_showinfo_2 @ 000] n:   0 pts:  60 pts_time:2.0 duration:1\n[Parsed_showinfo_2 @ 000] n:   1 pts: 150 pts_time:5 x\n';
  assert.deepEqual(parseShowinfoTimes(log), [2, 5]);
});

let hasFfmpeg = true;
try {
  execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
} catch {
  hasFfmpeg = false;
}

test('analyzeStyle measures a Reference and keeps the look on re-analysis', { skip: !hasFfmpeg && 'ffmpeg not installed' }, async () => {
  const libraryDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bb-style-lib-'));
  await initLibrary({ dir: libraryDir, useGit: false });
  const ref = path.join(libraryDir, '..', `ref-${Date.now()}.mp4`);
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'color=red:s=320x180:r=15:d=2', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=15:d=3',
    '-f', 'lavfi', '-i', 'color=blue:s=320x180:r=15:d=2', '-f', 'lavfi', '-i', 'sine=f=300:d=7',
    '-filter_complex', "[0:v][1:v][2:v]concat=n=3:v=1:a=0[v];[3:a]volume=enable='between(t,3,3.8)':volume=0[a]",
    '-map', '[v]', '-map', '[a]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', ref]);

  const { dir, style } = await analyzeStyle({ name: 'Fast Devlog', files: [ref], libraryDir, frames: 3 });
  assert.equal(style.name, 'fast-devlog');
  assert.equal(style.perReference[0].cuts.cuts, 2);
  assert.ok(style.measured.pausesPerMinute > 0);
  assert.equal(style.frames.length, 2);
  for (const f of ['sheet.jpg', 'waveform.png', 'STYLE.md', style.frames[0].file]) {
    assert.ok((await fs.stat(path.join(dir, f))).size > 0, f);
  }
  // The Reference itself is not copied into the Library.
  assert.ok(!(await fs.readdir(dir)).some((f) => f.endsWith('.mp4')));

  await updateStyleLook('fast-devlog', { libraryDir, look: { subtitles: 'white, black outline' }, rules: ['cut fast'] });
  await assert.rejects(updateStyleLook('fast-devlog', { libraryDir, look: { colour: 'x' } }), /Unknown look field/);
  await analyzeStyle({ name: 'fast-devlog', files: [ref], libraryDir, frames: 1 });
  const again = await readStyle('fast-devlog', { libraryDir });
  assert.equal(again.look.subtitles, 'white, black outline');
  assert.deepEqual(again.rules, ['cut fast']);
  assert.match(await fs.readFile(path.join(dir, 'STYLE.md'), 'utf8'), /\*\*subtitles\*\*: white, black outline/);
  assert.deepEqual((await listStyles({ libraryDir }))[0].lookFilled, ['subtitles']);
});
