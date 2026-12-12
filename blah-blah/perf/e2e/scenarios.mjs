/**
 * User gestures replayed in the real app, one per scenario. Each drives the
 * page with real mouse/keyboard input (so the app's own handlers, React and
 * the canvas all run exactly as they do for a person) and leaves the app as it
 * found it where it can (undo after an edit, zoom back out, scroll back).
 *
 * Pacing: input is sent roughly once per 16 ms, like a wheel or a mouse at
 * 60 Hz. Sending faster would only measure how events queue up.
 */
import { timeline } from './app.mjs';

const FRAME = 16;

async function wheel(page, { x, y }, { dx = 0, dy = 0, steps, modifier = null }) {
  await page.mouse.move(x, y);
  if (modifier) await page.keyboard.down(modifier);
  for (let i = 0; i < steps; i++) {
    await page.mouse.wheel(dx, dy);
    await page.waitForTimeout(FRAME);
  }
  if (modifier) await page.keyboard.up(modifier);
}

async function drag(page, from, to, steps = 40) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (let i = 1; i <= steps; i++) {
    await page.mouse.move(from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps);
    await page.waitForTimeout(FRAME);
  }
  await page.mouse.up();
}

async function resetScroll(page) {
  await page.evaluate(() => {
    const lanes = document.querySelector('.lanes-wrapper');
    if (lanes) { lanes.scrollLeft = 0; lanes.scrollTop = 0; }
  });
  await page.waitForTimeout(200);
}

export const SCENARIOS = {
  /** Shift+wheel horizontal scroll across the project and back. */
  'scroll-horizontal': async (page) => {
    const center = await timeline.lanesCenter(page);
    await wheel(page, center, { dy: 240, steps: 60, modifier: 'Shift' });
    await wheel(page, center, { dy: -240, steps: 60, modifier: 'Shift' });
  },

  /** Plain wheel vertical scroll through the tracks. */
  'scroll-vertical': async (page) => {
    const center = await timeline.lanesCenter(page);
    await wheel(page, center, { dy: 80, steps: 30 });
    await wheel(page, center, { dy: -80, steps: 30 });
  },

  /** Ctrl+wheel zoom in, then back out (cursor-anchored, eased). */
  zoom: async (page) => {
    const center = await timeline.lanesCenter(page);
    await wheel(page, center, { dy: -100, steps: 25, modifier: 'Control' });
    await page.waitForTimeout(300);
    await wheel(page, center, { dy: 100, steps: 25, modifier: 'Control' });
    await page.waitForTimeout(300);
  },

  /** Pointer moving over clips (hover hit-testing + cursor/highlight redraws). */
  hover: async (page) => {
    const c = await timeline.lanesCenter(page);
    const left = c.x - c.width * 0.45;
    const right = c.x + c.width * 0.45;
    for (let i = 0; i <= 120; i++) {
      const t = i / 120;
      await page.mouse.move(left + (right - left) * t, c.y - c.height * 0.35 + c.height * 0.7 * ((i * 7) % 11) / 10);
      await page.waitForTimeout(FRAME);
    }
  },

  /** Box-select from empty lane space across the view. */
  lasso: async (page) => {
    const start = await timeline.findEmptyLanePoint(page);
    if (!start) throw new Error('No empty lane space visible for the lasso.');
    const c = await timeline.lanesCenter(page);
    await drag(page, start, { x: Math.min(start.x + c.width * 0.5, c.x + c.width / 2 - 10), y: c.y + c.height * 0.4 }, 50);
    await page.keyboard.press('Escape');
  },

  /** Drag a clip sideways, then undo. */
  'drag-clip': async (page) => {
    const clip = await timeline.findVisibleClip(page, { minWidth: 60 });
    if (!clip) throw new Error('No draggable clip visible.');
    await drag(page, clip, { x: clip.x + 300, y: clip.y }, 50);
    await page.waitForTimeout(200);
    await page.keyboard.press('Control+z');
  },

  /** Play for 4 seconds (playhead, auto-scroll, preview). */
  playback: async (page) => {
    const c = await timeline.lanesCenter(page);
    await page.mouse.move(c.x, c.y);
    await page.keyboard.press('Space');
    await page.waitForTimeout(4000);
    await page.keyboard.press('Space');
  },
};

/** Put the timeline back in a known state before each scenario. */
export async function prepareScenario(page) {
  await page.keyboard.press('Escape');
  await resetScroll(page);
  // A neutral spot so hover state from the previous scenario is cleared.
  await page.mouse.move(5, 5);
  await page.waitForTimeout(300);
}
