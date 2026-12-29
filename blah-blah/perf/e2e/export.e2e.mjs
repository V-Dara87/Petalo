#!/usr/bin/env node
/**
 * Export benchmark: renders a slice of a real project through the Export
 * modal and prints where the time went (src/engine/exportProfile.js).
 *
 *   EXPORT_PROJECT="D:\\path\\to\\Project" npm run e2e:export
 *
 * Options (environment):
 *   EXPORT_PROJECT   project folder to benchmark (required). It is copied to
 *                    perf/.tmp/export-project first, so the original is never
 *                    opened or saved by the test app.
 *   EXPORT_START     range start in seconds (default 0)
 *   EXPORT_DURATION  range length in seconds (default 30)
 *   EXPORT_ENGINES   comma list of webcodecs, ffmpeg (default "webcodecs,ffmpeg")
 *
 * Outputs land in perf/.tmp/export-out; results in perf/results/export-latest.json.
 * Close Petalo before running (see perf/e2e/app.mjs).
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchApp } from './app.mjs';

const PERF_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE = process.env.EXPORT_PROJECT;
const START = Number(process.env.EXPORT_START ?? 0);
const DURATION = Number(process.env.EXPORT_DURATION ?? 30);
const ENGINES = (process.env.EXPORT_ENGINES || 'webcodecs,ffmpeg').split(',').map((s) => s.trim());
const COPY = path.join(PERF_ROOT, '.tmp', 'export-project');
const OUT = path.join(PERF_ROOT, '.tmp', 'export-out');

/** Copy the project once; media is large and never changes, so it is reused. */
function copyProject() {
  mkdirSync(COPY, { recursive: true });
  for (const name of readdirSync(SOURCE)) {
    if (name === '.cache' || name === '.aibridge' || name.includes('.bak') || name.includes('recovery') || name.includes('before-')) continue;
    const from = path.join(SOURCE, name);
    const to = path.join(COPY, name);
    if (name === 'media' && existsSync(to)) continue;
    cpSync(from, to, { recursive: true, force: true });
  }
  const file = readdirSync(COPY).find((n) => n.endsWith('.blahblah'));
  assert.ok(file, 'the project folder has a .blahblah file');
  return path.join(COPY, file);
}

let app;
let page;
const results = [];

before(async () => {
  assert.ok(SOURCE && existsSync(SOURCE), 'set EXPORT_PROJECT to a project folder');
  const projectFile = copyProject();
  mkdirSync(OUT, { recursive: true });
  app = await launchApp({ projectFile, port: 9341, quiet: true, build: process.env.E2E_BUILD === '1' });
  page = app.page;
  page.on('console', (msg) => {
    if ((msg.type() === 'warning' || msg.type() === 'error') && /export|ffmpeg|audio/i.test(msg.text())) {
      console.log(`  [page ${msg.type()}] ${msg.text().slice(0, 400)}`);
    }
  });
  await page.evaluate(([start, duration]) => {
    window.__PETALO_TEST__.editor.setExportRange({ in: start, out: start + duration });
  }, [START, DURATION]);
});

after(async () => {
  await app?.close();
  if (results.length) {
    const file = path.join(PERF_ROOT, 'results', 'export-latest.json');
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ at: new Date().toISOString(), start: START, duration: DURATION, results }, null, 2));
  }
});

for (const engine of ENGINES) {
  test(`export ${DURATION}s from ${START}s with ${engine}`, { timeout: 60 * 60_000 }, async () => {
    const ext = 'mp4';
    const outPath = path.join(OUT, `${engine}-${START}-${DURATION}.${ext}`);
    rmSync(outPath, { force: true });
    await page.evaluate((p) => { window.__PETALO_TEST__.exportSavePath = p; }, outPath);
    const before = await page.evaluate(() => (window.__PETALO_TEST__.exportLog || []).length);

    await page.locator('button[title="Export / Render Video"]').click();
    await page.waitForSelector('.export-hub-modal');
    const card = engine === 'ffmpeg' ? 'FFmpeg Engine' : 'WebCodecs';
    // The FFmpeg card is disabled until the app has found FFmpeg.
    await page.locator('.export-hub-modal .preset-card:not(.disabled-card)', { hasText: card }).click();
    await page.locator('.export-hub-modal button', { hasText: engine === 'ffmpeg' ? /^Start FFmpeg/ : /^Start Export/ }).click();

    // EXPORT_TRACE=1: print the progress line and JS heap every 10 s.
    const trace = process.env.EXPORT_TRACE === '1'
      ? setInterval(async () => {
        try {
          const t = await page.evaluate(() => ({
            status: document.querySelector('.render-status-sub')?.textContent || '',
            heapMB: Math.round((performance.memory?.usedJSHeapSize || 0) / 1048576),
          }));
          console.log(`  [trace ${new Date().toISOString().slice(11, 19)}] heap ${t.heapMB} MB · ${t.status}`);
        } catch { /* page busy or gone */ }
      }, 10_000)
      : null;
    await page.waitForFunction((n) => (window.__PETALO_TEST__.exportLog || []).length > n, before, {
      timeout: 60 * 60_000,
      polling: 1000,
    });
    if (trace) clearInterval(trace);
    const record = await page.evaluate(() => window.__PETALO_TEST__.exportLog.at(-1));
    const bytes = existsSync(outPath) ? statSync(outPath).size : 0;
    results.push({ engine, ...record, bytes });
    console.log(
      `${engine}: ${(record.totalMs / 1000).toFixed(1)} s for ${DURATION} s ` +
        `(${(DURATION / (record.totalMs / 1000)).toFixed(2)}x realtime), ${(bytes / 1048576).toFixed(1)} MB\n` +
        `  phases ${JSON.stringify(record.phases)}\n  frame steps ${JSON.stringify(record.steps)}`
    );
    // Close the modal for the next engine.
    await page.keyboard.press('Escape');
    const close = page.locator('.export-hub-modal .close-btn');
    if (await close.count()) await close.click();
    assert.equal(record.ok, true, record.error);
    assert.ok(bytes > 0, 'the output file was written');
  });
}
