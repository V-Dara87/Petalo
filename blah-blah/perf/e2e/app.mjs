/**
 * Launch the real Tauri app on a synthetic project and drive it over the
 * Chrome DevTools Protocol.
 *
 * How it works (Windows):
 *   1. Write a synthetic project (perf/fixtures) to perf/.tmp/projects/<preset>.
 *   2. Make sure the Vite dev server is up on :5173 (start it if not). The
 *      debug app.exe loads its UI from there, exactly like `npm run tauri:dev`.
 *   3. Start src-tauri/target/debug/app.exe with the project's `.blahblah`
 *      file as its argument (the app opens a project file given on the command
 *      line — see take_launch_project_dir in src-tauri/src/lib.rs) and with
 *      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=<port>,
 *      which makes the WebView2 (Chromium) debuggable.
 *   4. Connect playwright-core over CDP and wait for the timeline to appear.
 *
 * The test app keeps its web data (localStorage, panel layout, recent
 * projects) in perf/.tmp/webview-profile, never in the owner's profile: these
 * runs end by killing the app, which can corrupt the storage it was writing.
 * Its settings backup and phone microphone files go to perf/.tmp/app-data.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, openSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { writeSyntheticProject } from '../fixtures/syntheticProject.mjs';
import { PERF_ROOT } from '../lib/stats.mjs';

const APP_ROOT = path.resolve(PERF_ROOT, '..');
const TAURI_DIR = path.join(APP_ROOT, 'src-tauri');
const APP_EXE = path.join(TAURI_DIR, 'target', 'debug', process.platform === 'win32' ? 'app.exe' : 'app');
const WEBVIEW_PROFILE = path.join(PERF_ROOT, '.tmp', 'webview-profile');
const DATA_DIR = path.join(PERF_ROOT, '.tmp', 'app-data');
const DEV_URL = 'http://localhost:5173';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function isUp(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(1500) });
    return res.ok || res.status < 500;
  } catch {
    return false;
  }
}

async function waitFor(check, { timeoutMs, label }) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await sleep(300);
  }
  throw new Error(`Timed out after ${timeoutMs / 1000}s waiting for ${label}`);
}

/** Kill a process and its children (the app spawns WebView2 helpers). */
function killTree(child) {
  if (!child || child.exitCode !== null) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
  }
}

/**
 * Production mode: build the app with React's production runtime (the dev
 * build's React is several times slower — numbers from it overstate render
 * costs) and serve the bundle on :5173 with `vite preview`, where the debug
 * app.exe expects its UI. VITE_PERF_HOOKS=1 keeps the test hooks available.
 */
async function startProductionServer({ log }) {
  if (await isUp(DEV_URL)) {
    throw new Error('Something is already serving :5173. Stop the Vite dev server before running with --prod.');
  }
  const outDir = path.join(PERF_ROOT, '.tmp', 'dist-perf');
  log('Building the production bundle (vite build)…');
  const build = spawnSync(`npx vite build --outDir "${outDir}" --emptyOutDir`, {
    cwd: APP_ROOT,
    stdio: 'ignore',
    shell: true,
    env: { ...process.env, VITE_PERF_HOOKS: '1' },
  });
  if (build.status !== 0) throw new Error('vite build failed (run `npx vite build` to see why)');
  log('Serving it with vite preview…');
  const child = spawn(`npx vite preview --outDir "${outDir}" --port 5173 --strictPort`, {
    cwd: APP_ROOT,
    stdio: 'ignore',
    shell: true,
    detached: process.platform !== 'win32',
  });
  await waitFor(() => isUp(DEV_URL), { timeoutMs: 60_000, label: 'vite preview' });
  return child;
}

/** Start Vite unless something already serves :5173. Returns the child it started, or null. */
async function ensureDevServer({ log }) {
  if (await isUp(DEV_URL)) {
    log('Vite dev server already running on :5173');
    return null;
  }
  log('Starting Vite dev server…');
  // One command string with shell: true (needed for npx on Windows) rather
  // than an args array, which Node deprecates together with `shell`.
  const child = spawn('npx vite --port 5173 --strictPort', {
    cwd: APP_ROOT,
    stdio: 'ignore',
    shell: true,
    detached: process.platform !== 'win32',
  });
  await waitFor(() => isUp(DEV_URL), { timeoutMs: 60_000, label: 'the Vite dev server' });
  return child;
}

/** Build the debug app if asked to, or if it does not exist yet. */
function ensureAppBuilt({ build, log }) {
  if (!build && existsSync(APP_EXE)) return;
  log(build ? 'Building the debug app (cargo build)…' : `No ${APP_EXE} yet — building it (cargo build)…`);
  const result = spawnSync('cargo build', { cwd: TAURI_DIR, stdio: 'inherit', shell: true });
  if (result.status !== 0) throw new Error('cargo build failed');
}

/**
 * Launch the app on a synthetic project and connect to it.
 *
 * @param {object} [options]
 * @param {string} [options.preset='medium']  fixture size (perf/fixtures PRESETS)
 * @param {number} [options.port=9333]        WebView2 remote-debugging port
 * @param {boolean} [options.build=false]     run `cargo build` first
 * @param {boolean} [options.prod=false]      measure a production (minified, React prod) bundle
 * @param {boolean} [options.quiet=false]
 * @returns {Promise<{ page, browser, project, close: () => Promise<void> }>}
 */
export async function launchApp({ preset = 'medium', port = 9333, build = false, prod = false, quiet = false, projectFile = null } = {}) {
  const log = quiet ? () => {} : (msg) => console.log(`[e2e] ${msg}`);
  if (process.platform !== 'win32') {
    log('Warning: only tested on Windows (WebView2). Other platforms need a different debugger setup.');
  }

  // `projectFile` opens an existing project (e.g. a copy of a real one)
  // instead of generating the synthetic fixture.
  const project = projectFile
    ? { projectFile, stats: null }
    : await writeSyntheticProject(path.join(PERF_ROOT, '.tmp', 'projects', preset), { preset });
  log(`Project: ${project.projectFile}${project.stats ? ` (${project.stats.entities} clips)` : ''}`);

  ensureAppBuilt({ build, log });
  const vite = prod ? await startProductionServer({ log }) : await ensureDevServer({ log });

  if (await isUp(`http://127.0.0.1:${port}/json/version`)) {
    throw new Error(`Port ${port} is already in use — is another debug session or Petalo window open?`);
  }

  log('Launching the app…');
  // E2E_APP_LOG=<file> keeps the app's stdout/stderr (Rust panics, sidecar
  // errors) when a test needs to know why the app went away.
  const appLog = process.env.E2E_APP_LOG ? openSync(process.env.E2E_APP_LOG, 'w') : 'ignore';
  const app = spawn(APP_EXE, [project.projectFile], {
    cwd: TAURI_DIR,
    stdio: ['ignore', appLog, appLog],
    env: { ...process.env, WEBVIEW2_USER_DATA_FOLDER: WEBVIEW_PROFILE, PETALO_TEST_DATA_DIR: DATA_DIR, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}` },
  });

  let browser = null;
  const close = async () => {
    try { await browser?.close(); } catch { /* already gone */ }
    killTree(app);
    killTree(vite);
  };

  try {
    await waitFor(() => isUp(`http://127.0.0.1:${port}/json/version`), {
      timeoutMs: 60_000,
      label: 'the WebView2 debugger (close any open Petalo window and retry)',
    });
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);

    // The app's page is the one served by the dev server.
    let page = null;
    await waitFor(async () => {
      page = browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().startsWith(DEV_URL)) || null;
      return Boolean(page);
    }, { timeoutMs: 30_000, label: 'the app page' });

    // A project with scripts asks before it opens.
    page.locator('.confirm-dialog [data-answer="ok"]').click({ timeout: 120_000 }).catch(() => {});

    // Project opened (from the launch argument) and the timeline is up.
    await page.waitForFunction(
      () => Boolean(window.__PETALO_TEST__?.timeline && window.__PETALO_TEST__?.editor && document.querySelector('.timeline-canvas-layer canvas')),
      null,
      // A cold Vite dev server (first run after a change) takes 45-70 s to
      // serve the editor; 60 s made the first E2E run of a session flaky.
      { timeout: 120_000 },
    );
    // Let waveforms decode and the first frames settle.
    await page.waitForTimeout(1500);
    log('App ready.');
    return { page, browser, project, close };
  } catch (err) {
    await close();
    throw err;
  }
}

/** Convenience wrappers around the dev-only hooks (src/utils/devTestHooks.js). */
export const timeline = {
  view: (page) => page.evaluate(() => window.__PETALO_TEST__.timeline.getView()),
  selectedIds: (page) => page.evaluate(() => window.__PETALO_TEST__.timeline.getSelectedIds()),
  clip: (page, id) => page.evaluate((clipId) => window.__PETALO_TEST__.timeline.getClip(clipId), id),
  findVisibleClip: (page, opts) => page.evaluate((o) => window.__PETALO_TEST__.timeline.findVisibleClip(o), opts || {}),
  findEmptyLanePoint: (page) => page.evaluate(() => window.__PETALO_TEST__.timeline.findEmptyLanePoint()),
  visibleClipIds: (page) => page.evaluate(() => window.__PETALO_TEST__.timeline.visibleClipIds()),
  editorState: (page, keys) => page.evaluate((k) => {
    const state = window.__PETALO_TEST__.editor.getState();
    return Object.fromEntries(k.map((key) => [key, state[key]]));
  }, keys),
  /** Centre of the lanes viewport, in client coordinates. */
  lanesCenter: (page) => page.evaluate(() => {
    const rect = document.querySelector('.timeline-canvas-layer').getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, width: rect.width, height: rect.height };
  }),
};
