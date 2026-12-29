#!/usr/bin/env node
/**
 * Work must not get lost or shifted: cutting clips, importing files, and
 * leaving the project right after an edit, on the real app.
 *
 *   npm run e2e:project-safety
 *
 * Works on the synthetic project in perf/.tmp. Close Petalo before running.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchApp, timeline } from './app.mjs';

let app;
let page;
let folder;

before(async () => {
  // Files dropped by an earlier run would count as "already imported".
  rmSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../.tmp/projects/small'), { recursive: true, force: true });
  app = await launchApp({ preset: 'small', port: 9351, quiet: true });
  page = app.page;
  page.setDefaultTimeout(8000);
  folder = statSync(app.project.projectFile).isDirectory() ? app.project.projectFile : path.dirname(app.project.projectFile);
});
after(() => app?.close());

const entities = async () => (await timeline.editorState(page, ['entities'])).entities;
const onDisk = () => JSON.parse(readFileSync(path.join(folder, 'project.json'), 'utf8'));
async function until(check, label, seconds = 10) {
  for (let i = 0; i < seconds * 10; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out: ${label}`);
}
test('Shift+Alt+drag leaves the original and moves a copy', async () => {
  const clip = await timeline.findVisibleClip(page, { minWidth: 60 });
  const before = await timeline.clip(page, clip.id);
  const known = new Set((await entities()).map((e) => e.id));
  const { pixelsPerSecond } = await timeline.view(page);
  await page.keyboard.down('Shift');
  await page.keyboard.down('Alt');
  await page.mouse.move(clip.x, clip.y);
  await page.mouse.down();
  for (let i = 1; i <= 20; i++) await page.mouse.move(clip.x + 6 * i, clip.y);
  await page.mouse.up();
  await page.keyboard.up('Alt');
  await page.keyboard.up('Shift');
  await until(async () => (await entities()).some((e) => !known.has(e.id)), 'the copy');
  await page.waitForTimeout(300);
  const copy = (await entities()).find((e) => !known.has(e.id) && e.trackId === before.trackId);
  assert.equal((await timeline.clip(page, clip.id)).startTime, before.startTime, 'the original stays');
  assert.ok(Math.abs(copy.startTime - before.startTime - 120 / pixelsPerSecond) < 0.5, `the copy moved to ${copy.startTime}`);
});

test('dropping a second file with the same name keeps the first', async () => {
  const drop = (byte) => page.evaluate((b) => {
    const data = new Uint8Array(5000).fill(b);
    const transfer = new DataTransfer();
    transfer.items.add(new File([data], '音声.wav', { type: 'audio/wav' }));
    document.body.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
  }, byte);
  await drop(1);
  await until(() => existsSync(path.join(folder, 'media', '音声.wav')) && statSync(path.join(folder, 'media', '音声.wav')).size === 5000, 'the first file');
  await drop(2);
  await until(() => readdirSync(path.join(folder, 'media')).includes('音声 (2).wav'), 'the second file');
  await until(() => statSync(path.join(folder, 'media', '音声 (2).wav')).size === 5000, 'its content');
  assert.equal(readFileSync(path.join(folder, 'media', '音声.wav'))[0], 1);
  const inLibrary = async () => (await timeline.editorState(page, ['mediaAssets'])).mediaAssets
    .map((a) => a.name).filter((n) => n.startsWith('音声')).sort().join();
  await until(async () => await inLibrary() === '音声 (2).wav,音声.wav', 'both in the library');
  await drop(2); // the same file once more
  await page.waitForTimeout(1000);
  assert.equal(await inLibrary(), '音声 (2).wav,音声.wav', 'an identical file is not added again');
});

test('deleting a track is one undo step', async () => {
  const { tracks } = await timeline.editorState(page, ['tracks']);
  const count = (await entities()).length;
  await page.locator('.delete-track-btn').first().click();
  await until(async () => (await timeline.editorState(page, ['tracks'])).tracks.length === tracks.length - 1, 'the delete');
  assert.ok((await entities()).length < count);
  await page.keyboard.press('Control+z');
  await until(async () => (await timeline.editorState(page, ['tracks'])).tracks.length === tracks.length, 'the undo');
  assert.equal((await entities()).length, count);
});

test('an edit made just before closing the window is saved', async () => {
  const target = await timeline.findVisibleClip(page);
  await page.mouse.click(target.x, target.y);
  await page.waitForTimeout(3000); // everything so far is saved
  await page.locator('.inspector-name-input').fill('Edited just now');
  await page.waitForTimeout(50);
  assert.notEqual(onDisk().entities.find((e) => e.id === target.id).name, 'Edited just now', 'autosave has not run yet');
  const closed = new Promise((resolve) => { page.once('close', resolve); });
  await page.locator('.window-control-close').click();
  await Promise.race([closed, new Promise((_, reject) => setTimeout(() => reject(new Error('the window stayed open')), 15000))]);
  assert.equal(onDisk().entities.find((e) => e.id === target.id).name, 'Edited just now');
});
