#!/usr/bin/env node
/**
 * Timeline micro-benchmarks — the pure, non-React parts of the canvas timeline,
 * measured on synthetic projects (perf/fixtures/syntheticProject.mjs).
 *
 *   npm run bench                    small + medium + large, compare with baseline
 *   npm run bench -- --preset huge   one preset
 *   npm run bench -- --save-baseline make this run the baseline
 *   npm run bench -- --check         exit 1 if anything regressed (for CI / pre-commit)
 *   npm run bench -- --filter draw   only cases whose name contains "draw"
 *
 * What each case means for the user:
 *   scene.build          one zoom frame (the scene is rebuilt whenever zoom or
 *                        any clip changes) — also the cost of every edit commit
 *   scene.zoomGesture    one wheel notch of eased zoom (~10 rebuilds)
 *   draw.*               one canvas frame (scroll / hover / drag preview), drawn
 *                        on a real Skia canvas (@napi-rs/canvas, the same engine
 *                        Chromium/WebView2 uses), at three zoom levels
 *   hitTest              one hover/pointer-move lookup
 *   itemsInRect          one lasso-move lookup
 *   dragPreview          one move-drag frame's preview geometry
 *
 * NOT measured here: React renders, DOM, layout, the browser's compositor.
 * Those are the E2E tool's job (npm run perf:e2e).
 */
import { performance } from 'node:perf_hooks';
import { buildTimelineScene } from '../../src/utils/timelineScene.js';
import { drawTimelineScene } from '../../src/components/Timeline/canvas/drawTimeline.js';
import { buildDragPreviewOverrides } from '../../src/utils/dragPreview.js';
import { makeSyntheticProject, makeRng, PRESETS } from '../fixtures/syntheticProject.mjs';
import {
  summarize, fmtMs, parseArgs, environmentInfo,
  saveResults, saveBaseline, loadBaseline, compareToBaseline, printComparison,
} from '../lib/stats.mjs';

const args = parseArgs();
const presets = args.preset ? String(args.preset).split(',') : ['small', 'medium', 'large'];
const filter = args.filter ? String(args.filter) : null;
const VIEW = { width: 1600, height: 420 };

/** Canvas backend: Skia via @napi-rs/canvas when available, else a no-op context (JS cost only). */
async function makeContext() {
  try {
    const { createCanvas } = await import('@napi-rs/canvas');
    const canvas = createCanvas(VIEW.width, VIEW.height);
    return { ctx: canvas.getContext('2d'), backend: 'skia (@napi-rs/canvas)' };
  } catch {
    const noop = () => {};
    const ctx = new Proxy({}, {
      get: (target, key) => (key in target ? target[key] : key === 'measureText' ? () => ({ width: 40 }) : key === 'getTransform' ? () => ({ a: 1, b: 0 }) : noop),
      set: (target, key, value) => { target[key] = value; return true; },
    });
    return { ctx, backend: 'stub (JS cost only — install @napi-rs/canvas for real draw times)' };
  }
}

/**
 * Time `fn` adaptively: warm up, then run until both `minRuns` runs and
 * `minTimeMs` have passed. Returns per-run samples in ms.
 */
function measure(fn, { warmup = 5, minRuns = 20, minTimeMs = 400, maxRuns = 2000 } = {}) {
  for (let i = 0; i < warmup; i++) fn(i);
  const samples = [];
  const started = performance.now();
  for (let i = 0; samples.length < maxRuns && (samples.length < minRuns || performance.now() - started < minTimeMs); i++) {
    const t0 = performance.now();
    fn(i);
    samples.push(performance.now() - t0);
  }
  return summarize(samples);
}

/** A plausible peak envelope, so audio cards draw a real waveform. */
function fakeEnvelope(buckets = 1024) {
  const rng = makeRng(11);
  const mins = new Float32Array(buckets);
  const maxs = new Float32Array(buckets);
  const rms = new Float32Array(buckets);
  for (let i = 0; i < buckets; i++) {
    const a = 0.2 + 0.8 * rng();
    maxs[i] = a;
    mins[i] = -a;
    rms[i] = a * 0.6;
  }
  return { mins, maxs, rms };
}

async function main() {
  const { ctx, backend } = await makeContext();
  const env = await environmentInfo();
  const envelope = fakeEnvelope();
  const cases = {};

  console.log(`Timeline benchmarks — canvas: ${backend}`);
  console.log(`${env.cpu} (${env.cores} cores), Node ${env.node}\n`);

  const run = (name, fn, opts) => {
    if (filter && !name.includes(filter)) return;
    const s = measure(fn, opts);
    cases[name] = s;
    console.log(`  ${name.padEnd(36)} median ${fmtMs(s.median).padStart(8)} ms   p95 ${fmtMs(s.p95).padStart(8)} ms   (${s.n} runs)`);
  };

  for (const preset of presets) {
    if (!PRESETS[preset]) throw new Error(`Unknown preset "${preset}"`);
    const { tracks, entities, stats } = makeSyntheticProject({ preset, audioSrc: 'media/tone.wav' });
    const mediaAssets = [{ url: 'media/tone.wav' }];
    console.log(`\n[${preset}] ${stats.entities} clips, ${stats.tracks} tracks, ${stats.durationSec}s`);

    const sceneAt = (pps) => buildTimelineScene({ tracks, clips: entities, pixelsPerSecond: pps, mediaAssets });

    run(`${preset}/scene.build`, () => sceneAt(40));
    run(`${preset}/scene.zoomGesture`, () => {
      for (let step = 0; step < 10; step++) sceneAt(40 + step * 3);
    }, { minRuns: 5, minTimeMs: 300 });

    for (const pps of [4, 40, 240]) {
      const scene = sceneAt(pps);
      const contentWidth = stats.durationSec * pps;
      const rng = makeRng(pps);
      const views = Array.from({ length: 32 }, () => ({
        scrollLeft: Math.max(0, rng() * Math.max(0, contentWidth - VIEW.width)),
        scrollTop: 0,
        width: VIEW.width,
        height: VIEW.height,
      }));
      const state = {
        selectedIds: entities.slice(0, 20).map((e) => e.id),
        hover: { clipId: entities[5].id, zone: 'body' },
        peaksFor: () => envelope,
        peaksPending: () => false,
      };
      run(`${preset}/draw.frame@${pps}pps`, (i) => {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        drawTimelineScene(ctx, { scene, view: views[i % views.length], state });
      });
    }

    const scene = sceneAt(40);
    const rng = makeRng(99);
    const maxX = stats.durationSec * 40;
    const points = Array.from({ length: 512 }, () => [rng() * maxX, rng() * scene.totalHeight]);
    run(`${preset}/hitTest`, (i) => {
      const [x, y] = points[i % points.length];
      scene.hitTest(x, y);
    }, { minRuns: 500, minTimeMs: 200 });

    const rects = points.map(([x, y]) => ({ x0: x, y0: 0, x1: x + 600, y1: y }));
    run(`${preset}/itemsInRect`, (i) => scene.itemsInRect(rects[i % rects.length]), { minRuns: 200, minTimeMs: 200 });

    // Same shape utils/dragPreview.js keeps internally: id -> pending updates.
    const moving = new Map(entities.slice(0, 50).map((e) => [e.id, { startTime: e.startTime + 1.5, trackId: e.trackId }]));
    run(`${preset}/dragPreview(50 clips)`, () => buildDragPreviewOverrides(scene, moving), { minRuns: 100, minTimeMs: 200 });
  }

  // Compare medians with the saved baseline (lower is better).
  const medians = Object.fromEntries(Object.entries(cases).map(([k, v]) => [k, v.median]));
  const result = { kind: 'bench', date: new Date().toISOString(), env, backend, cases };
  const file = await saveResults('bench', result);
  console.log(`\nSaved ${file}`);

  if (args['save-baseline']) {
    const baselineFile = await saveBaseline('bench', { ...result, medians });
    console.log(`Baseline saved: ${baselineFile}`);
    return;
  }

  const baseline = await loadBaseline('bench');
  if (!baseline) {
    console.log('No baseline yet. Save one with: npm run bench -- --save-baseline');
    return;
  }
  if (baseline.env?.cpu !== env.cpu) {
    console.log(`\nNote: the baseline was recorded on a different CPU (${baseline.env?.cpu}). Compare with care.`);
  }
  const regressions = printComparison(compareToBaseline(medians, baseline.medians, { threshold: Number(args.threshold) || 0.15 }));
  if (regressions > 0) {
    console.log(`\n${regressions} case(s) slower than the baseline.`);
    if (args.check) process.exitCode = 1;
  } else {
    console.log('\nNo regressions.');
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
