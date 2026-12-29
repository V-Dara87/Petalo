#!/usr/bin/env node
/**
 * Renders Scripts in the real app and lays the frames out on contact sheets,
 * to look at them in Khmer and Japanese, portrait and landscape.
 *
 *   node perf/tools/scriptGallery.mjs --scripts <folder> --media <folder> [--shape tall|wide] [--only A,B]
 *
 * --media holds tall.mp4 (1080x1920), wide.mp4 (1920x1080) and the pictures
 * named in perf/fixtures/gallerySamples.mjs. Output: perf/.tmp/gallery/<shape>/
 * (one PNG per frame, sheet-N.png). Close Petalo before running.
 */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { addScriptEntity, requestEditorFramePng, setCue } from '../../packages/blahblah-core/src/index.js';
import { launchApp } from '../e2e/app.mjs';
import { SAMPLES } from '../fixtures/gallerySamples.mjs';

const PERF_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FFMPEG = path.join(PERF_ROOT, '..', 'src-tauri', 'binaries', 'ffmpeg-x86_64-pc-windows-msvc.exe');
const { values: args } = parseArgs({ options: { scripts: { type: 'string' }, media: { type: 'string' }, shape: { type: 'string', default: 'tall,wide' }, only: { type: 'string' } } });
if (!args.scripts || !args.media) {
  console.error('Usage: scriptGallery.mjs --scripts <folder> --media <folder> [--shape tall|wide] [--only A,B]');
  process.exit(2);
}
const only = args.only?.split(',');
const names = readdirSync(args.scripts).filter((f) => /\.jsx?$/.test(f)).map((f) => f.replace(/\.jsx?$/, ''))
  .filter((name) => SAMPLES[name] && (!only || only.includes(name)));

const track = (id, name) => ({ id, name, type: 'layer', parentTrackId: null, muted: false, solo: false, locked: false, visible: true, volume: 1, fx: [], fxBypassAll: false });
const isPicture = (value) => typeof value === 'string' && /\.(png|jpg)$/.test(value);
const withAssets = (props) => Object.fromEntries(Object.entries(props).map(([k, v]) => [k, isPicture(v) ? `asset-${v.replace(/[^a-zA-Z0-9_-]/g, '_')}` : v]));

/** One clip per script and language, one after another, over looping footage. */
function writeProject(dir, shape) {
  rmSync(dir, { recursive: true, force: true });
  for (const sub of ['scripts', 'prefabs', 'media']) mkdirSync(path.join(dir, sub), { recursive: true });
  for (const f of readdirSync(args.media)) if (!/\.mp4$/.test(f) || f === `${shape}.mp4`) cpSync(path.join(args.media, f), path.join(dir, 'media', f));
  for (const name of names) cpSync(path.join(args.scripts, `${name}.jsx`), path.join(dir, 'scripts', `${name}.jsx`));
  const project = {
    name: `gallery-${shape}`, version: '1.0', schemaVersion: 1, createdAt: Date.now(), lastModified: Date.now(),
    resolution: shape === 'tall' ? { width: 1080, height: 1920 } : { width: 1920, height: 1080 },
    tracks: [track('track-1', 'Footage'), track('track-2', 'Scripts')], entities: [], scriptIndex: [],
  };
  const shots = [];
  let at = 0;
  for (const name of names) {
    const sample = SAMPLES[name];
    for (const lang of ['km', 'ja']) {
      const clip = addScriptEntity(project, { name: `${name} ${lang}`, scriptName: name, trackId: 'track-2', startTime: at, duration: sample.duration, props: withAssets({ ...sample.props, ...sample[lang] }) });
      for (const [cue, time] of Object.entries(sample.cues || {})) setCue(project, clip.id, { name: cue, time });
      sample.times.forEach((t, i) => shots.push({ name, lang, i, time: at + t }));
      at += sample.duration;
    }
  }
  const src = `media/${shape}.mp4`;
  for (let t = 0, n = 0; t < at; t += 7.5, n++) {
    project.entities.push({
      id: `go-footage-${n}`, name: `Footage ${n}`, tag: 'Untagged', layer: 'Default', active: true, parentId: null, trackId: 'track-1',
      startTime: t, duration: 7.5, type: 'video', src, color: '#6366f1', keyframes: {},
      components: [
        { type: 'Transform', x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1, opacity: 1, pivotX: 0, pivotY: 0 },
        { type: 'VideoRenderer', src, volume: 0, speed: 1, mediaOffset: 0 },
      ],
    });
  }
  writeFileSync(path.join(dir, 'project.json'), JSON.stringify(project, null, 2));
  const projectFile = path.join(dir, 'gallery.blahblah');
  writeFileSync(projectFile, JSON.stringify({ blahblah: 'project', format: 1 }));
  return { projectFile, shots };
}

function sheet(files, columns, size, out) {
  const inputs = files.flatMap((f) => ['-i', f]);
  const cells = files.map((_, i) => `[${i}]scale=${size.w}:${size.h},pad=${size.w + 6}:${size.h + 6}:3:3:white[c${i}]`);
  const layout = files.map((_, i) => `${(i % columns) * (size.w + 6)}_${Math.floor(i / columns) * (size.h + 6)}`).join('|');
  const filter = `${cells.join(';')};${files.map((_, i) => `[c${i}]`).join('')}xstack=inputs=${files.length}:layout=${layout}:fill=white`;
  const run = spawnSync(FFMPEG, ['-v', 'error', '-y', ...inputs, '-filter_complex', filter, '-frames:v', '1', out]);
  if (run.status !== 0) console.error(String(run.stderr));
}

for (const shape of args.shape.split(',')) {
  const dir = path.join(PERF_ROOT, '.tmp', 'projects', `gallery-${shape}`);
  const out = path.join(PERF_ROOT, '.tmp', 'gallery', shape);
  if (!only) rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const { projectFile, shots } = writeProject(dir, shape);
  const app = await launchApp({ projectFile, quiet: true, port: 9345 });
  const problems = new Set();
  app.page.on('console', (msg) => { if (msg.type() === 'error') problems.add(msg.text().slice(0, 300)); });
  try {
    const started = Date.now();
    for (const shot of shots) {
      const ask = () => requestEditorFramePng(dir, { time: shot.time, maxSize: 960, timeoutMs: 20_000 });
      const png = await ask() || await ask(); // the first frame also compiles the scripts
      if (png) writeFileSync(path.join(out, `${shot.name}-${shot.lang}-${shot.i}.png`), png);
      else console.error(`no frame: ${shot.name} ${shot.lang} ${shot.time}`);
    }
    console.log(`${shape}: ${shots.length} frames in ${((Date.now() - started) / 1000).toFixed(0)} s`);
  } finally {
    await app.close();
  }
  for (const text of problems) console.log(`  console: ${text}`);
  const perSheet = shape === 'tall' ? 3 : 4;
  for (let n = 0; n * perSheet < names.length; n++) {
    const files = names.slice(n * perSheet, (n + 1) * perSheet)
      .flatMap((name) => ['km', 'ja'].flatMap((lang) => [0, 1, 2].map((i) => path.join(out, `${name}-${lang}-${i}.png`)))).filter((f) => existsSync(f));
    if (files.length > 1) sheet(files, shape === 'tall' ? 6 : 3, shape === 'tall' ? { w: 324, h: 576 } : { w: 560, h: 315 }, path.join(out, `sheet-${n + 1}.png`));
  }
}
