#!/usr/bin/env node
/**
 * Parity: the JS export mixdown (Web Audio) and the Rust renderer
 * (petalo-audio, used by the Wet Bounce) must produce the same audio from the
 * same Render Plan (ADR 0006).
 *
 *   npm run e2e:audio-parity
 *
 * Runs in the real app (the JS side needs OfflineAudioContext and the Tauri
 * ffmpeg decode). Each case renders a range of the "small" fixture both ways
 * and measures the difference as RMS in dBFS.
 *
 * Close Petalo before running (see perf/e2e/app.mjs).
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launchApp } from './app.mjs';

/** Speed 1: the renderers schedule the same samples; only float rounding differs. */
const SPEED_ONE_LIMIT_DB = -60;
/** Speed != 1: same WSOLA algorithm on both sides; allow its float drift. */
const STRETCH_LIMIT_DB = -30;

let app;
let page;

before(async () => {
  app = await launchApp({ preset: 'small', build: process.env.E2E_BUILD === '1', port: 9344, quiet: true });
  page = app.page;
});

after(async () => {
  await app?.close();
});

/**
 * Render [start, start + duration) of the project both ways and compare.
 * `speeds` maps every Nth audio clip to a speed, to exercise time-stretch.
 */
function compare({ start, duration, speeds = null }) {
  return page.evaluate(async ({ start, duration, speeds }) => {
    const core = await import('/node_modules/.vite/deps/@tauri-apps_api_core.js');
    const { mixdownAudio, clearExportAudioCache } = await import('/src/engine/exportRunner.js');
    const { buildAudioRenderPlan, serializeRenderPlan } = await import('/src/engine/audioRenderPlan.js');
    const { getTransitionAudioWindows } = await import('/src/engine/renderPipeline.js');

    const state = window.__PETALO_TEST__.editor.getState();
    let entities = state.entities;
    if (speeds) {
      let index = 0;
      entities = entities.map((entity) => {
        const audio = entity.components?.find((c) => c.type === 'AudioSource');
        if (!audio) return entity;
        const speed = speeds[index++ % speeds.length];
        return { ...entity, components: entity.components.map((c) => (c === audio ? { ...c, speed } : c)) };
      });
    }
    const args = {
      entities,
      exportStartTime: start,
      exportDuration: duration,
      sampleRate: 48000,
      tracks: state.tracks,
      mediaAssets: state.mediaAssets || [],
      transitionAudioWindows: getTransitionAudioWindows({ entities, tracks: state.tracks }),
    };
    const plan = buildAudioRenderPlan(args);

    clearExportAudioCache();
    const js = await mixdownAudio(args);

    const dir = await core.invoke('get_app_data_dir');
    const outPath = `${dir}/vst-cache/parity-${start}-${duration}.wav`;
    const started = performance.now();
    const report = await core.invoke('render_track_audio', { plan: serializeRenderPlan(plan), outPath, sessionId: null });
    const rustMs = Math.round(performance.now() - started);
    const bytes = await (await fetch(core.convertFileSrc(outPath))).arrayBuffer();
    const rust = new Float32Array(bytes, 44);

    let diff = 0;
    let ref = 0;
    let maxDiff = 0;
    const frames = Math.min(js.length, rust.length / 2);
    for (let ch = 0; ch < 2; ch++) {
      const a = js.getChannelData(ch);
      for (let i = 0; i < frames; i++) {
        const d = a[i] - rust[i * 2 + ch];
        diff += d * d;
        ref += a[i] * a[i];
        maxDiff = Math.max(maxDiff, Math.abs(d));
      }
    }
    const db = (energy) => 10 * Math.log10(energy / (frames * 2) + 1e-30);
    return {
      items: plan.items.length,
      stretched: plan.items.filter((item) => Math.abs(item.speed - 1) >= 1e-4).length,
      crossfaded: plan.items.filter((item) => item.gain).length,
      jsFrames: js.length,
      rustFrames: rust.length / 2,
      signalDb: db(ref),
      diffDb: db(diff),
      maxDiff,
      rustMs,
    };
  }, { start, duration, speeds });
}

function report(name, r) {
  console.log(`${name}: ${r.items} clips (${r.stretched} stretched, ${r.crossfaded} crossfaded), signal ${r.signalDb.toFixed(1)} dBFS, difference ${r.diffDb.toFixed(1)} dBFS (max ${r.maxDiff.toExponential(2)}), Rust ${r.rustMs} ms`);
}

test('speed 1 with transitions: Rust matches the JS mixdown', async () => {
  for (const [start, duration] of [[0, 60], [120, 45]]) {
    const r = await compare({ start, duration });
    report(`${start}-${start + duration}s`, r);
    assert.equal(r.rustFrames, r.jsFrames, 'same length');
    assert.ok(r.items > 0 && r.crossfaded > 0, 'the range has clips and crossfades');
    assert.ok(r.signalDb > -40, 'the range is not silent');
    assert.ok(r.diffDb < SPEED_ONE_LIMIT_DB, `difference ${r.diffDb.toFixed(1)} dBFS is above ${SPEED_ONE_LIMIT_DB}`);
  }
});

test('speed != 1 (WSOLA on both sides): Rust matches the JS mixdown', async () => {
  const r = await compare({ start: 0, duration: 60, speeds: [1, 1.25, 0.8] });
  report('0-60s, speeds 1/1.25/0.8', r);
  assert.equal(r.rustFrames, r.jsFrames, 'same length');
  assert.ok(r.stretched > 0, 'some clips are time-stretched');
  assert.ok(r.diffDb < STRETCH_LIMIT_DB, `difference ${r.diffDb.toFixed(1)} dBFS is above ${STRETCH_LIMIT_DB}`);
});
