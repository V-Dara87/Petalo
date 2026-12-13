#!/usr/bin/env node
/**
 * End-to-end tests for VST3 Inserts, run against the real Tauri app and the
 * real plugins installed on this machine.
 *
 *   npm run e2e:vst
 *   E2E_BUILD=1 npm run e2e:vst    cargo build the debug app first
 *
 * Needs Windows, the vsthost sidecar (npm run sidecars -- --only vst) and the
 * free plugins OTT (Xfer) and VEA (iZotope) in the standard VST3 folder; the
 * tests that need a missing plugin are skipped. Plugin editors open on screen
 * and close themselves; the editor monitor plays a few seconds of the test
 * tone on the default output device.
 *
 * Close Petalo before running (see perf/e2e/app.mjs).
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { launchApp } from './app.mjs';

const VST3_DIR = path.join(process.env.CommonProgramFiles || 'C:\\Program Files\\Common Files', 'VST3');
const OTT = path.join(VST3_DIR, 'OTT.vst3');
const VEA = path.join(VST3_DIR, 'iZotope', 'VEA.vst3');
const EDITOR_AUTO_CLOSE_MS = 2500;

let app;
let page;
/** The audio track with the longest span in the "small" fixture (~5 min). */
let target;

before(async () => {
  app = await launchApp({ preset: 'small', build: process.env.E2E_BUILD === '1', port: 9338, quiet: true });
  page = app.page;
  await page.evaluate((autoCloseMs) => {
    window.__PETALO_TEST__.vstEditorAutoCloseMs = autoCloseMs;
    localStorage.setItem('blahblah.audioSettings.v1', JSON.stringify({ vstEnabled: true }));
    window.dispatchEvent(new CustomEvent('blahblah:audio-settings-changed'));
  }, EDITOR_AUTO_CLOSE_MS);
  target = await page.evaluate(() => {
    const { tracks, entities } = window.__PETALO_TEST__.editor.getState();
    const spans = tracks.map((track, index) => {
      const own = entities.filter((e) => e.trackId === track.id && e.type === 'audio');
      const end = Math.max(0, ...own.map((e) => e.startTime + e.duration));
      return { id: track.id, index, clips: own.length, end };
    });
    return spans.sort((a, b) => b.end - a.end)[0];
  });
  await page.getByText('Mixer', { exact: true }).first().click();
  await page.waitForSelector('.fx-slots');
});

after(async () => {
  await app?.close();
});

const vstLog = () => page.evaluate(() => (window.__PETALO_TEST__.vstLog || []).map((e) => ({
  command: e.args[0],
  args: e.args,
  done: Boolean(e.endedAt),
  ms: e.endedAt ? e.endedAt - e.startedAt : null,
  error: e.error || null,
  result: e.result || null,
})));

const fxEntry = (trackId) => page.evaluate((id) => window.__PETALO_TEST__.trackFx.getState().byTrack[id] || null, trackId);

/** Progress-bar labels seen in the Mixer while waiting (see waitForEntry). */
const progressLabels = new Set();

async function waitForEntry(trackId, statuses, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let entry = null;
  while (Date.now() < deadline) {
    entry = await fxEntry(trackId);
    for (const label of await page.locator('.fx-progress-label').allTextContents()) progressLabels.add(label);
    if (entry && statuses.includes(entry.status)) return entry;
    await page.waitForTimeout(200);
  }
  return entry;
}

async function waitForCommand(command, count, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const done = (await vstLog()).filter((e) => e.command === command && e.done);
    if (done.length >= count) return done;
    await page.waitForTimeout(300);
  }
  return (await vstLog()).filter((e) => e.command === command && e.done);
}

async function addInsert(trackIndex, pluginName) {
  await page.locator('.fx-add-slot').nth(trackIndex).click();
  await page.waitForSelector('.fx-picker-item', { timeout: 180_000 });
  await page.locator('.fx-picker-item', { hasText: pluginName }).first().click();
}

test('the mixer receives the Insert actions (AUD / rebuild buttons can appear)', async () => {
  const actions = await page.evaluate(async () => {
    const store = await import('/src/utils/trackFxStore.js');
    const a = store.getTrackFxActions();
    return a ? Object.keys(a).sort() : null;
  });
  assert.deepEqual(actions, ['audition', 'bounceNow', 'clearCache', 'openEditor']);
});

test('a single-plugin rescan (--bundle) is accepted by the app', { skip: !existsSync(OTT) && 'OTT not installed' }, async () => {
  const outcome = await page.evaluate(async (bundle) => {
    const { scanVstPlugins } = await import('/src/services/vstHostRunner.js');
    try {
      const result = await scanVstPlugins({ bundles: [bundle] });
      return { names: result.plugins.map((p) => p.name) };
    } catch (error) {
      return { error: String(error?.message || error) };
    }
  }, OTT);
  assert.equal(outcome.error, undefined, outcome.error);
  assert.deepEqual(outcome.names, ['OTT']);
});

test('adding OTT to a 5-minute track opens its editor with live audio and bounces the whole track', { skip: !existsSync(OTT) && 'OTT not installed', timeout: 300_000 }, async () => {
  assert.ok(target.end > 200, `fixture track is long (${target.end}s)`);
  await addInsert(target.index, 'OTT');

  // The add flow opens the editor at once; the monitor loops the track through
  // the plugin while it is open.
  const [editor] = await waitForCommand('editor', 1, 60_000);
  assert.ok(editor, 'the editor ran');
  assert.equal(editor.error, null);
  assert.equal(editor.result.editorOpened, true);
  assert.ok(editor.args.includes('--in'), 'the editor was given monitor audio');
  assert.equal(editor.result.monitor.fed, true, 'audio was fed through the plugin while the editor was open');

  const entry = await waitForEntry(target.id, ['ready', 'error'], 180_000);
  assert.equal(entry?.status, 'ready', `bounce finished: ${JSON.stringify(entry)}`);
  assert.ok(existsSync(entry.path), 'the Wet Bounce file exists');
  // ~5 min of stereo float at 48 kHz: anything far smaller is a cut-off file.
  const expectedBytes = target.end * 48000 * 8;
  assert.ok(statSync(entry.path).size > expectedBytes * 0.9, `wet file is ${statSync(entry.path).size} bytes`);

  const process = (await vstLog()).filter((e) => e.command === 'process' && e.done).at(-1);
  assert.equal(process.error, null);
  assert.deepEqual(process.result.slots.map((s) => s.name), ['OTT']);

  // The dry audio and the editor's monitor audio were rendered in Rust from a
  // Render Plan: no audio samples crossed IPC (ADR 0006).
  const renders = await page.evaluate(() => window.__PETALO_TEST__.audioRenderLog || []);
  const dry = renders.filter((r) => r.outPath.endsWith('.dry.wav'));
  assert.ok(dry.length >= 1, 'the bounce rendered its dry audio in Rust');
  assert.ok(renders.some((r) => /monitor-/.test(r.outPath)), 'the editor monitor audio was rendered in Rust');
  assert.ok(dry.at(-1).report.itemsMixed > 0);
  console.log(`dry render of ${target.end.toFixed(0)} s: ${dry.at(-1).ms} ms (decode ${dry.at(-1).report.decodeMs} ms), VST Host process: ${process.ms} ms`);
  assert.ok(dry.at(-1).ms + process.ms < 15_000, 'a five-minute bounce finishes in under 15 s');

  // While it worked, the Mixer showed what it was doing.
  const labels = [...progressLabels];
  assert.ok(labels.some((l) => /Processing OTT/.test(l)), `progress labels seen: ${JSON.stringify(labels)}`);
  assert.equal(await page.locator('.fx-progress').count(), 0, 'the bar is gone when the bounce is done');

  // The mixer shows a ready (green) status and no error for this track.
  const strip = page.locator('.fx-slots').nth(target.index);
  await assert.doesNotReject(strip.locator('.fx-status-dot.is-ready').waitFor({ timeout: 5000 }));
  assert.equal(await strip.locator('.fx-slots-error').count(), 0);
});

test('during playback the wet file plays and the dry clip is muted', { skip: !existsSync(OTT) && 'OTT not installed' }, async () => {
  const entry = await fxEntry(target.id);
  assert.equal(entry?.status, 'ready');
  await page.evaluate(async () => {
    const { isTrackFxPreviewActive } = await import('/src/utils/trackFxStore.js');
    window.__vstDryMuted = isTrackFxPreviewActive;
    const { getTrackPeakDb } = await import('/src/utils/mediaAudio.js');
    window.__vstPeakDb = getTrackPeakDb;
  });
  // The fixture track starts within the first second; play from the start.
  await page.locator('.preview-transport-bar button[title="Jump to Start (0s)"]').click();
  await page.evaluate(() => document.activeElement?.blur());
  await page.mouse.move(5, 5);
  await page.keyboard.press('Space');
  // The track meter taps the signal after the gain node, i.e. what reaches
  // the speakers. A wet element loaded without CORS plays (currentTime moves)
  // but Web Audio feeds silence from it, so this is the audibility check.
  const peakDb = await page.evaluate(async (id) => {
    let peak = -Infinity;
    const until = performance.now() + 2500;
    while (performance.now() < until) {
      peak = Math.max(peak, window.__vstPeakDb(id));
      await new Promise((r) => setTimeout(r, 50));
    }
    return peak;
  }, target.id);
  const playing = await page.evaluate((id) => ({
    wet: window.__PETALO_TEST__.trackFx.wetAudio().find((w) => w.trackId === id),
    dryMuted: window.__vstDryMuted(id),
  }), target.id);
  await page.keyboard.press('Space');
  assert.ok(playing.wet, 'a wet audio element exists for the track');
  assert.equal(playing.wet.path, entry.path);
  assert.equal(playing.wet.paused, false, 'the wet file is playing');
  assert.ok(playing.wet.currentTime > 0, 'the wet file advanced');
  assert.equal(playing.dryMuted, true, 'the dry clip is muted while the wet file plays');
  assert.ok(peakDb > -60, `the wet file is audible on the track meter (peak ${peakDb} dBFS)`);
});

test('two bounces of the same track at once share one VST Host run', { skip: !existsSync(OTT) && 'OTT not installed', timeout: 300_000 }, async () => {
  // The Mixer's background bounce and an export can ask for the same track at
  // the same time; they used to collide on the same temporary files.
  const entry = await fxEntry(target.id);
  assert.equal(entry?.status, 'ready');
  const before = (await vstLog()).filter((e) => e.command === 'process').length;
  const results = await page.evaluate(async ({ id, path }) => {
    // Bare specifiers only resolve inside Vite's bundle; go through the app's adapter.
    const { removeFileIfExists } = await import('/src/services/tauriFsAdapter.js');
    await removeFileIfExists(path);
    const hook = window.__PETALO_TEST__.trackFx;
    const settled = await Promise.allSettled([hook.bounce(id), hook.bounce(id)]);
    return settled.map((r) => (r.status === 'fulfilled' ? { path: r.value?.path } : { error: String(r.reason) }));
  }, { id: target.id, path: entry.path });
  assert.deepEqual(results, [{ path: entry.path }, { path: entry.path }]);
  const runs = (await vstLog()).filter((e) => e.command === 'process').length - before;
  assert.equal(runs, 1, 'the plugin chain ran once');
  assert.ok(statSync(entry.path).size > 44, 'the wet file was written again');
});

test('VEA hears the track while its editor is open', { skip: !existsSync(VEA) && 'VEA not installed', timeout: 300_000 }, async () => {
  const before = (await vstLog()).filter((e) => e.command === 'editor').length;
  await addInsert(target.index, 'VEA');
  const editors = await waitForCommand('editor', before + 1, 90_000);
  const editor = editors.at(-1);
  assert.equal(editor.error, null);
  assert.ok(editor.args.includes('--in'));
  assert.equal(editor.result.monitor.fed, true, 'VEA received the track audio');

  const entry = await waitForEntry(target.id, ['ready', 'error'], 180_000);
  assert.equal(entry?.status, 'ready', `chain OTT -> VEA bounced: ${JSON.stringify(entry)}`);
  const process = (await vstLog()).filter((e) => e.command === 'process' && e.done).at(-1);
  assert.deepEqual(process.result.slots.map((s) => s.name), ['OTT', 'VEA']);
});
