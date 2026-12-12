/**
 * motionBlur — pure helpers for export-time motion blur.
 *
 * HOW IT WORKS (temporal supersampling, per layer)
 * ------------------------------------------------
 * A real camera exposes the sensor for a fraction of each frame (the
 * "shutter"). Anything that moves during that window smears. We reproduce it
 * deterministically: for each layer whose pose (position / rotation / scale /
 * opacity / 3D projection) changes inside the shutter window, exportRunner.js
 * draws the layer at several evenly spaced sub-frame times and averages the
 * results. Layers that do not move are drawn once, exactly as before, so a
 * static frame costs nothing extra and stays pixel-identical.
 *
 * Only the layer's POSE is sampled at the sub-times. Its content (video frame,
 * text, script output) stays at the frame's own time — the blur comes from
 * transform animation (keyframes, motion scripts, 3D camera moves), not from
 * re-seeking video.
 *
 * Everything here is free of DOM/canvas access so it can be unit tested.
 */

export const MOTION_BLUR_DEFAULTS = Object.freeze({
  enabled: false,
  /** Sub-frame samples per frame. More = smoother trails, slower export. */
  samples: 8,
  /** Shutter angle in degrees. 180° = exposure lasts half a frame (film look). */
  shutterAngle: 180,
});

export const MOTION_BLUR_MIN_SAMPLES = 2;
export const MOTION_BLUR_MAX_SAMPLES = 32;
export const MOTION_BLUR_MIN_ANGLE = 1;
export const MOTION_BLUR_MAX_ANGLE = 720;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/**
 * Validates user options. Returns null when motion blur is off (or the
 * options are unusable), otherwise `{ samples, shutterAngle }` clamped to
 * sane ranges.
 */
export function normalizeMotionBlur(options) {
  if (!options || options.enabled !== true) return null;
  const rawSamples = Number(options.samples ?? MOTION_BLUR_DEFAULTS.samples);
  const rawAngle = Number(options.shutterAngle ?? MOTION_BLUR_DEFAULTS.shutterAngle);
  if (!Number.isFinite(rawSamples) || !Number.isFinite(rawAngle)) return null;
  return {
    samples: clamp(Math.round(rawSamples), MOTION_BLUR_MIN_SAMPLES, MOTION_BLUR_MAX_SAMPLES),
    shutterAngle: clamp(rawAngle, MOTION_BLUR_MIN_ANGLE, MOTION_BLUR_MAX_ANGLE),
  };
}

/**
 * Times (seconds) at which a layer is sampled for the frame at `time`.
 * The exposure window is centred on the frame time and split into `samples`
 * equal slices; each sample sits in the middle of its slice, so every sample
 * carries the same weight.
 */
export function getMotionBlurSampleTimes(time, fps, shutterAngle, samples) {
  const frameDuration = 1 / (fps > 0 ? fps : 30);
  const exposure = frameDuration * (shutterAngle / 360);
  const n = Math.max(1, Math.floor(samples));
  const times = [];
  for (let i = 0; i < n; i += 1) {
    times.push(time + ((i + 0.5) / n - 0.5) * exposure);
  }
  return times;
}

/**
 * Weight to composite sample `index` (0-based) with so that painting the
 * samples one after another with globalAlpha = weight yields their exact
 * average (running mean: 1, 1/2, 1/3, ...).
 */
export function getRunningMeanAlpha(index) {
  return 1 / (index + 1);
}

const POSE_KEYS = [
  'x', 'y', 'rotation', 'rotationX', 'rotationY',
  'scaleX', 'scaleY', 'opacity', 'pivotX', 'pivotY',
];

const roundNum = (v) => (Number.isFinite(v) ? Math.round(v * 1e4) / 1e4 : 'n');

function flattenNumbers(value, out = []) {
  if (typeof value === 'number') {
    out.push(roundNum(value));
  } else if (Array.isArray(value) || ArrayBuffer.isView(value)) {
    for (const v of value) flattenNumbers(v, out);
  } else if (value && typeof value === 'object') {
    for (const v of Object.values(value)) flattenNumbers(v, out);
  }
  return out;
}

/**
 * A string that is equal for two resolved layer items exactly when they would
 * be drawn at the same place. Covers the 2D transform and, for 3D layers, the
 * camera projection (screen position, quad, mesh matrix).
 */
export function poseSignature(item) {
  const t = item?.transform || {};
  const parts = POSE_KEYS.map((k) => roundNum(t[k]));
  const p = item?.projectedTransform;
  if (p) {
    parts.push(
      roundNum(p.screenX), roundNum(p.screenY),
      roundNum(p.scaleX), roundNum(p.scaleY), roundNum(p.rotationZ)
    );
    if (p.quad) parts.push(flattenNumbers(p.quad).join(','));
    if (p.camMatrix) parts.push(flattenNumbers(p.camMatrix).join(','));
  }
  return parts.join('|');
}

/**
 * Given the layer as resolved at the frame time (`item`) and the same layer
 * as resolved at each sample time (`sampleItems`, entries may be missing when
 * the clip is not active then), returns the per-sample items to draw — or
 * null when nothing moves, meaning a single normal draw is enough.
 *
 * Content-timing fields (localTime, transitionState, ...) always come from
 * `item`; only the pose-related fields are taken from the sampled item.
 */
export function buildBlurSamples(item, sampleItems) {
  if (!item || !Array.isArray(sampleItems) || sampleItems.length < 2) return null;
  const subs = sampleItems.map((s) =>
    s
      ? {
          ...item,
          transform: s.transform ?? item.transform,
          projectedTransform: s.projectedTransform,
          layerBox: s.layerBox ?? item.layerBox,
          is3D: s.is3D ?? item.is3D,
        }
      : item
  );
  const first = poseSignature(subs[0]);
  return subs.every((s) => poseSignature(s) === first) ? null : subs;
}