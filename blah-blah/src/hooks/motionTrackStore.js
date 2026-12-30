/**
 * motionTrackStore — the state of one motion-tracking job, shared by the
 * Motion Tracking card (Inspector) and the box you draw on the preview
 * (components/preview/MotionTrackOverlay.jsx). Same external-store shape as
 * noteDrawStore. Lives outside React so selecting another clip does not stop
 * a running track.
 */

import { useSyncExternalStore } from 'react';
import { trackClipMotion } from '../services/motionTrackClip';
import { pausePlayback } from './notesStore';

const IDLE = Object.freeze({
  phase: 'idle', // 'idle' | 'picking' | 'ready' | 'tracking'
  clipId: null,
  box: null, // { x, y, w, h } project pixels from the frame's top-left
  time: 0, // project seconds the box was drawn at
  frame: null, // { width, height } of the project
  progress: 0,
  message: '',
});

let state = IDLE;
let controller = null;
const listeners = new Set();

function setState(patch) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const getMotionTrackSnapshot = () => state;

export function useMotionTrack() {
  return useSyncExternalStore(subscribe, getMotionTrackSnapshot, getMotionTrackSnapshot);
}

export function startPickingBox(clipId) {
  if (state.phase === 'tracking') return;
  pausePlayback();
  setState({ ...IDLE, phase: 'picking', clipId });
}

export function setPickedBox(box, time, frame) {
  if (state.phase !== 'picking') return;
  setState({ phase: 'ready', box, time, frame });
}

export function cancelMotionTrack() {
  controller?.abort();
  controller = null;
  setState(IDLE);
}

/**
 * Tracks the picked box and hands the target's new keyframes to `onDone`.
 * @param {{ targetId: string, snap: boolean, followScale: boolean, followRotation: boolean, fps: number, getEntities: () => object[], onDone: (targetId: string, result: { keyframes: object, keyCount: number, lostAt: number|null }) => void }} o
 */
export async function runMotionTrack({ targetId, snap, followScale, followRotation, fps, getEntities, onDone }) {
  if (state.phase !== 'ready') return;
  const { clipId, box, time, frame } = state;
  const job = new AbortController();
  controller = job;
  setState({ phase: 'tracking', progress: 0, message: '' });
  try {
    const result = await trackClipMotion({
      clipId, targetId, box, time, frame, fps, snap, followScale, followRotation, getEntities,
      signal: job.signal,
      onProgress: (progress) => { if (controller === job) setState({ progress }); },
    });
    if (controller !== job) return;
    onDone(targetId, result);
    setState({
      phase: 'ready',
      message: result.lostAt === null
        ? `Done. ${result.keyCount} position keys added.${result.hiddenSeconds >= 0.1 ? ` It was hidden for ${result.hiddenSeconds.toFixed(1)}s; the path goes straight across, so check that part.` : ''}`
        : `Lost it at ${result.lostAt.toFixed(1)}s. If it left the picture there, end the follower clip at that time. If not, move the playhead there, draw a new box and track again; the part before stays.`,
    });
  } catch (err) {
    if (controller === job) setState({ phase: 'ready', message: err?.message || String(err) });
  } finally {
    if (controller === job) controller = null;
  }
}
