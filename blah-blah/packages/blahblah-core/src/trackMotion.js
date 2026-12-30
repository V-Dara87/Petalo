/**
 * Motion tracking for the CLI and MCP: reads a video clip's frames with ffmpeg
 * and makes another clip follow what is inside a box. The tracker itself is
 * motionTracker.js, the same one the app's Motion Tracking card uses.
 */

import { execFile, spawn } from 'node:child_process';
import { findEntity } from './entities.js';
import { evaluateTransformAt } from './render.js';
import { clipMediaPath } from './silence.js';
import {
  clipVideoTiming, createMotionTracker, followKeyframes, followProblem, mergeFollowKeyframes,
  projectBoxToVideo, samplesToProject, smoothTrack, trackingFrameSize,
} from './motionTracker.js';

/** Size the video is shown at (phone rotation and non-square pixels applied). */
function displaySize(file, at, ffmpegPath) {
  return new Promise((resolve, reject) => {
    execFile(ffmpegPath, ['-v', 'error', '-ss', String(at), '-i', file, '-frames:v', '1', '-vf', 'scale=iw*sar:ih,setsar=1', '-c:v', 'pgm', '-f', 'image2pipe', '-'],
      { encoding: 'buffer', maxBuffer: 256 * 1024 * 1024, windowsHide: true }, (err, out, stderr) => {
        const m = /^P5\s+(\d+)\s+(\d+)/.exec(out?.subarray(0, 40).toString('latin1') || '');
        if (err || !m) reject(new Error(`Cannot read a video frame at ${at}s of "${file}": ${String(stderr || err?.message || '').trim() || 'no frame there'}`));
        else resolve({ width: Number(m[1]), height: Number(m[2]) });
      });
  });
}

/** Calls onFrame({data,width,height}, index) for each grey frame, in order. */
function readGreyFrames(file, { start, duration, fps, width, height, ffmpegPath }, onFrame) {
  return new Promise((resolve, reject) => {
    // round=up: frame n is the last one that started by n/fps, as a player shows it.
    const child = spawn(ffmpegPath, ['-v', 'error', '-ss', String(start), '-t', String(duration), '-i', file, '-an',
      '-vf', `fps=${fps}:round=up,scale=${width}:${height}:flags=area,format=gray`, '-f', 'rawvideo', '-'], { windowsHide: true });
    const size = width * height;
    let frame = new Uint8Array(size);
    let filled = 0;
    let index = 0;
    let stderr = '';
    let failed = null;
    child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-2000); });
    child.stdout.on('data', (chunk) => {
      if (failed) return;
      try {
        for (let at = 0; at < chunk.length;) {
          const n = Math.min(size - filled, chunk.length - at);
          frame.set(chunk.subarray(at, at + n), filled);
          filled += n;
          at += n;
          if (filled === size) {
            onFrame({ data: frame, width, height }, index);
            index += 1;
            frame = new Uint8Array(size);
            filled = 0;
          }
        }
      } catch (err) {
        failed = err;
        child.kill();
      }
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (failed) reject(failed);
      else if (code !== 0) reject(new Error(`ffmpeg failed: ${stderr.trim()}`));
      else resolve(index);
    });
  });
}

/**
 * Tracks a box on a video clip and works out the keyframes that make another
 * clip follow it. Reads only; save the result with applyMotionTrack.
 *
 * @param {string} projectDir
 * @param {object} project
 * @param {{ clipId: string, targetId: string, at?: number, until?: number, box: {x:number,y:number,w:number,h:number}, snap?: boolean, followScale?: boolean, followRotation?: boolean }} opts
 *   at / until: project seconds (default: the clip's start and end). box:
 *   project pixels from the top-left of the frame, as seen at `at`.
 */
export async function planMotionTrack(projectDir, project, {
  clipId, targetId, at, until, box, snap = false, followScale = false, followRotation = false, ffmpegPath = 'ffmpeg',
} = {}) {
  const clip = findEntity(project, clipId);
  if (!clip) throw new Error(`Clip not found: ${clipId}`);
  const target = findEntity(project, targetId);
  if (!target) throw new Error(`Clip not found: ${targetId}`);
  const problem = followProblem(clip, target);
  if (problem) throw new Error(problem);
  if (!box || ![box.x, box.y, box.w, box.h].every(Number.isFinite) || box.w <= 0 || box.h <= 0) {
    throw new Error('box needs x, y, w and h in project pixels (w and h above 0).');
  }

  const clipStart = Number(clip.startTime) || 0;
  const clipEnd = clipStart + (Number(clip.duration) || 0);
  const targetEnd = (Number(target.startTime) || 0) + (Number(target.duration) || 0);
  const from = Number.isFinite(at) ? at : clipStart;
  const to = Math.min(Number.isFinite(until) ? until : clipEnd, clipEnd, targetEnd);
  if (from < clipStart - 1e-6 || from >= to) throw new Error(`Start time ${from}s is not inside the part both clips share (${clipStart}s - ${to}s).`);

  const timing = clipVideoTiming(clip);
  const file = clipMediaPath(projectDir, timing.src);
  const fps = Math.min(60, Math.max(1, Number(project.fps) || 30));
  const firstLocal = from - clipStart;
  const mediaStart = timing.offset + firstLocal * timing.rate;
  const media = await displaySize(file, mediaStart, ffmpegPath);
  const size = {
    mediaWidth: media.width,
    mediaHeight: media.height,
    projectWidth: project.resolution?.width || 1920,
    projectHeight: project.resolution?.height || 1080,
  };
  const videoBox = projectBoxToVideo(box, { ...size, transform: evaluateTransformAt(clip, firstLocal) });
  if (!videoBox) throw new Error('The box is not on the video picture.');

  const small = trackingFrameSize(media.width, media.height, videoBox);
  const k = small.width / media.width;
  const ky = small.height / media.height;
  let tracker = null;
  const raw = [];
  await readGreyFrames(file, { start: mediaStart, duration: (to - from) * timing.rate, fps: fps / timing.rate, ...small, ffmpegPath }, (frame, i) => {
    const local = firstLocal + i / fps;
    if (!tracker) {
      const b = { x: videoBox.x * k, y: videoBox.y * ky, w: videoBox.w * k, h: videoBox.h * ky };
      tracker = createMotionTracker(frame, b);
      raw.push({ local, x: b.x + b.w / 2, y: b.y + b.h / 2, scale: 1, lost: false });
    } else {
      raw.push({ local, ...tracker.step(frame) });
    }
  });
  if (raw.length < 2) throw new Error('The video has no frames in that part.');

  const inVideo = smoothTrack(raw).map((s) => ({ ...s, x: s.x / k, y: s.y / ky }));
  const samples = samplesToProject(inVideo, { ...size, clip, target, transformAt: (t) => evaluateTransformAt(clip, t) });
  const firstShared = Math.max(0, from - (Number(target.startTime) || 0));
  const keys = followKeyframes(samples, target, { snap, followScale, followRotation, base: evaluateTransformAt(target, firstShared) });
  const lostFrames = inVideo.filter((s) => s.lost).length;
  // Trailing loss means it never came back: worth telling, unlike a hand passing by.
  let tail = 0;
  while (tail < inVideo.length && inVideo[inVideo.length - 1 - tail].lost) tail += 1;
  return {
    clipId: clip.id,
    targetId: target.id,
    targetName: target.name || target.id,
    from,
    to,
    frames: raw.length,
    lostFrames,
    lostAt: tail > 0 ? Math.round((clipStart + inVideo[inVideo.length - tail].local) * 1000) / 1000 : null,
    keyframes: Object.fromEntries(Object.entries(keys).map(([f, list]) => [f, list.length])),
    keys,
  };
}

/** Saves a planned track onto its target clip. Mutates `project`. */
export function applyMotionTrack(project, plan) {
  const target = findEntity(project, plan.targetId);
  if (!target) throw new Error(`Clip not found: ${plan.targetId}`);
  target.keyframes = mergeFollowKeyframes(target, plan.keys);
  return target;
}
