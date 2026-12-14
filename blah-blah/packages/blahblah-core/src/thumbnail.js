/**
 * YouTube thumbnail from the open editor: the real composited frame (the
 * app must be open on the project), cropped to fill 1280x720 and saved as
 * a JPEG under YouTube's 2 MB limit. Same rules as the app's File >
 * Export Thumbnail (src/utils/thumbnailFit.js).
 */

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  DEFAULT_BRIDGE_PORT,
  validateBridgeCommand,
  sendFileCommand,
  sendHttpCommand,
  waitForResult,
} from './bridge.js';

const execFileAsync = promisify(execFile);

export const THUMBNAIL_MAX_BYTES = 2 * 1024 * 1024;
/** ffmpeg -q:v steps (2 = best), tried until the file fits. */
const JPEG_QSCALES = [2, 3, 4, 5, 7, 9];

/** The full-resolution frame at `time` as PNG bytes, from the open editor; null if it does not answer. */
export async function requestEditorFramePng(projectDir, { time, maxSize = 0, timeoutMs = 15000 } = {}) {
  const payload = validateBridgeCommand({ type: 'render_frame', arg: { time, format: 'png', maxSize } });
  const sent = await sendFileCommand(projectDir, payload);
  const port = Number(process.env.BLAHBLAH_BRIDGE_PORT) || DEFAULT_BRIDGE_PORT;
  sendHttpCommand(payload, port, { projectDir }).catch(() => {});
  const result = await waitForResult(projectDir, sent.id, { timeoutMs, intervalMs: 50 });
  if (!result?.ok) return null;
  if (result.pngBase64) return Buffer.from(result.pngBase64, 'base64');
  try {
    return await fs.readFile(path.resolve(projectDir, '.aibridge', 'outbox', `${sent.id}.png`));
  } catch {
    return null;
  }
}

/** The ffmpeg arguments that crop-fill a picture to 1280x720 JPEG at a quality step. */
export function thumbnailFfmpegArgs(inputPath, outputPath, qscale) {
  return [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-i', inputPath,
    '-vf', 'scale=1280:720:force_original_aspect_ratio=increase:flags=lanczos,crop=1280:720',
    '-frames:v', '1',
    '-q:v', String(qscale),
    outputPath,
  ];
}

/**
 * Write `outPath` (a .jpg) from PNG bytes, stepping the JPEG quality down
 * until it is under 2 MB.
 * @returns {Promise<{ out: string, bytes: number, qscale: number, fits: boolean }>}
 */
export async function writeThumbnailJpeg(pngBuffer, outPath, { ffmpegPath = 'ffmpeg' } = {}) {
  const tmp = path.join(os.tmpdir(), `blahblah-thumb-${process.pid}-${Date.now()}.png`);
  await fs.writeFile(tmp, pngBuffer);
  try {
    let last = null;
    for (const qscale of JPEG_QSCALES) {
      await execFileAsync(ffmpegPath, thumbnailFfmpegArgs(tmp, outPath, qscale));
      const { size } = await fs.stat(outPath);
      last = { out: outPath, bytes: size, qscale, fits: size <= THUMBNAIL_MAX_BYTES };
      if (last.fits) break;
    }
    return last;
  } finally {
    await fs.rm(tmp, { force: true });
  }
}
