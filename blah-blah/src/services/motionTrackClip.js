/**
 * Motion tracking in the app: reads a video clip's frames the way export does
 * (in order, with WebCodecs) and runs the shared tracker on them. The CLI does
 * the same with ffmpeg (packages/blahblah-core/src/trackMotion.js).
 */

import { createVideoFrameProvider } from '../engine/exportRunner';
import { resolveKeyframedComponents } from '../engine/keyframes';
import {
  clipVideoTiming, createMotionTracker, followKeyframes, followProblem, greyFromRgba, mergeFollowKeyframes,
  projectBoxToVideo, samplesToProject, smoothTrack, trackingFrameSize,
} from '../../packages/blahblah-core/src/motionTracker.js';

const transformAt = (entity, local) =>
  (resolveKeyframedComponents(entity, local) || []).find((c) => c.type === 'Transform') || {};

/** @returns {Promise<{ keyframes: object, keyCount: number, lostAt: number|null, hiddenSeconds: number }>} */
export async function trackClipMotion({
  clipId, targetId, box, time, frame, fps = 30, snap, followScale, followRotation, getEntities, signal, onProgress,
}) {
  const find = (id) => getEntities().find((e) => e.id === id);
  const clip = find(clipId);
  const target = find(targetId);
  if (!clip || !target) throw new Error('That clip no longer exists.');
  const problem = followProblem(clip, target);
  if (problem) throw new Error(problem);

  const clipStart = clip.startTime || 0;
  const end = Math.min(clipStart + (clip.duration || 0), (target.startTime || 0) + (target.duration || 0));
  if (time < clipStart || time >= end) throw new Error('Draw the box at a time when both clips are on screen.');

  const timing = clipVideoTiming(clip);
  const firstLocal = time - clipStart;
  const count = Math.max(2, Math.floor((end - time) * fps));
  const provider = createVideoFrameProvider({ sequential: true });
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  try {
    let tracker = null;
    let size = null;
    const raw = [];
    let kx = 1;
    let ky = 1;
    for (let i = 0; i < count; i += 1) {
      if (signal?.aborted) throw new Error('Stopped.');
      const local = firstLocal + i / fps;
      await provider.seekTo(clip.id, timing.src, null, timing.offset + local * timing.rate, timing.rate);
      const media = provider.getVideoElement(clip.id);
      if (!tracker) {
        const mediaWidth = media.videoWidth || media.width;
        const mediaHeight = media.videoHeight || media.height;
        size = { mediaWidth, mediaHeight, projectWidth: frame.width, projectHeight: frame.height };
        const videoBox = projectBoxToVideo(box, { ...size, transform: transformAt(clip, local) });
        if (!videoBox) throw new Error('The box is not on the video picture.');
        const small = trackingFrameSize(mediaWidth, mediaHeight, videoBox);
        canvas.width = small.width;
        canvas.height = small.height;
        kx = small.width / mediaWidth;
        ky = small.height / mediaHeight;
        size.videoBox = { x: videoBox.x * kx, y: videoBox.y * ky, w: videoBox.w * kx, h: videoBox.h * ky };
      }
      ctx.drawImage(media, 0, 0, canvas.width, canvas.height);
      const grey = greyFromRgba(ctx.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height);
      if (!tracker) {
        const b = size.videoBox;
        tracker = createMotionTracker(grey, b);
        raw.push({ local, x: b.x + b.w / 2, y: b.y + b.h / 2, scale: 1, lost: false });
      } else {
        raw.push({ local, ...tracker.step(grey) });
      }
      if (i % 10 === 0) {
        onProgress?.((i + 1) / count);
        await new Promise((r) => { setTimeout(r, 0); }); // keep the editor responsive
      }
    }

    const inVideo = smoothTrack(raw).map((s) => ({ ...s, x: s.x / kx, y: s.y / ky }));
    // Read the target again: it may have been edited while this ran.
    const latest = find(targetId);
    if (!latest) throw new Error('That clip no longer exists.');
    const samples = samplesToProject(inVideo, { ...size, clip, target: latest, transformAt: (t) => transformAt(clip, t) });
    const base = transformAt(latest, Math.max(0, time - (latest.startTime || 0)));
    const keys = followKeyframes(samples, latest, { snap, followScale, followRotation, base });
    let tail = 0;
    while (tail < inVideo.length && inVideo[inVideo.length - 1 - tail].lost) tail += 1;
    return {
      keyframes: mergeFollowKeyframes(latest, keys),
      keyCount: keys.x.length,
      lostAt: tail > 0 ? clipStart + inVideo[inVideo.length - tail].local : null,
      hiddenSeconds: (inVideo.filter((s) => s.lost).length - tail) / fps,
    };
  } finally {
    provider.disposeAll();
  }
}
