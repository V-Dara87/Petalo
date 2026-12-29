#!/usr/bin/env node
/**
 * Cancelling an export while FFmpeg is encoding stops it at once, leaves no
 * unfinished file behind, and the next export works. Close Petalo before running.
 */
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchApp } from './app.mjs';

const TMP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '.tmp');
const OUT = path.join(TMP, 'export-cancel');
let app;
let page;

before(async () => {
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  app = await launchApp({ preset: 'small', port: 9347, quiet: true });
  page = app.page;
}, { timeout: 200_000 });
after(() => app?.close());
// A failed test must not leave its window open over the next one.
afterEach(async () => {
  const close = page.locator('.export-hub-modal .close-btn');
  if (await close.count()) await close.click({ timeout: 5_000 }).catch(() => {});
});

async function startExport(file, seconds) {
  await page.evaluate(([p, end]) => {
    window.__PETALO_TEST__.exportSavePath = p;
    window.__PETALO_TEST__.editor.setExportRange({ in: 0, out: end });
  }, [file, seconds]);
  await page.locator('button[title="Export / Render Video"]').click();
  await page.waitForSelector('.export-hub-modal');
  // The card is disabled until the app has found FFmpeg.
  await page.locator('.export-hub-modal .preset-card:not(.disabled-card)', { hasText: 'FFmpeg Engine' }).click();
  await page.locator('.export-hub-modal button', { hasText: /^Start FFmpeg/ }).click();
}

test('Cancel stops FFmpeg and removes the unfinished file', { timeout: 180_000 }, async () => {
  const file = path.join(OUT, 'cancelled.mp4');
  await startExport(file, 30);
  await page.getByText('Running FFmpeg sidecar to master').waitFor({ timeout: 150_000 });
  await page.getByRole('button', { name: 'Cancel Render' }).click();
  // Back at the settings: neither a result nor an error.
  await page.locator('.export-hub-modal button', { hasText: /^Start/ }).waitFor({ timeout: 5_000 });
  assert.equal(await page.getByText('Export failed').count(), 0);
  await page.waitForTimeout(500);
  assert.deepEqual(readdirSync(OUT), []);
});

test('the next export finishes', { timeout: 120_000 }, async () => {
  const file = path.join(OUT, 'finished.mp4');
  const before = await page.evaluate(() => (window.__PETALO_TEST__.exportLog || []).length);
  await startExport(file, 2);
  await page.waitForFunction((n) => (window.__PETALO_TEST__.exportLog || []).length > n, before, { timeout: 100_000 });
  await page.waitForTimeout(500);
  assert.ok(existsSync(file) && statSync(file).size > 1000);
  assert.deepEqual(readdirSync(OUT), ['finished.mp4']);
});
