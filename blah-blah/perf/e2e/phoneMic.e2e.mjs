#!/usr/bin/env node
/**
 * The phone microphone, end to end: the real app, and Chrome in the role of
 * the phone with a steady tone as its microphone.
 *
 *   npm run e2e:phone-mic
 *
 * In a test run the server answers this computer only (no firewall question)
 * and keeps its files in perf/.tmp/app-data (see app.mjs). A real phone is still the
 * only test of Wi-Fi, the firewall and the phone's own microphone.
 *
 * Close Petalo before running (see perf/e2e/app.mjs).
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices } from 'playwright-core';
import { launchApp, timeline } from './app.mjs';

const TMP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../.tmp/phone-mic');
const TONE_HZ = 440;

function writeTone(file) {
  const rate = 48000;
  const samples = rate * 60; // longer than the tests: Chrome leaves a gap where it loops
  const bytes = Buffer.alloc(44 + samples * 2);
  bytes.write('RIFF', 0); bytes.writeUInt32LE(36 + samples * 2, 4); bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(rate, 24); bytes.writeUInt32LE(rate * 2, 28);
  bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36); bytes.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) {
    bytes.writeInt16LE(Math.round(Math.sin((2 * Math.PI * TONE_HZ * i) / rate) * 12000), 44 + i * 2);
  }
  writeFileSync(file, bytes);
}

/** Length, pitch and the longest silence of a recorded WAV. */
function describe(file) {
  const bytes = readFileSync(file);
  const rate = bytes.readUInt32LE(24);
  const count = (bytes.length - 44) / 2;
  let crossings = 0;
  let quiet = 0;
  let longestQuiet = 0;
  let quietAt = 0;
  let previous = 0;
  for (let i = 0; i < count; i++) {
    const sample = bytes.readInt16LE(44 + i * 2);
    if (previous < 0 && sample >= 0) crossings += 1;
    quiet = Math.abs(sample) < 200 ? quiet + 1 : 0;
    if (quiet > longestQuiet) {
      longestQuiet = quiet;
      quietAt = i / rate;
    }
    previous = sample;
  }
  return { seconds: count / rate, hz: crossings / (count / rate), longestQuietMs: (longestQuiet / rate) * 1000, quietAt };
}

let app;
let page;
let chrome;
let phoneContext;
let phone;
let recordings;

const status = () => phone.locator('#status').textContent();
const clips = async () => {
  const { entities, mediaAssets } = await timeline.editorState(page, ['entities', 'mediaAssets']);
  return {
    clips: entities.filter((e) => /^Recording_/.test(e.name)),
    names: mediaAssets.filter((m) => m.folder === 'Recordings').map((m) => m.name).sort(),
  };
};
async function until(check, label) {
  for (let i = 0; i < 100; i++) {
    if (await check()) return;
    await page.waitForTimeout(100);
  }
  await shot(page, 'timed-out');
  throw new Error(`Timed out: ${label} (phone: "${await status()}", ${await phone.locator('#unsent').textContent()}, `
    + `clips: ${JSON.stringify((await clips()).clips.map((c) => [c.trackId, c.startTime, c.duration]))}, files: ${(await clips()).names})`);
}
const shot = (target, name) => target.screenshot({ path: path.join(TMP, `${name}.png`) });

before(async () => {
  rmSync(TMP, { recursive: true, force: true });
  mkdirSync(TMP, { recursive: true });
  const tone = path.join(TMP, 'tone.wav');
  writeTone(tone);
  // Takes of an earlier run would be imported with the project.
  rmSync(path.resolve(TMP, '../projects/small/media/Recordings'), { recursive: true, force: true });
  app = await launchApp({ preset: 'small', build: process.env.E2E_BUILD === '1', port: 9347, quiet: true });
  page = app.page;
  recordings = path.join(path.dirname(app.project.projectFile), 'media', 'Recordings');
  chrome = await chromium.launch({
    channel: 'chrome',
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      `--use-file-for-fake-audio-capture=${tone}`,
    ],
  });
  phoneContext = await chrome.newContext({ ...devices['Pixel 7'] });
  phone = await phoneContext.newPage();
  page.setDefaultTimeout(8000);
  page.on('console', (msg) => { if (['error', 'warning'].includes(msg.type())) console.log(`[app] ${msg.text()}`); });
  phone.setDefaultTimeout(8000);
});

after(async () => {
  await chrome?.close();
  await app?.close();
});

test('choosing the phone shows a QR code, and so does recording without one', async () => {
  await page.locator('button[title*="Settings"], [aria-label*="Settings"]').first().click();
  await page.locator('.settings-nav-item', { hasText: 'Audio' }).click();
  await page.locator('#settings-input-device').selectOption('phone');
  const code = page.locator('.phone-mic-code img');
  await code.waitFor();
  await shot(page, 'settings-waiting');
  const closeSettings = page.locator('.settings-modal [aria-label="Close settings"]');
  await closeSettings.click();
  await page.locator('.record-track-btn').last().click();
  await code.waitFor();
  assert.equal(await page.locator('.track-header-rec-badge').count(), 0, 'nothing is recording');
});

test('the phone connects past the certificate warning', async () => {
  const [link] = await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('phone_mic_links'));
  await phone.goto(link.url).catch(() => {}); // the warning counts as a failed load
  await phone.locator('#details-button').waitFor();
  await shot(phone, 'phone-warning');
  await phone.locator('#details-button').click();
  await phone.locator('#proceed-link').click();
  await phone.locator('#allow').click();
  await until(async () => (await status()) === 'Connected to Petalo', 'the phone to connect');
  await page.locator('.phone-mic-connected').waitFor();
  await page.waitForTimeout(500);
  await shot(page, 'settings-connected');
  await shot(phone, 'phone-ready');
  await page.locator('.settings-modal [aria-label="Close settings"]').click();
});

test("a track's record button records on the phone, at the playhead", async () => {
  const button = page.locator('.record-track-btn').last();
  await button.click();
  await until(async () => (await status()) === 'Recording', 'the phone to record');
  await page.waitForTimeout(3000);
  await shot(page, 'recording');
  await shot(phone, 'phone-recording');
  await button.click();
  await until(async () => (await clips()).clips.length === 1, 'the clip');
  const { clips: [clip], names } = await clips();
  const { tracks } = await timeline.editorState(page, ['tracks']);
  assert.equal(clip.trackId, tracks.at(-1).id);
  assert.deepEqual(names, ['Recording_001.wav']);
  const sound = describe(path.join(recordings, 'Recording_001.wav'));
  console.log(sound, { clipStart: clip.startTime, clipSeconds: clip.duration });
  assert.ok(Math.abs(sound.seconds - clip.duration) < 0.05);
  assert.ok(sound.seconds > 2.8 && sound.seconds < 4.5, `${sound.seconds} s`);
  assert.ok(Math.abs(sound.hz - TONE_HZ) < 3, `${sound.hz} Hz`);
  assert.ok(sound.longestQuietMs < 5, `a gap of ${sound.longestQuietMs} ms`);
});

/** Record for a moment with the phone's own button (or its Redo button). */
async function recordOnPhone(ms, button = '#record') {
  await phone.locator(button).click();
  await until(async () => (await status()) === 'Recording', 'the phone to record');
  await page.waitForTimeout(ms);
  await phone.locator('#record').click();
}
const byStart = (list) => [...list].sort((a, b) => a.startTime - b.startTime);

test('the button on the phone picks a track with room, take after take', async () => {
  await recordOnPhone(1200);
  await until(async () => (await clips()).clips.length === 2, 'the second clip');
  await recordOnPhone(1200);
  await until(async () => (await clips()).clips.length === 3, 'the third clip');
  const [first, second, third] = byStart((await clips()).clips);
  assert.notEqual(second.trackId, first.trackId, 'the first take went onto the subtitles, as asked');
  assert.equal(third.trackId, second.trackId);
  const gap = third.startTime - (second.startTime + second.duration);
  assert.ok(gap > -0.001 && gap < 0.1, `right after it, without overlap (${gap} s)`);
  const { entities } = await timeline.editorState(page, ['entities']);
  const others = entities.filter((e) => e.trackId === second.trackId && !/^Recording_/.test(e.name));
  assert.deepEqual(others, [], 'nothing else is on the voice track');
});

test('Redo Take records the last take again, from the computer and from the phone', async () => {
  const old = byStart((await clips()).clips).at(-1);
  await until(() => phone.locator('#redo').isEnabled(), 'the phone to offer it');
  await shot(phone, 'phone-redo');
  await shot(page, 'redo-button');
  await page.locator('button', { hasText: 'Redo Take' }).click();
  await until(async () => (await status()) === 'Recording', 'the phone to record');
  assert.equal(await phone.locator('#redo').isEnabled(), false);
  await page.waitForTimeout(800);
  await phone.locator('#record').click();
  await until(async () => (await clips()).clips.length === 3, 'the new clip');
  const second = byStart((await clips()).clips).at(-1);
  assert.notEqual(second.id, old.id);
  assert.equal(second.trackId, old.trackId);
  assert.ok(Math.abs(second.startTime - old.startTime) < 0.001);

  await until(() => phone.locator('#redo').isEnabled(), 'the phone to offer it again');
  await recordOnPhone(800, '#redo');
  await until(async () => byStart((await clips()).clips).at(-1).id !== second.id && (await clips()).clips.length === 3, 'the newest clip');
  assert.ok(Math.abs(byStart((await clips()).clips).at(-1).startTime - old.startTime) < 0.001);
  assert.equal((await clips()).names.length, 5, 'the replaced recordings stay in Media');
});

test('a take made while the network fails is kept on the phone and sent by itself later', async () => {
  await phone.locator('#record').click();
  await until(async () => (await status()) === 'Recording', 'the phone to record');
  await page.waitForTimeout(1200);
  await phoneContext.setOffline(true);
  await phone.locator('#record').click();
  await until(async () => /Not sent yet/.test(await status()), 'the phone to say so');
  await shot(phone, 'phone-offline');
  assert.equal((await clips()).clips.length, 3);
  await phoneContext.setOffline(false);
  await until(async () => (await clips()).clips.length === 4, 'the late clip');
  await until(async () => (await phone.locator('#unsent li').count()) === 0, 'the phone to forget it');
});

test('a page reloaded in the middle of a take still delivers it, once', async () => {
  let uploads = 0;
  phone.on('request', (request) => { if (request.method() === 'POST') uploads += 1; });
  await phone.locator('#record').click();
  await until(async () => (await status()) === 'Recording', 'the phone to record');
  await page.waitForTimeout(3300);
  phone.once('dialog', (dialog) => dialog.accept());
  await phone.reload();
  assert.equal(await phone.locator('#unsent li').count(), 1);
  await phone.locator('#allow').click();
  await until(async () => (await clips()).clips.length === 5, 'the rescued clip');
  // A second upload would be an empty take in place of the rescued one.
  await page.waitForTimeout(500);
  assert.equal(uploads, 1);
  const { names } = await clips();
  assert.deepEqual(names, [1, 2, 3, 4, 5, 6, 7].map((n) => `Recording_00${n}.wav`));
  const sounds = names.map((name) => describe(path.join(recordings, name)));
  console.log(sounds);
  assert.ok(sounds.at(-1).seconds > 2);
  for (const sound of sounds) assert.ok(sound.longestQuietMs < 5, `a gap of ${sound.longestQuietMs} ms`);
  assert.equal(await page.evaluate(() => document.querySelectorAll('.track-header-rec-badge').length), 0, 'nothing is still recording');
  const left = path.resolve(TMP, '../app-data/phone-takes');
  await until(() => !existsSync(left) || readdirSync(left).length === 0, 'the temporary files to go');
});
