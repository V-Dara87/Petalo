/**
 * AI Bridge Service.
 *
 * Architecture & Decision:
 * ---------------------------------------------------------------------------
 * Choice: File-based IPC polling via `.aibridge/inbox` and `.aibridge/outbox`.
 *
 * Why:
 * 1. Simplicity & Portability: Works immediately in Tauri desktop without requiring
 *    custom Rust native networking plugins, sidecar processes, or background threads.
 * 2. In Vite dev (either via `npm run tauri dev` or browser preview), it uses the
 *    filesystem adapter seamlessly and degrades gracefully if no disk handle exists.
 * 3. Parity with blahblah-core: Matches the file IPC protocol (`sendFileCommand`,
 *    `writeFileResult`, `waitForResult`) implemented in `blahblah-core/src/bridge.js`,
 *    providing identical atomic guarantees, crash tolerance, and zero TCP port collisions.
 * 4. Strict Security: Enforces bearer token verification from `.aibridge/token` and
 *    Origin verification on all commands before execution. Stale commands (>5 min)
 *    are discarded on startup.
 */

import { isTauri, joinPath } from './tauriFsAdapter';
import {
  DEFAULT_MAX_COMMAND_AGE_MS,
  MAX_FRAME_LONG_SIDE,
  MAX_BRIDGE_COMMAND_BYTES,
  MAX_BRIDGE_FRAME_BASE64_CHARS,
  verifyBridgeToken,
  isCommandStale,
  isSafeBridgeId,
  calculateDownscaleDimensions,
  formatBridgeResult,
  base64ToUint8Array,
} from '../utils/aiBridgeCore';
import {
  drawExportFrame,
  createCanvasContainerPool,
  createVideoFrameProvider,
  prepareVideoFramesForTime,
} from '../engine/exportRunner';
import { createLogger } from '../utils/logger.js';
import { renderExportAudio } from './exportAudio.js';
import { withScriptSounds } from '../engine/scriptSounds.js';
import { measureLoudness } from './loudness.js';

const log = createLogger('bridge');

/**
 * Generates paths for .aibridge directory structure.
 */
export function getBridgePaths(projectDir) {
  if (!projectDir) return null;
  const root = joinPath(projectDir, '.aibridge');
  return {
    root,
    inbox: joinPath(root, 'inbox'),
    outbox: joinPath(root, 'outbox'),
    token: joinPath(root, 'token'),
    latest: joinPath(root, 'command.json'),
  };
}

async function getFs() {
  if (isTauri()) {
    try {
      return await import('@tauri-apps/plugin-fs');
    } catch (err) {
      console.warn('AI Bridge: Tauri fs plugin could not be imported:', err);
      return null;
    }
  }
  return null;
}

/**
 * Ensures that the .aibridge/inbox and .aibridge/outbox directories exist on disk.
 */
export async function ensureBridgeDirectories(projectDir) {
  const fs = await getFs();
  if (!fs || !projectDir) return;
  const paths = getBridgePaths(projectDir);
  try {
    if (!(await fs.exists(paths.inbox))) {
      await fs.mkdir(paths.inbox, { recursive: true });
    }
    if (!(await fs.exists(paths.outbox))) {
      await fs.mkdir(paths.outbox, { recursive: true });
    }
  } catch (err) {
    console.warn('AI Bridge: failed to ensure directories:', err);
  }
}

/**
 * Reads the existing bridge token or generates a new cryptographically secure one.
 */
export async function readOrGenerateBridgeToken(projectDir) {
  const fs = await getFs();
  if (!fs || !projectDir) return null;
  const paths = getBridgePaths(projectDir);
  try {
    if (await fs.exists(paths.token)) {
      const existing = (await fs.readTextFile(paths.token)).trim();
      // A real token is 48 lowercase hex characters (24 random bytes). Anything
      // else — an empty/hand-edited file, a truncated write — is replaced so a
      // predictable token can never become the project's shared secret.
      if (/^[a-f0-9]{48}$/.test(existing)) return existing;
    }
    // Generate secure 32-byte hex token
    const randomBytes = new Uint8Array(24);
    crypto.getRandomValues(randomBytes);
    const newToken = Array.from(randomBytes, (b) => b.toString(16).padStart(2, '0')).join('');
    await fs.writeTextFile(paths.token, newToken);
    return newToken;
  } catch (err) {
    console.warn('AI Bridge: failed to read/generate token:', err);
    return null;
  }
}

/**
 * Purges stale commands (>5 minutes old) from the inbox on editor startup.
 */
export async function cleanupStaleInboxCommands(projectDir, maxAgeMs = DEFAULT_MAX_COMMAND_AGE_MS) {
  const fs = await getFs();
  if (!fs || !projectDir) return;
  const paths = getBridgePaths(projectDir);
  try {
    if (!(await fs.exists(paths.inbox))) return;
    const entries = await fs.readDir(paths.inbox);
    const now = Date.now();
    for (const entry of entries) {
      if (!entry.isFile || !entry.name.endsWith('.json')) continue;
      const filePath = joinPath(paths.inbox, entry.name);
      try {
        const text = await fs.readTextFile(filePath);
        if (text.length > MAX_BRIDGE_COMMAND_BYTES) {
          log.warn(`removed oversized command file ${entry.name}`);
          await fs.remove(filePath);
          continue;
        }
        const cmd = JSON.parse(text);
        if (isCommandStale(cmd.timestamp, now, maxAgeMs)) {
          await fs.remove(filePath);
        }
      } catch {
        // Corrupt or unreadable file: remove it
        await fs.remove(filePath).catch((err) => log.debug('could not remove stale command', err));
      }
    }
  } catch (err) {
    console.warn('AI Bridge: failed to cleanup stale inbox:', err);
  }
}

/**
 * Atomically writes the result JSON to .aibridge/outbox/<id>.json.
 */
export async function writeBridgeResult(projectDir, id, result) {
  const fs = await getFs();
  if (!fs || !projectDir || !id) return;
  // The id is interpolated into a file name; reject anything that could escape
  // the outbox (or overwrite a different file) instead of writing it.
  if (!isSafeBridgeId(String(id))) {
    log.warn('refused to write a result with an unsafe command id:', id);
    return;
  }
  const paths = getBridgePaths(projectDir);
  const outPath = joinPath(paths.outbox, `${id}.json`);
  const tmpPath = `${outPath}.${crypto.randomUUID()}.tmp`;
  const json = JSON.stringify(formatBridgeResult(id, result.ok, result), null, 2);

  try {
    await fs.writeTextFile(tmpPath, json);
    await fs.rename(tmpPath, outPath);
  } catch (err) {
    try {
      await fs.remove(tmpPath);
    } catch {}
    // Fallback direct write
    await fs.writeTextFile(outPath, json).catch((e) => {
      console.error('AI Bridge: failed to write result:', e);
    });
  }
}

/**
 * Writes the PNG image bytes to .aibridge/outbox/<id>.png.
 */
export async function writeBridgeFramePng(projectDir, id, pngBase64) {
  const fs = await getFs();
  if (!fs || !projectDir || !id || !pngBase64) return;
  if (!isSafeBridgeId(String(id))) {
    log.warn('refused to write a frame with an unsafe command id:', id);
    return;
  }
  if (pngBase64.length > MAX_BRIDGE_FRAME_BASE64_CHARS) {
    log.warn('refused to write an oversized bridge frame');
    return;
  }
  const paths = getBridgePaths(projectDir);
  const pngPath = joinPath(paths.outbox, `${id}.png`);
  const tmpPath = `${pngPath}.${crypto.randomUUID()}.tmp`;
  const bytes = base64ToUint8Array(pngBase64);

  try {
    await fs.writeFile(tmpPath, bytes);
    await fs.rename(tmpPath, pngPath);
  } catch (err) {
    try {
      await fs.remove(tmpPath);
    } catch {}
    // Fallback direct write
    await fs.writeFile(pngPath, bytes).catch((e) => {
      console.error('AI Bridge: failed to write frame png:', e);
    });
  }
}

/**
 * Renders a real composited video frame via the editor's engine export pipeline.
 * Downscales to maxLongSide (default 1280px) to keep AI token cost low.
 */
export async function renderEditorFrame({
  time = 0,
  entities = [],
  tracks = [],
  scripts = [],
  resolution = { width: 1920, height: 1080 },
  mediaAssets = [],
  maxLongSide = MAX_FRAME_LONG_SIDE,
}) {
  if (typeof document === 'undefined') {
    throw new Error('renderEditorFrame requires a DOM environment');
  }

  const origW = resolution?.width || 1920;
  const origH = resolution?.height || 1080;
  const { width, height } = calculateDownscaleDimensions(origW, origH, maxLongSide);

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');

  // Own script instances: never borrow the live preview's (see the pool).
  const pool = createCanvasContainerPool({ namespace: 'bridge' });
  // A fresh script instance draws text on its first update: make sure the
  // project's web fonts are in, or the frame shows fallback glyphs.
  try {
    await document.fonts?.ready;
  } catch {
    // fonts API unavailable: draw with whatever is loaded
  }
  // Video clips are drawn from <video> elements held by this provider. Without
  // one, drawExportFrame silently skips every video, so the frame would show
  // only scripts, text and shapes instead of the whole composition.
  const videoFrameProvider = createVideoFrameProvider();
  try {
    await prepareVideoFramesForTime({
      provider: videoFrameProvider,
      entities,
      tracks,
      scripts,
      time,
      fps: 30,
      mediaAssets,
    });
    await drawExportFrame({
      ctx,
      width,
      height,
      projectWidth: origW,
      projectHeight: origH,
      time,
      entities,
      tracks,
      scripts,
      fps: 30,
      canvasContainers: pool,
      videoFrameProvider,
      mediaAssets,
    });

    const dataUrl = canvas.toDataURL('image/png');
    const base64 = dataUrl.replace(/^data:image\/png;base64,/, '');

    return {
      pngBase64: base64,
      width,
      height,
      time,
      fidelity: 'editor',
    };
  } finally {
    try {
      pool.disposeAll();
    } catch {
      // Best-effort cleanup
    }
    try {
      videoFrameProvider.disposeAll();
    } catch {
      // Best-effort cleanup
    }
  }
}

/**
 * Renders the timeline's mix from `start` for `duration` seconds to
 * .aibridge/outbox/<id>.wav (the same Rust render the export uses) and
 * measures it, so an agent can check levels it cannot hear.
 *
 * Track Inserts (VST3) are NOT applied here: this is the dry mix, which is
 * what clip and track volumes control.
 */
export async function renderBridgeAudio({
  projectDir,
  id,
  start,
  duration,
  entities = [],
  tracks = [],
  scripts = [],
  mediaAssets = [],
  sampleRate = 48000,
}) {
  const fs = await getFs();
  if (!fs) throw new Error('render_audio needs the desktop app.');
  if (!isSafeBridgeId(String(id))) throw new Error('Unsafe command id.');

  const rendered = await renderExportAudio({
    entities: withScriptSounds({ entities, tracks, scripts, mediaAssets }),
    tracks,
    mediaAssets,
    exportStartTime: start,
    exportDuration: duration,
    sampleRate,
  });
  if (!rendered) {
    throw new Error('Some clips in that range have no file on disk, so the mix cannot be rendered.');
  }

  const outPath = joinPath(getBridgePaths(projectDir).outbox, `${id}.wav`);
  try {
    await fs.copyFile(rendered.path, outPath);
  } finally {
    await fs.remove(rendered.path).catch(() => {});
  }

  let loudness = null;
  try {
    loudness = await measureLoudness(outPath);
  } catch (err) {
    log.warn('render_audio: loudness measurement failed:', err);
  }

  return {
    file: `outbox/${id}.wav`,
    sampleRate,
    fx: 'dry (track Inserts not applied)',
    loudness,
  };
}
