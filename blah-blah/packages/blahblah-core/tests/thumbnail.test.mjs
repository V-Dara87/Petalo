import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { writeThumbnailJpeg, thumbnailFfmpegArgs } from '../src/thumbnail.js';

const hasFfmpeg = (() => {
  try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; }
})();

test('ffmpeg args crop-fill to 1280x720', () => {
  const args = thumbnailFfmpegArgs('in.png', 'out.jpg', 3);
  assert.match(args[args.indexOf('-vf') + 1], /scale=1280:720:force_original_aspect_ratio=increase.*crop=1280:720/);
  assert.equal(args[args.indexOf('-q:v') + 1], '3');
});

test('a portrait PNG becomes a 1280x720 JPEG under 2 MB', { skip: !hasFfmpeg && 'ffmpeg not installed' }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bb-thumb-'));
  const png = path.join(dir, 'frame.png');
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=1080x1920', '-frames:v', '1', png]);
  const out = path.join(dir, 'thumb.jpg');
  const res = await writeThumbnailJpeg(await fs.readFile(png), out);
  assert.equal(res.fits, true);
  assert.equal(res.qscale, 2);
  const probe = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', out]).toString().trim();
  assert.equal(probe, '1280,720');
  await fs.rm(dir, { recursive: true, force: true });
});
