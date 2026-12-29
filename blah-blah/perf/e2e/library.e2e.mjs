#!/usr/bin/env node
/**
 * The Library tab, and the backup that brings it and the settings back after
 * the webview lost its storage, on the real app.
 *
 *   npm run e2e:library
 *
 * Everything the app keeps is in perf/.tmp (see app.mjs), except that the
 * Script Catalog is read (never written) from Documents/Petalo Library.
 * Close Petalo before running.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchApp, timeline } from './app.mjs';

const TMP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../.tmp');
const SHOTS = path.join(TMP, 'library');
const BACKUP = path.join(TMP, 'app-data', 'backup');
const PROFILE = path.join(TMP, 'webview-profile');

let app;
let page;

async function launch() {
  app = await launchApp({ preset: 'small', port: 9348, quiet: true });
  page = app.page;
  page.setDefaultTimeout(8000);
}
async function until(check, label, seconds = 15) {
  for (let i = 0; i < seconds * 10; i++) {
    if (await check()) return;
    await page.waitForTimeout(100);
  }
  throw new Error(`Timed out: ${label}`);
}
const openTab = (title) => page.locator('.dv-tab', { hasText: new RegExp(`^${title}`, 'i') }).first().click();
const shot = (name) => page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
const cards = () => page.locator('.library-card strong').allTextContents();
const savedNames = () => {
  const file = path.join(BACKUP, 'library.json');
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).items.map((i) => i.name) : [];
};

let mediaName;

before(async () => {
  // The project too: other tests leave media files in it.
  for (const dir of [SHOTS, path.join(TMP, 'app-data'), PROFILE, path.join(TMP, 'projects/small')]) rmSync(dir, { recursive: true, force: true });
  mkdirSync(SHOTS, { recursive: true });
  await launch();
});
after(() => app?.close());

test('a media file saved from the project shows up in the Library', async () => {
  assert.equal(await page.locator('[data-project-section="shared"]').count(), 0, 'one Library, not two');
  await page.locator('[data-project-section="media"]').first().click();
  const card = page.locator('.asset-card.media-card').first();
  mediaName = (await timeline.editorState(page, ['mediaAssets'])).mediaAssets[0].name;
  await card.hover();
  await card.locator('.share-btn').click();
  await openTab('Library');
  await until(async () => (await cards()).includes(mediaName), 'the card');
  await until(() => savedNames().includes(mediaName), 'the backup');
});

test('it can be filed into a folder, filtered and placed on the timeline', async () => {
  const card = page.locator('.library-card', { hasText: mediaName });
  await card.click({ button: 'right' });
  await page.locator('.library-new-folder input').fill('Voices');
  await page.locator('.library-new-folder input').press('Enter');
  await page.locator('.library-scroll h4', { hasText: 'Voices' }).waitFor();
  await page.waitForTimeout(400);
  await shot('library');
  const all = (await cards()).length;
  if (all > 1) {
    await page.locator('.library-filters button', { hasText: 'Media' }).click();
    assert.deepEqual(await cards(), [mediaName]);
    await page.locator('.library-filters button', { hasText: 'All' }).click();
  }
  const count = async () => (await timeline.editorState(page, ['entities'])).entities.length;
  const [clips, assets] = [await count(), (await timeline.editorState(page, ['mediaAssets'])).mediaAssets.length];
  await card.hover();
  await card.locator('.library-add').click();
  await until(async () => (await count()) > clips, 'the clip');
  assert.equal((await timeline.editorState(page, ['mediaAssets'])).mediaAssets.length, assets, "the project's own file is used");
});

test('settings and Library come back after the webview lost everything', async () => {
  await page.evaluate(() => localStorage.setItem('blahblah.e2e', 'my setting'));
  const settings = path.join(BACKUP, 'settings.json');
  await until(() => existsSync(settings) && readFileSync(settings, 'utf8').includes('my setting'), 'the settings backup');
  await until(() => readFileSync(path.join(BACKUP, 'library.json'), 'utf8').includes('Voices'), 'the Library backup');
  await app.close();
  await new Promise((resolve) => setTimeout(resolve, 1500)); // the webview lets go of its files
  rmSync(PROFILE, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });

  await launch();
  assert.equal(await page.evaluate(() => localStorage.getItem('blahblah.e2e')), 'my setting');
  await openTab('Library');
  await until(async () => (await cards()).includes(mediaName), 'the saved item');
  await page.locator('.library-scroll h4', { hasText: 'Voices' }).waitFor();
  const [{ size }] = await page.evaluate(() => window.__PETALO_TEST__.editor.getState().sharedLibraryItems
    .map((i) => ({ size: i.data.blob.size })));
  assert.ok(size > 1000, `the media itself is back (${size} bytes)`);
});

test('a deleted item stays deleted', async () => {
  await page.locator('.library-card', { hasText: mediaName }).click({ button: 'right' });
  await page.locator('.ctx-menu-item.danger').click();
  await page.locator('.confirm-dialog [data-answer="ok"]').click();
  await until(async () => !(await cards()).includes(mediaName), 'the card to go');
  await until(() => savedNames().length === 0, 'the backup to follow');
});
