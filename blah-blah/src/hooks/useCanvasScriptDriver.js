import { useLayoutEffect, useEffect, useRef } from 'react';
import { updateCanvasComponent, pruneCanvasComponents, scriptUsesFootage, getLiveScriptCanvas, onLateScriptRedraw } from '../engine/canvasRunner';
import { drawExportFrame, createCanvasContainerPool } from '../engine/exportRunner';
import { isScriptComponent, isVideoEntity } from '../engine/ecs';
import { detectScriptKind } from '../engine/scriptRunner';
import { findScriptDef } from '../engine/scriptLookup';

// Longest edge of the picture a footage script gets in the preview. The preview
// is never shown larger than this; the export uses the full frame.
const MAX_FOOTAGE_EDGE = 1280;

/**
 * Runs the scripts that draw the picture below them (draw.footage / draw.shader).
 *
 * The preview is DOM layers, so that picture does not exist anywhere: it is
 * composited here with the export's own drawExportFrame, reading the live
 * <video> elements and the script canvases this frame has just drawn. With
 * nothing to load, every await in there is a resolved promise, so it all
 * finishes before the browser paints. When something does load, one pass runs
 * at a time and only the newest waiting frame is kept.
 */
function createFootageRunner() {
  const canvases = new Map(); // mountKey -> canvas
  let pool = null;
  let next = null;
  let running = false;
  let disposed = false;

  const runOnce = async ({ jobs, frame }) => {
    const { width: W, height: H } = frame;
    const scale = Math.min(1, MAX_FOOTAGE_EDGE / Math.max(W, H));
    for (const key of canvases.keys()) if (!jobs.some((j) => j.mountKey === key)) canvases.delete(key);
    for (const { mountKey, params } of jobs) {
      let canvas = canvases.get(mountKey);
      if (!canvas) {
        canvas = document.createElement('canvas');
        canvases.set(mountKey, canvas);
      }
      const w = Math.max(1, Math.round(W * scale));
      const h = Math.max(1, Math.round(H * scale));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      pool = pool || createCanvasContainerPool({ namespace: 'footage' });
      await drawExportFrame({
        ctx: canvas.getContext('2d'),
        width: w,
        height: h,
        projectWidth: W,
        projectHeight: H,
        ...frame.draw,
        canvasContainers: pool,
        stopBeforeId: params.entityId,
        liveScriptCanvas: getLiveScriptCanvas,
      });
      if (disposed) return;
      updateCanvasComponent({ ...params, footage: canvas });
    }
  };

  const pump = async () => {
    if (running) return;
    running = true;
    try {
      while (next && !disposed) {
        const job = next;
        next = null;
        await runOnce(job);
      }
    } catch (err) {
      console.warn('[preview] could not draw the footage below a script:', err);
    } finally {
      running = false;
    }
  };

  return {
    run(work) {
      next = work.jobs.length > 0 ? work : null;
      if (next) void pump();
      else if (pool && !running) {
        pool.disposeAll();
        pool = null;
        canvases.clear();
      }
    },
    dispose() {
      disposed = true;
      next = null;
      pool?.disposeAll();
      pool = null;
      canvases.clear();
    },
  };
}
 
/**
 * Drives canvas-kind script components every frame: mounts on first
 * appearance, calls onUpdate with the absolute-timeline localTime every
 * tick, and unmounts/prunes once an entity or script leaves the active
 * window. Pulled out of EntityRenderer.jsx as its own hook — it owns the
 * canvasContainerRefs map (JSX attaches containers into it via a ref
 * callback keyed the same way this hook reads them) and the corresponding
 * unmount cleanup.
 *
 * FLICKER FIX: this must stay a `useLayoutEffect`, not a plain `useEffect`.
 * Passive effects run asynchronously *after* the browser has already
 * painted the current commit, so during playback (a rAF-driven
 * `currentTime` state update every frame) there's a real window where the
 * browser can paint before this effect's ctx.clearRect()/redraw calls run
 * for the new time — i.e. it briefly shows the *previous* frame's canvas
 * pixels before this effect catches up. That reads as flicker/glitching,
 * and gets worse the higher a script's `speed`-style prop is (more visual
 * change per frame makes the stale frame more noticeable). This is not a
 * bug in individual canvas scripts (they are pure functions of absolute
 * `time`, exactly per the P0 #2 contract) — it's the renderer's effect
 * timing. `useLayoutEffect` runs synchronously right after DOM mutations
 * but *before* the browser paints, so the canvas is fully redrawn for the
 * current `currentTime` before anything hits the screen — this is the fix
 * React's own docs recommend for any imperative canvas/DOM paint that's
 * driven by props/state (see
 * https://react.dev/reference/react/useLayoutEffect).
 */
export function useCanvasScriptDriver({ computedEntities, scripts, currentTime, fps, resolution, fallbackResolution, entities, mediaAssets, tracks = [], videoRefs = null }) {
  const canvasContainerRefs = useRef({});
  const footageRunnerRef = useRef(null);
  const footageWorkRef = useRef(null);
 
  useLayoutEffect(() => {
    const activeMountKeys = [];
    const footageJobs = [];
    const width = resolution?.width > 0 ? resolution.width : fallbackResolution.width;
    const height = resolution?.height > 0 ? resolution.height : fallbackResolution.height;
    computedEntities.forEach(({ entity, localTime }) => {
      for (const comp of entity.components || []) {
        if (!isScriptComponent(comp) || comp.enabled === false || !comp.scriptId) continue;
        const scriptDef = findScriptDef(scripts, comp);
        if (!scriptDef || !scriptDef.code) continue;
        if (detectScriptKind(scriptDef.code) !== 'canvas') continue;
 
        const mountKey = `${entity.id}::${comp.scriptId}`;
        activeMountKeys.push(mountKey);
        const container = canvasContainerRefs.current[mountKey];
        if (!container) continue;
 
        const params = {
          entityId: entity.id,
          scriptId: comp.scriptId,
          scriptName: scriptDef.name,
          scriptCode: scriptDef.code,
          container,
          localTime,
          frame: Math.round(localTime * fps),
          fps,
          props: comp.props || {},
          allEntities: entities,
          allAssets: mediaAssets,
          tracks,
          cues: entity.cues,
          duration: entity.duration ?? 5,
          startTime: entity.startTime ?? 0,
          // Project's real output resolution — the default a canvas
          // script receives as canvasWidth/canvasHeight unless it
          // overrides via its own static props (see canvasRunner.js).
          canvasWidth: width,
          canvasHeight: height,
          // DOM-free canvas scripts run in a Worker against an OffscreenCanvas;
          // the runner falls back to this thread automatically.
          allowWorker: true,
        };
        if (scriptUsesFootage(scriptDef.code)) {
          footageJobs.push({ mountKey, params, z: tracks.findIndex((t) => t.id === entity.trackId) });
        } else {
          updateCanvasComponent(params);
        }
      }
    });
 
    pruneCanvasComponents(activeMountKeys);

    // Scripts that draw the footage below them go last, lowest track first, so
    // each one sees this frame's version of everything under it.
    footageJobs.sort((a, b) => a.z - b.z);
    footageWorkRef.current = {
      jobs: footageJobs,
      frame: {
        width,
        height,
        draw: {
          time: currentTime,
          entities,
          tracks,
          scripts,
          fps,
          mediaAssets,
          computedEntities,
          videoFrameProvider: {
            getVideoElement: (id) => videoRefs?.current?.[id] || null,
            getMediaDurations: () => ({}),
          },
        },
      },
    };
    if (footageJobs.length > 0 && !footageRunnerRef.current) footageRunnerRef.current = createFootageRunner();
    footageRunnerRef.current?.run(footageWorkRef.current);
  }, [computedEntities, scripts, currentTime, fps, resolution?.width, resolution?.height, entities, mediaAssets, tracks]);

  // While paused, a scrubbed <video> shows its new frame only after the render
  // that asked for it: draw the footage scripts again when it lands (and on the
  // next frames, since 'seeked' can fire just before the frame is readable).
  const videoIds = computedEntities.filter(({ entity }) => isVideoEntity(entity)).map(({ entity }) => entity.id).join('|');
  useEffect(() => {
    const videos = videoIds.split('|').map((id) => videoRefs?.current?.[id]).filter(Boolean);
    let raf = 0;
    const redraw = () => {
      const work = footageWorkRef.current;
      if (work?.jobs.length > 0) footageRunnerRef.current?.run(work);
    };
    const onFrame = (e) => {
      if (!footageWorkRef.current?.jobs.length) return;
      redraw();
      e.target.requestVideoFrameCallback?.(redraw);
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => { raf = requestAnimationFrame(redraw); });
    };
    videos.forEach((v) => {
      v.addEventListener('seeked', onFrame);
      v.addEventListener('loadeddata', onFrame);
    });
    return () => {
      cancelAnimationFrame(raf);
      videos.forEach((v) => {
        v.removeEventListener('seeked', onFrame);
        v.removeEventListener('loadeddata', onFrame);
      });
    };
  }, [videoIds, videoRefs]);
 
  // A script below a footage script can finish after the frame that asked for it
  // (images landing, a Worker). While paused no newer frame follows, so the
  // footage is taken again; during playback the next frame does it anyway.
  useEffect(() => {
    let timer = 0;
    const unsubscribe = onLateScriptRedraw(() => {
      const work = footageWorkRef.current;
      if (!work?.jobs.length) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (footageWorkRef.current === work) footageRunnerRef.current?.run(work);
      }, 40);
    });
    return () => {
      clearTimeout(timer);
      unsubscribe();
    };
  }, []);

  // Clean up canvas components when the owning component unmounts.
  useEffect(() => {
    return () => {
      footageRunnerRef.current?.dispose();
      footageRunnerRef.current = null;
      pruneCanvasComponents([]);
    };
  }, []);
 
  return { canvasContainerRefs };
}