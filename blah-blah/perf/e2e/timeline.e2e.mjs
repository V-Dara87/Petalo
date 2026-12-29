#!/usr/bin/env node
/**
 * End-to-end tests for the timeline, run against the real Tauri app.
 *
 *   npm run e2e
 *   E2E_BUILD=1 npm run e2e    cargo build the debug app first
 *
 * One app instance is launched for the whole file (on the "small" synthetic
 * project) and every test drives it with real mouse/keyboard input, then
 * checks the outcome through the dev-only hooks (src/utils/devTestHooks.js).
 * Not part of `npm test`: it needs the app, WebView2 and a free screen.
 *
 * Close Petalo before running (see perf/e2e/app.mjs).
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launchApp, timeline } from './app.mjs';

let app;
let page;

before(async () => {
  app = await launchApp({ preset: 'small', build: process.env.E2E_BUILD === '1', port: 9334, quiet: true });
  page = app.page;
});

after(async () => {
  await app?.close();
});

async function reset() {
  await page.keyboard.press('Escape');
  await page.evaluate(() => {
    const lanes = document.querySelector('.lanes-wrapper');
    lanes.scrollLeft = 0;
    lanes.scrollTop = 0;
  });
  await page.mouse.move(5, 5);
  await page.waitForTimeout(250);
}

test('the project opens with one header per track and a drawn canvas', async () => {
  const { tracks } = await timeline.editorState(page, ['tracks']);
  assert.equal(tracks.length, app.project.stats.tracks);
  const headers = await page.locator('.track-header-sticky').count();
  assert.equal(headers, tracks.length);
  const size = await page.evaluate(() => {
    const canvas = document.querySelector('.timeline-canvas-layer canvas');
    return { w: canvas.width, h: canvas.height };
  });
  assert.ok(size.w > 100 && size.h > 50, `canvas is ${size.w}x${size.h}`);
  assert.ok((await timeline.visibleClipIds(page)).length > 0, 'some clips are on screen');
});

test('clicking a clip selects it', async () => {
  await reset();
  const clip = await timeline.findVisibleClip(page);
  assert.ok(clip, 'a clip is visible');
  await page.mouse.click(clip.x, clip.y);
  await page.waitForTimeout(150);
  const { selectedEntityId } = await timeline.editorState(page, ['selectedEntityId']);
  assert.equal(selectedEntityId, clip.id);
});

/** In the default layout only the top tracks fit, and those are full of clips. */
async function withLargeTimeline(work) {
  const toggle = page.locator('.dv-groupview', { has: page.locator('.timeline-canvas-layer') })
    .locator('button[title*="aximize"], button[title*="estore"]').first();
  await toggle.click();
  await page.waitForTimeout(400);
  try {
    await work();
  } finally {
    await toggle.click();
    await page.waitForTimeout(400);
  }
}

test('clicking empty lane space clears the selection', () => withLargeTimeline(async () => {
  await reset();
  const clip = await timeline.findVisibleClip(page);
  await page.mouse.click(clip.x, clip.y);
  const empty = await timeline.findEmptyLanePoint(page);
  assert.ok(empty, 'empty lane space is visible');
  await page.mouse.click(empty.x, empty.y);
  await page.waitForTimeout(150);
  const { selectedIds } = await timeline.editorState(page, ['selectedIds']);
  assert.deepEqual(selectedIds, []);
}));

test('a lasso selects several clips, but only on release', () => withLargeTimeline(async () => {
  await reset();
  const start = await timeline.findEmptyLanePoint(page);
  const c = await timeline.lanesCenter(page);
  const end = { x: c.x + c.width * 0.45, y: c.y + c.height * 0.45 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  for (let i = 1; i <= 20; i++) {
    await page.mouse.move(start.x + ((end.x - start.x) * i) / 20, start.y + ((end.y - start.y) * i) / 20);
    await page.waitForTimeout(16);
  }
  // Mid-gesture: the editor's selection is not written yet (drawn locally).
  const during = await timeline.editorState(page, ['selectedIds']);
  assert.equal(during.selectedIds.length, 0, 'selection is committed on release, not per move');
  await page.mouse.up();
  await page.waitForTimeout(150);
  const { selectedIds } = await timeline.editorState(page, ['selectedIds']);
  assert.ok(selectedIds.length >= 2, `lasso selected ${selectedIds.length} clip(s)`);
}));

test('dragging a clip moves it, and undo puts it back', async () => {
  await reset();
  const clip = await timeline.findVisibleClip(page, { minWidth: 60 });
  const before = await timeline.clip(page, clip.id);
  const { pixelsPerSecond } = await timeline.view(page);
  await page.mouse.move(clip.x, clip.y);
  await page.mouse.down();
  for (let i = 1; i <= 40; i++) {
    await page.mouse.move(clip.x + (200 * i) / 40, clip.y);
    await page.waitForTimeout(16);
  }
  await page.mouse.up();
  await page.waitForTimeout(300);
  const moved = await timeline.clip(page, clip.id);
  const expected = before.startTime + 200 / pixelsPerSecond;
  // Tolerance: the move is measured from where the pointer crossed the 4px
  // drag threshold (one 5px step here), and snapping can pull an edge up to
  // 10px either way.
  assert.ok(Math.abs(moved.startTime - expected) <= 16 / pixelsPerSecond + 0.01,
    `moved to ${moved.startTime.toFixed(2)}s, expected ~${expected.toFixed(2)}s`);

  await page.keyboard.press('Control+z');
  await page.waitForTimeout(300);
  const restored = await timeline.clip(page, clip.id);
  assert.equal(restored.startTime, before.startTime);
});

test('Ctrl+wheel zooms in', async () => {
  await reset();
  const { pixelsPerSecond: startPps } = await timeline.view(page);
  const c = await timeline.lanesCenter(page);
  await page.mouse.move(c.x, c.y);
  await page.keyboard.down('Control');
  for (let i = 0; i < 6; i++) {
    await page.mouse.wheel(0, -100);
    await page.waitForTimeout(16);
  }
  await page.keyboard.up('Control');
  await page.waitForTimeout(400); // eased zoom settles
  const { pixelsPerSecond } = await timeline.view(page);
  assert.ok(pixelsPerSecond > startPps, `zoom ${startPps} -> ${pixelsPerSecond}`);
  // Zoom back out for the next tests.
  await page.keyboard.down('Control');
  for (let i = 0; i < 6; i++) {
    await page.mouse.wheel(0, 100);
    await page.waitForTimeout(16);
  }
  await page.keyboard.up('Control');
  await page.waitForTimeout(400);
});

test('horizontal scroll keeps the ruler and the minimap thumb in sync', async () => {
  await reset();
  const c = await timeline.lanesCenter(page);
  await page.mouse.move(c.x, c.y);
  await page.keyboard.down('Shift');
  for (let i = 0; i < 10; i++) {
    await page.mouse.wheel(0, 240);
    await page.waitForTimeout(16);
  }
  await page.keyboard.up('Shift');
  await page.waitForTimeout(800); // smooth-scroll glide settles
  const state = await page.evaluate(() => ({
    lanes: document.querySelector('.lanes-wrapper').scrollLeft,
    ruler: document.querySelector('.ruler-wrapper').scrollLeft,
    thumbLeft: parseFloat(document.querySelector('.timeline-mini-scrollbar-thumb').style.left),
    ticks: document.querySelectorAll('.ruler-tick').length,
  }));
  assert.ok(state.lanes > 0, 'lanes scrolled');
  assert.equal(Math.round(state.ruler), Math.round(state.lanes), 'ruler follows the lanes');
  assert.ok(state.thumbLeft > 0, 'minimap thumb moved');
  assert.ok(state.ticks > 0, 'ruler ticks are rendered at the new position');
  const ticksOnScreen = await page.evaluate(() => {
    const ruler = document.querySelector('.ruler-wrapper').getBoundingClientRect();
    return [...document.querySelectorAll('.ruler-tick')].filter((t) => {
      const r = t.getBoundingClientRect();
      return r.left >= ruler.left && r.left <= ruler.right;
    }).length;
  });
  assert.ok(ticksOnScreen >= 3, `${ticksOnScreen} ticks visible in the ruler`);
});

test('during playback the header and preview timecodes keep running', async () => {
  await reset();
  const read = () => page.evaluate(() => ({
    header: document.querySelector('.timecode-current')?.textContent,
    transport: document.querySelector('.preview-transport-bar .current-time')?.textContent,
  }));
  const before = await read();
  await page.keyboard.press('Space');
  await page.waitForTimeout(1200);
  const during = await read();
  await page.keyboard.press('Space');
  assert.ok(during.header && during.header !== before.header, `header timecode ${before.header} -> ${during.header}`);
  assert.ok(during.transport && during.transport !== before.transport, `transport time ${before.transport} -> ${during.transport}`);
});

test('the preview transport buttons still seek', async () => {
  await reset();
  const time = () => page.evaluate(() => document.querySelector('.timecode-current')?.textContent);
  await page.locator('.preview-transport-bar button[title="Jump to Start (0s)"]').click();
  await page.waitForTimeout(200);
  const atStart = await time();
  await page.locator('.preview-transport-bar button[title="Step Forward 1s"]').click();
  await page.waitForTimeout(300);
  const stepped = await time();
  assert.notEqual(stepped, atStart, `step forward changed the time (${atStart} -> ${stepped})`);
  await page.locator('.preview-transport-bar button[title="Jump to Start (0s)"]').click();
  await page.waitForTimeout(300);
  assert.equal(await time(), atStart, 'jump to start returns to the start');
});
