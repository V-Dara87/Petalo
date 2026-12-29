import {
  compileScriptModule,
  getScriptError,
  extractScriptProps,
  isScriptDisabled,
  markScriptSlow,
  markScriptHang,
  formatRuntimeError,
  getCallBudgetMs,
  getCompiledModuleCode,
} from './scriptRunner.js';
import { ScriptWorkerHost, ScriptHangError } from './scriptWorkerHost.js';
import { resolveScriptProps } from './referenceTypes.js';
import { Tween } from './motionTween.js';
import { pushRuntimeError, withScriptConsole } from './scriptConsole.js';
import { globalFrameCache } from './frameCache.js';
import { DrawContext } from '../../packages/blahblah-sdk/index.js';
import { createScriptHost } from './scriptMedia.js';
import { renderScriptShader } from './scriptShader.js';
import { makeAudioReader } from './scriptAudio.js';
import { makeCueReader, cueStamp } from './cues.js';

// ─── Frame-cache key helpers ────────────────────────────────────────────────
const REFERENCE_FIELD_TYPES = new Set(['entity', 'asset', 'struct', 'struct[]', 'asset[]', 'entity[]']);
const schemaRefMemo = new WeakMap();

/** True when resolveScriptProps could turn any field into an entity/asset reference. */
function schemaHasReferences(schema) {
  if (!Array.isArray(schema) || schema.length === 0) return false;
  let hit = schemaRefMemo.get(schema);
  if (hit === undefined) {
    hit = schema.some((f) => REFERENCE_FIELD_TYPES.has(f.type)
      || (f.type === 'array' && (f.itemType === 'asset' || f.itemType === 'entity')));
    schemaRefMemo.set(schema, hit);
  }
  return hit;
}

const identityIds = new WeakMap();
let nextIdentityId = 1;

/** Small stable number for an object's identity (changes whenever the array is replaced). */
function identityStamp(obj) {
  if (!obj || typeof obj !== 'object') return 0;
  let id = identityIds.get(obj);
  if (id === undefined) {
    id = nextIdentityId++;
    identityIds.set(obj, id);
  }
  return id;
}
 
/**
 * P0 #2 — canvas-kind script lifecycle runner.
 *
 * Canvas-kind scripts (detected via detectScriptKind in scriptRunner.js —
 * the runtime sees ONE component type, ScriptComponent, and dispatches
 * here when the script implements the canvas contract) follow this
 * contract:
 *
 *   export default class MyThing {
 *     static props = { speed: { type: 'number', default: 1, min: 0, max: 10 } };
 *     onMount({ container, props, canvasWidth, canvasHeight }) {}
 *     onUpdate({ container, time, frame, props, canvasWidth, canvasHeight }) {}
 *     onUnmount() {}
 *   }
 *
 * External packages (THREE, gsap, etc.) are pulled in via plain ES
 * `import` statements at the top of the script and resolved through
 * packageResolver.js/moduleCache.js — fetched from esm.sh once, then
 * served from IndexedDB on every subsequent load, fully offline. There is
 * no separate `libs` object anymore; the old CANVAS_LIB_SOURCES CDN
 * <script>-tag loader (uncached, always required network) was removed.
 *
 * `container` is a plain <div> owned by EntityRenderer for this entity.
 * `time`/`frame` are ABSOLUTE-TIMELINE-derived (localTime = currentTime -
 * entity.startTime), never wall-clock/rAF-accumulated, so scrubbing and
 * export both "just work" the same way the motion-script onUpdate does
 * for the render pipeline.
 *
 * Reuses compileScriptModule/extractScriptProps from scriptRunner.js
 * unchanged — canvas-kind scripts don't need their own compile/props
 * pipeline.
 *
 * ─── canvasWidth / canvasHeight ────────────────────────────────────────
 * The runner doesn't measure the DOM (`container.clientWidth`) for you —
 * that's often 0 or a CSS-scaled preview size, not the project's real
 * output resolution, which is why scripts used to have to guess. Instead:
 *
 *   - The caller (EntityRenderer.jsx) passes the PROJECT's resolution as
 *     `canvasWidth`/`canvasHeight` on every call — this is the default.
 *   - A script can override it per-instance by declaring `canvasWidth`
 *     and/or `canvasHeight` in its own `static props` (e.g. `{ type:
 *     'number', default: 512 }`). Once declared, that field is a normal
 *     Inspector-editable/keyframeable prop, and its resolved value (from
 *     `props`) wins over the project default for that entity.
 *   - Either way, the effective numbers are handed to the script as
 *     `canvasWidth`/`canvasHeight` in onMount/onUpdate/onSeek — this
 *     function does NOT resize the container or canvas itself; the script
 *     decides what to do with the numbers (size a <canvas>, set a
 *     WebGLRenderer size, ignore them, etc.).
 */
 
// Per-entity+script mounted-instance state, keyed by a mount key of
// `entityId::scriptId` (not just entity id), so we know when to call
// onMount vs onUpdate vs onUnmount as entities enter/leave the active
// window or their script changes — and so multiple canvas-kind scripts on
// one entity each get their own independent lifecycle.
const mountedInstances = new Map();
 
// Constructor failures, remembered per mount key as the exact code string that
// failed. A constructor that throws (a bad import, a missing WebGL context)
// would otherwise be retried on EVERY frame — 60 thrown errors and 60 Console
// entries a second. Only a code change (a new string) clears the memory.
const failedConstructors = new Map();
 
const mountKeyFor = (entityId, scriptId = '') => `${entityId}::${scriptId || ''}`;

/**
 * Entity ids starting with this belong to an export / bridge-frame pool
 * (`@<namespace>:<entityId>`), not to the live preview: the preview's prune
 * leaves them alone and the pool unmounts them itself.
 */
export const SCRIPT_MOUNT_NAMESPACE_PREFIX = '@';

// ─── Worker execution for canvas scripts ────────────────────────────────────
//
// Canvas scripts are pure per-frame drawing, so they run in a module Worker
// against an OffscreenCanvas (see scriptWorkerHost.js / scriptWorkerRuntime.js).
// `container` is null inside the worker, so scripts that touch the live DOM are
// detected up front and stay on the main thread — as does any script whose
// worker evaluation fails. A script that hangs is disabled instead of being
// re-run on the main thread, which is the freeze this path exists to prevent.
const workerFallbackCodes = new Map(); // mountKey -> code string that failed in a worker
const WORKER_INCOMPATIBLE_SOURCE =
  /\b(audio|footage|shader|loadImage|playOneShot|play|container|document|window|globalThis|self|renderer|THREE|WebGL|AudioContext|Image|FontFace|ResizeObserver|IntersectionObserver|MutationObserver|HTMLElement|Node|appendChild|createElement|querySelector|getElementById)\b/;
// Inspector action buttons call methods on the LIVE instance
// (scriptActions.js), which a worker cannot expose; those scripts stay on the
// main thread so their actions keep working.
const WORKER_ACTION_BUTTON_SOURCE = /\bbutton\s*\(|type\s*:\s*['"]button['"]/;

/** The script draws the picture below it, so the caller must supply `footage`. */
const FOOTAGE_SOURCE = /\.\s*(footage|shader)\s*\(/;
export function scriptUsesFootage(scriptCode) {
  return FOOTAGE_SOURCE.test(scriptCode || '');
}

/** The script reads the timeline's sound: its frames depend on other clips. */
const AUDIO_SOURCE = /\baudio\b/;

/**
 * Props with every asset reference turned into plain data, so they can be
 * posted to the Worker (which rebuilds the references). Null when a prop cannot
 * cross: an entity reference reads live project state through functions.
 */
function packWorkerProps(value) {
  if (typeof value === 'function') return null;
  if (!value || typeof value !== 'object') return { value };
  if (typeof value.exists === 'function') {
    if (typeof value.loadImage !== 'function') return null; // EntityRef
    const { id, name, src, type, duration } = value;
    return { value: { __petaloAsset: { id, name, src, type, duration } } };
  }
  const out = Array.isArray(value) ? [] : {};
  for (const [key, item] of Object.entries(value)) {
    const packed = packWorkerProps(item);
    if (!packed) return null;
    out[key] = packed.value;
  }
  return { value: out };
}

function canRunScriptInWorker(scriptCode) {
  return Boolean(
    scriptCode &&
    typeof Worker !== 'undefined' &&
    typeof OffscreenCanvas !== 'undefined' &&
    typeof HTMLCanvasElement !== 'undefined' &&
    typeof HTMLCanvasElement.prototype?.transferControlToOffscreen === 'function' &&
    !WORKER_INCOMPATIBLE_SOURCE.test(scriptCode) &&
    !WORKER_ACTION_BUTTON_SOURCE.test(scriptCode) &&
    getCompiledModuleCode(scriptCode),
  );
}

/** Drop a worker record, kill its thread and remove its canvas. */
function disposeWorkerRecord(mountKey, record) {
  try {
    record.host?.terminate();
  } catch {
    // already gone
  }
  try {
    record.canvas?.remove?.();
  } catch {
    // already detached
  }
  if (mountedInstances.get(mountKey) === record) mountedInstances.delete(mountKey);
}

/**
 * Start a canvas script in a worker. Returns true when the worker path was
 * started (frames are driven once it reports ready), false when this script
 * must use the main thread.
 */
function mountScriptInWorker(mountKey, {
  entityId,
  scriptId,
  scriptName,
  scriptCode,
  container,
  canvasWidth,
  canvasHeight,
  mountArgs,
}) {
  if (!canRunScriptInWorker(scriptCode)) return false;
  if (workerFallbackCodes.get(mountKey) === scriptCode) return false;

  let canvasEl;
  try {
    canvasEl = document.createElement('canvas');
  } catch {
    return false;
  }
  canvasEl.width = Math.max(1, Math.round(canvasWidth || 1));
  canvasEl.height = Math.max(1, Math.round(canvasHeight || 1));
  canvasEl.style.cssText = 'display:block;width:100%;height:100%;';
  container.appendChild(canvasEl);

  let offscreen;
  try {
    offscreen = canvasEl.transferControlToOffscreen();
  } catch (err) {
    canvasEl.remove();
    workerFallbackCodes.set(mountKey, scriptCode);
    console.warn('[canvasRunner] OffscreenCanvas transfer failed; using the main thread:', err);
    return false;
  }

  const host = new ScriptWorkerHost({
    scriptCode: getCompiledModuleCode(scriptCode),
    scriptName,
    timeoutMs: 1000,
    // e.g. an SVG, which only the main thread can decode.
    onUnsupported: (reason) => handleWorkerCallFailure(mountKey, record, new Error(reason)),
  });
  const record = {
    mode: 'worker',
    pending: true,
    workerFailed: false,
    host,
    canvas: canvasEl,
    container,
    entityId,
    scriptId,
    scriptName,
    scriptCode,
    lastLocalTime: null,
    lastParams: null,
  };
  mountedInstances.set(mountKey, record);

  (async () => {
    try {
      await host.initScript();
      await host.attachOffscreenCanvas(offscreen);
      await host.mount(mountArgs);
      record.pending = false;
      drawLatestFrame(mountKey, record);
    } catch (err) {
      record.pending = false;
      record.workerFailed = true;
      workerFallbackCodes.set(mountKey, scriptCode);
      const wasLive = mountedInstances.get(mountKey) === record;
      disposeWorkerRecord(mountKey, record);
      if (err instanceof ScriptHangError) {
        // Never re-run a frozen script on the main thread: that is exactly the
        // freeze the worker exists to prevent. Disable it until the code changes.
        failedConstructors.set(mountKey, scriptCode);
        markScriptHang(scriptCode, scriptName, host.timeoutMs);
      } else {
        console.warn(
          `[canvasRunner] Worker execution failed for "${scriptName || 'script'}"; using the main thread:`,
          err,
        );
        if (wasLive) redrawOnMainThread(record);
      }
    }
  })();

  return true;
}

// Frames asked for while a Worker was starting (or that it could not draw) are
// drawn as soon as something can: while paused, no later frame would do it and
// the clip stayed blank.
function drawLatestFrame(mountKey, record) {
  if (mountedInstances.get(mountKey) === record && record.lastParams) updateCanvasComponent(record.lastParams);
}

function redrawOnMainThread(record) {
  if (!record.lastParams) return;
  updateCanvasComponent(record.lastParams);
  notifyLateRedraw();
}

/** Handle a failed seek/update: fall back to the main thread, or disable a hang. */
function handleWorkerCallFailure(mountKey, record, err) {
  if (record.workerFailed) return;
  record.workerFailed = true;
  workerFallbackCodes.set(mountKey, record.scriptCode);
  const wasLive = mountedInstances.get(mountKey) === record;
  disposeWorkerRecord(mountKey, record);
  if (err instanceof ScriptHangError) {
    failedConstructors.set(mountKey, record.scriptCode);
    markScriptHang(record.scriptCode, record.scriptName, record.host?.timeoutMs);
  } else {
    console.warn(
      `[canvasRunner] Worker call failed for "${record.scriptName || 'script'}"; using the main thread:`,
      err,
    );
    if (wasLive) redrawOnMainThread(record);
  }
}

/**
 * The live instance of a mounted canvas script, or null when it is not
 * mounted (entity off screen, script not attached, wrong script id).
 *
 * Exists for script *actions* — an inspector button declared with
 * `{ type: 'button', action: 'bake' }` should call the running instance when
 * there is one, since that is the object that owns the state the button is
 * meant to act on (see engine/scriptActions.js).
 */
export function getMountedCanvasInstance(entityId, scriptId = '') {
  return mountedInstances.get(mountKeyFor(entityId, scriptId))?.instance ?? null;
}
 
/**
 * Resolves the effective canvas size for a script call: a script's own
 * declared+resolved `canvasWidth`/`canvasHeight` prop wins (if present and
 * a positive number), otherwise falls back to the project-default value
 * passed in by the caller.
 */
function resolveCanvasSize(props, defaultWidth, defaultHeight) {
  const w = Number(props?.canvasWidth);
  const h = Number(props?.canvasHeight);
  return {
    canvasWidth: Number.isFinite(w) && w > 0 ? w : defaultWidth,
    canvasHeight: Number.isFinite(h) && h > 0 ? h : defaultHeight,
  };
}
 
/**
 * Mounts (if needed) and updates a CanvasRenderer component for one frame.
 * Call this every render tick for every active canvas-kind script;
 * call `unmountCanvasComponent(entityId, scriptId)` when the entity becomes
 * inactive or is removed.
 *
 * `canvasWidth`/`canvasHeight` should be the project's current output
 * resolution (e.g. `resolution.width`/`resolution.height` from
 * App.jsx/EntityRenderer) — used as the default a script receives unless
 * it overrides via its own `static props`. See file header for details.
 */
export function updateCanvasComponent({
  entityId,
  scriptId = '',
  scriptName = '',
  scriptCode,
  container,
  localTime = 0,
  frame = 0,
  fps = 30,
  props = {},
  canvasWidth = 0,
  canvasHeight = 0,
  duration = 5,
  startTime = 0,
  allEntities = [],
  allAssets = [],
  tracks = [],
  // The clip's Cues (engine/cues.js), read by the script as `cue('name')`.
  cues = null,
  // Canvas holding everything below this clip, for draw.footage / draw.shader
  // (only needed when scriptUsesFootage(scriptCode)).
  footage = null,
  // Live preview opts in (useCanvasScriptDriver.js). Export keeps the pooled
  // main-thread renderer because it rasterizes the container's canvas itself.
  allowWorker = false,
  // Export turns this off: it draws each frame once, and the copies would push
  // the preview's own frames out of the cache.
  cacheFrames = true,
}) {
  if (!scriptCode || !container) return;

  const params = arguments[0];
  const mountKey = mountKeyFor(entityId, scriptId);
  let mounted = mountedInstances.get(mountKey);

  const compiled = compileScriptModule(scriptCode, scriptName);
  if (!compiled) return; // compile error already recorded in scriptRunner's lastErrorCache

  // Do not retry a constructor that already threw for this exact code — see
  // failedConstructors above. Editing the script produces a new code string and
  // therefore a fresh attempt.
  if (failedConstructors.get(mountKey) === scriptCode) return;

  const needsRemount = !mounted || mounted.scriptCode !== scriptCode;


  // Container re-attachment: if the DOM container changed (e.g. React reconciliation,
  // Dockview panel layout change or remount) while the script code is identical, do NOT
  // tear down the script instance. Preserve all state, WebGL context, geometries, and
  // in-flight async loading (such as FontLoader or textures).
  if (mounted && mounted.container !== container) {
    const prevContainer = mounted.container;
    mounted.prevContainer = prevContainer;
    mounted.container = container;

    // Reparent any canvas or DOM nodes from the old container to the new one
    if (prevContainer && prevContainer !== container) {
      while (prevContainer.firstChild) {
        container.appendChild(prevContainer.firstChild);
      }
    }

    if (mounted.instance && typeof mounted.instance === 'object' && 'container' in mounted.instance) {
      mounted.instance.container = container;
    }

    safeCall(mounted.instance, 'onContainerReattach', { container, prevContainer }, scriptName, scriptCode);
  }
 
 
  const schema = extractScriptProps(scriptCode);
  const effProps = resolveScriptProps(props, schema, allEntities, allAssets);
 
  const { canvasWidth: effWidth, canvasHeight: effHeight } = resolveCanvasSize(effProps, canvasWidth, canvasHeight);
 
  // Clip timing metadata for animation convenience
  const effDuration = Number.isFinite(duration) && duration > 0 ? duration : 5;
  const effStartTime = Number.isFinite(startTime) ? startTime : 0;
  const effEndTime = effStartTime + effDuration;
  const effectiveFps = fps || 30;
  const totalFrames = Math.max(1, Math.round(effDuration * effectiveFps));
  const progress = effDuration > 0 ? Math.max(0, Math.min(1, localTime / effDuration)) : 0;
  const timeLeft = Math.max(0, effDuration - localTime);
 
  const timingArgs = {
    duration: effDuration,
    totalFrames,
    progress,
    startTime: effStartTime,
    endTime: effEndTime,
    timeLeft,
    timelineTime: effStartTime + localTime,
  };
  const usesWorker = allowWorker && canRunScriptInWorker(scriptCode);
  const workerProps = usesWorker || mounted?.mode === 'worker' ? packWorkerProps(effProps)?.value : null;
 
  /** Give the script's draw calls this frame's footage and shader time. */
  function prepareHost(record) {
    if (!record.host) return;
    record.lastParams = params;
    record.host.footage = footage;
    record.host.shader = (options) => renderScriptShader({ ...options, time: localTime });
    if (record.instance && typeof record.instance === 'object') record.instance.__host = record.host;
  }
  const helperArgs = (record) => ({
    cue: makeCueReader(cues, localTime),
    audio: makeAudioReader({
      entities: allEntities, tracks, mediaAssets: allAssets, time: effStartTime + localTime, host: record.host,
    }),
  });

  if (needsRemount) {
    // Prefer the Worker for scripts that do not need the live DOM. Any previous
    // instance is torn down first so only one canvas is ever in the container.
    if (usesWorker && workerProps) {
      globalFrameCache.invalidateEntity(entityId);
      if (mounted) {
        if (mounted.mode === 'worker') {
          disposeWorkerRecord(mountKey, mounted);
        } else {
          safeCall(mounted.instance, 'onUnmount', { container: mounted.container }, mounted.scriptName, mounted.scriptCode);
          mounted.controller?.abort();
          removeInstanceDom(mounted.instance, mounted.container);
          mountedInstances.delete(mountKey);
        }
        mounted = undefined;
      }
      const started = mountScriptInWorker(mountKey, {
        entityId,
        scriptId,
        scriptName,
        scriptCode,
        container,
        canvasWidth: effWidth,
        canvasHeight: effHeight,
        mountArgs: {
          props: workerProps,
          cues,
          canvasWidth: effWidth,
          canvasHeight: effHeight,
          aspect: effHeight > 0 ? effWidth / effHeight : 1,
          ...timingArgs,
        },
      });
      if (started) {
        mountedInstances.get(mountKey).lastParams = params;
        return;
      }
    }

    globalFrameCache.invalidateEntity(entityId);
    if (mounted) {
      safeCall(mounted.instance, 'onUnmount', { container: mounted.container }, mounted.scriptName, mounted.scriptCode);
      // Tearing the old instance down means ALL of it, not just onUnmount:
      //   - its AbortController is aborted here, or async onMount work (a fetch,
      //     a FontLoader) keeps running against a dead instance;
      //   - its DOM (a <canvas>, a renderer.domElement, anything else it
      //     appended) is removed, or the new instance puts a second canvas next
      //     to the old one and every edit leaks another canvas + WebGL context.
      mounted.controller?.abort();
      removeInstanceDom(mounted.instance, mounted.container);
    }

    let instance = null;
    try {
      if (typeof compiled === 'function' && compiled.prototype) {
        instance = new compiled();
      } else if (typeof compiled === 'object') {
        instance = compiled;
      }
    } catch (err) {
      // Remember the failure (so it is not retried every frame) and drop the
      // record — there is no instance left to call onUpdate on.
      failedConstructors.set(mountKey, scriptCode);
      mountedInstances.delete(mountKey);
      pushRuntimeError(
        formatRuntimeError(err, 'error in constructor', scriptName),
        scriptName || 'script',
      );
      return;
    }
    failedConstructors.delete(mountKey);

    mounted = {
      instance,
      scriptCode,
      scriptName,
      // Stored so pruneCanvasComponents can unmount by id instead of splitting
      // the "entityId::scriptId" key back apart.
      entityId,
      scriptId,
      container,
      prevContainer: null,
      lastLocalTime: null,
      controller: new AbortController(),
      mountFailed: false,
      host: null,
      lastParams: null,
    };
    mountedInstances.set(mountKey, mounted);
    const record = mounted;
    // The preview draws the script again once its images / sounds have landed.
    // Export pools wait instead (settleCanvasComponent), so they skip this.
    record.host = createScriptHost({
      onReady: () => {
        if (String(entityId).startsWith(SCRIPT_MOUNT_NAMESPACE_PREFIX)) return;
        if (mountedInstances.get(mountKey) === record && record.lastParams) {
          updateCanvasComponent(record.lastParams);
          notifyLateRedraw();
        }
      },
    });

    // Expose size and aspect directly on the instance so user scripts can access
    // this.canvasWidth / this.canvasHeight / this.aspect without manual boilerplate
    if (instance && typeof instance === 'object') {
      instance.canvasWidth = effWidth;
      instance.canvasHeight = effHeight;
      instance.aspect = effHeight > 0 ? effWidth / effHeight : 1;
    }
    prepareHost(mounted);

    const onMountThrew = safeCall(instance, 'onMount', {
      container,
      signal: mounted.controller.signal,
      props: effProps,
      canvasWidth: effWidth,
      canvasHeight: effHeight,
      aspect: effHeight > 0 ? effWidth / effHeight : 1,
      draw: instance?.draw || null,
      tween: Tween,
      Tween,
      ...timingArgs,
      ...helperArgs(mounted),
    }, scriptName, scriptCode, (result) => {
      // An async onMount counts as loading until it settles.
      if (typeof result?.then !== 'function') return;
      const { signal } = mounted.controller;
      mounted.host.track(result.then(() => {}, (err) => {
        if (!signal.aborted) {
          pushRuntimeError(formatRuntimeError(err, 'error in onMount()', scriptName), scriptName || 'script');
        }
      }));
    });

    if (onMountThrew) {
      // Without a successful onMount the instance has no usable state: calling
      // onUpdate/onSeek on it every frame would throw (and flood the Console)
      // 60 times a second. Pause it until the code is edited.
      mounted.mountFailed = true;
      pushRuntimeError('onMount failed — script paused until you edit it', scriptName || 'script');
    }
  }

 
  // Scrub/seek detection. onMount only fires once per (scriptCode,
  // container) pair (see mount/remount logic above), which is correct for
  // "container/scriptCode changed" but leaves no natural reset point for a
  // script that accumulates state across onUpdate calls (particle trails,
  // counters, anything that isn't a pure function of `time`) when the user
  // drags the playhead backward, or jumps it forward past where a normal
  // playback tick would land. A normal forward-playback tick advances
  // roughly one frame at a time; anything bigger than ~2 frames' worth, in
  // either direction, is treated as a scrub rather than playback. When
  // that happens we call an optional `onSeek({ container, time, frame,
  // fps, props })` hook *before* onUpdate, so a script can reset its own
  // internal state if it wants to. This is additive: scripts that don't
  // define onSeek behave exactly as before.
  const frameDuration = 1 / (fps || 30);
  const scrubThreshold = frameDuration * 2;
  const isScrub =
    mounted.lastLocalTime !== null && Math.abs(localTime - mounted.lastLocalTime) > scrubThreshold;
 
  const seekArgs = {
    container,
    time: localTime,
    frame,
    fps,
    props: effProps,
    canvasWidth: effWidth,
    canvasHeight: effHeight,
    tween: Tween,
    Tween,
    ...timingArgs,
    ...(mounted?.host && mounted.mode !== 'worker' ? helperArgs(mounted) : null),
  };
  // Worker-mode instances are driven entirely by messages. The host watchdog
  // turns an infinite loop into a ScriptHangError rather than a frozen editor.
  if (mounted?.mode === 'worker') {
    mounted.lastParams = params;
    if (mounted.pending) return;
    const record = mounted;
    const payload = {
      time: localTime,
      frame,
      fps,
      props: workerProps,
      cues,
      canvasWidth: effWidth,
      canvasHeight: effHeight,
      aspect: effHeight > 0 ? effWidth / effHeight : 1,
      ...timingArgs,
    };
    const scrub =
      record.lastLocalTime !== null &&
      Math.abs(localTime - record.lastLocalTime) > scrubThreshold;
    if (scrub) {
      record.host.seek(payload).catch((err) => handleWorkerCallFailure(mountKey, record, err));
    }
    record.host.update(payload).then(notifyLateRedraw, (err) => handleWorkerCallFailure(mountKey, record, err));
    record.lastLocalTime = localTime;
    return;
  }

  prepareHost(mounted);

  if (isScrub && !mounted.mountFailed) {
    safeCall(mounted.instance, 'onSeek', seekArgs, scriptName, scriptCode);
    mounted.cacheSkipped = false;
  }
 
  mounted.lastLocalTime = localTime;

  // If the script created a canvas or WebGLRenderer domElement after onMount (e.g. inside an
  // async callback like FontLoader), ensure it is attached to the active container if not already.
  const canvasEl = mounted.instance?.renderer?.domElement || mounted.instance?.canvas;
  if (canvasEl && canvasEl.parentNode !== container) {
    container.appendChild(canvasEl);
  } else if (mounted.prevContainer && mounted.prevContainer !== container && mounted.prevContainer.firstChild) {
    while (mounted.prevContainer.firstChild) {
      container.appendChild(mounted.prevContainer.firstChild);
    }
  }

  // Keep size updated directly on instance
  if (mounted.instance && typeof mounted.instance === 'object') {
    mounted.instance.canvasWidth = effWidth;
    mounted.instance.canvasHeight = effHeight;
    mounted.instance.aspect = effHeight > 0 ? effWidth / effHeight : 1;

    if (mounted.instance.ctx) {
      if (typeof mounted.instance._ensureDraw === 'function') {
        mounted.instance._ensureDraw();
      } else if (mounted.instance.draw && typeof mounted.instance.draw._sync === 'function') {
        mounted.instance.draw._sync(mounted.instance.ctx, effWidth, effHeight);
      } else if (!mounted.instance.draw && typeof DrawContext === 'function') {
        mounted.instance.draw = new DrawContext(mounted.instance.ctx, {
          width: effWidth,
          height: effHeight,
          component: mounted.instance,
        });
      }
    }

    // Automatic resize helper for Three.js WebGLRenderer & Camera if present
    const inst = mounted.instance;
    if (inst.autoResize !== false && inst.renderer && typeof inst.renderer.setSize === 'function') {
      const dom = inst.renderer.domElement;
      if (dom && (dom.width !== effWidth || dom.height !== effHeight)) {
        inst.renderer.setSize(effWidth, effHeight, false);
        if (inst.camera && inst.camera.isPerspectiveCamera) {
          inst.camera.aspect = effWidth / effHeight;
          inst.camera.updateProjectionMatrix();
        }
      }
    }
  }

  // RAM Preview Frame Cache: Check if this exact frame has already been rendered.
  // Applies to 2D Canvas components with an active 2D rendering context.
  const has2dCtx = !!mounted.instance?.ctx && !!mounted.instance?.canvas;
  // The cache key hashes the RAW props (stable object identity, hash is
  // remembered per object) instead of re-serialising the freshly resolved copy
  // every frame. Anything the resolution step could change (entity / asset
  // references) is folded in through the identity of the entity and asset
  // lists, so editing a referenced entity still invalidates the frame.
  const usesAudio = AUDIO_SOURCE.test(scriptCode);
  const refStamp = (schemaHasReferences(schema) || usesAudio
    ? `:r${identityStamp(allEntities)}.${identityStamp(allAssets)}${usesAudio ? `.${identityStamp(tracks)}` : ''}`
    : '') + (cues?.length ? `:c${cueStamp(cues)}` : '');
  // A frame made from footage depends on whatever the video element shows, so
  // it is never cached.
  const cacheKey = cacheFrames && has2dCtx && !scriptUsesFootage(scriptCode)
    ? globalFrameCache.generateKey(entityId, scriptId, scriptCode, props, frame, effWidth, effHeight, `${effDuration}:${effStartTime}${refStamp}`)
    : null;

  if (has2dCtx && cacheKey) {
    const cached = globalFrameCache.get(cacheKey);
    if (cached && globalFrameCache.blit(mounted.instance.ctx, cached)) {
      // Cache HIT: blitted in microseconds, completely skipping script execution.
      // onUpdate did NOT run, so a script that accumulates state is now behind;
      // remember that so the next real render gives it an onSeek reset first.
      mounted.cacheSkipped = true;
      return;
    }
  }

  if (mounted.cacheSkipped && !mounted.mountFailed) {
    mounted.cacheSkipped = false;
    safeCall(mounted.instance, 'onSeek', seekArgs, scriptName, scriptCode);
  }

  if (!mounted.mountFailed) {
    const draw = mounted.instance?.draw || null;
    const threw = safeCall(mounted.instance, 'onUpdate', {
      container,
      time: localTime,
      frame,
      fps,
      props: effProps,
      canvasWidth: effWidth,
      canvasHeight: effHeight,
      aspect: effHeight > 0 ? effWidth / effHeight : 1,
      draw,
      tween: Tween,
      Tween,
      ...timingArgs,
      ...helperArgs(mounted),
    }, scriptName, scriptCode);

    // If render succeeded, store snapshot in RAM preview cache
    // (not while something is loading: that frame is incomplete).
    if (!threw && has2dCtx && cacheKey && mounted.instance?.canvas && !mounted.host.isPending) {
      globalFrameCache.set(entityId, cacheKey, mounted.instance.canvas, effWidth, effHeight);
    }
  }
}

 
/** Longest an export waits for one script's images / sounds / async onMount. */
const SETTLE_TIMEOUT_MS = 15_000;

/**
 * updateCanvasComponent for a still or an exported frame: when the script is
 * still loading something, wait for it and draw again, so the first frame of a
 * clip is complete. Something that never finishes is waited for once.
 */
export async function settleCanvasComponent(params) {
  updateCanvasComponent(params);
  const mountKey = mountKeyFor(params.entityId, params.scriptId);
  for (let pass = 0; pass < 4; pass += 1) {
    const host = mountedInstances.get(mountKey)?.host;
    if (!host?.isPending) return;
    let timer;
    const done = await Promise.race([
      host.whenSettled().then(() => true),
      new Promise((resolve) => { timer = setTimeout(() => resolve(false), SETTLE_TIMEOUT_MS); }),
    ]);
    clearTimeout(timer);
    if (!done) {
      console.warn(`[canvasRunner] "${params.scriptName || 'script'}" was still loading after ${SETTLE_TIMEOUT_MS / 1000}s; its frames may be incomplete.`);
      host.abandon();
    }
    updateCanvasComponent(params);
  }
}

const lateRedrawListeners = new Set();
function notifyLateRedraw() {
  for (const listener of lateRedrawListeners) listener();
}

/**
 * Called when a preview script changed its canvas after the frame that asked
 * for it (its images landed, or its Worker finished), so whoever read that
 * canvas can read it again. Returns an unsubscribe function.
 */
export function onLateScriptRedraw(listener) {
  lateRedrawListeners.add(listener);
  return () => lateRedrawListeners.delete(listener);
}

/**
 * What a script currently shows in the live preview: { canvas, fills } or null.
 * `fills`: the canvas is stretched over the whole frame.
 */
export function getLiveScriptCanvas(entityId, scriptId = '') {
  const record = mountedInstances.get(mountKeyFor(entityId, scriptId));
  if (!record || record.container?.childElementCount !== 1) return null;
  if (record.mode === 'worker') return record.pending ? null : { canvas: record.canvas, fills: true };
  const canvas = record.instance?.canvas;
  return canvas && canvas === record.container.firstElementChild ? { canvas, fills: false } : null;
}

export function unmountCanvasComponent(entityId, scriptId = '') {
  const mountKey = mountKeyFor(entityId, scriptId);
  const mounted = mountedInstances.get(mountKey);
  // A failed constructor leaves no instance, only a remembered failure; clear
  // it here so the entity can mount cleanly if it comes back.
  failedConstructors.delete(mountKey);
  if (!mounted) return;
  if (mounted.mode === 'worker') {
    const record = mounted;
    // Ask the worker to run onUnmount, then release it even if it never answers.
    Promise.resolve(record.host?.unmount?.()).finally(() => disposeWorkerRecord(mountKey, record));
    mountedInstances.delete(mountKey);
    failedConstructors.delete(mountKey);
    return;
  }
  mounted.controller?.abort();
  mounted.host?.dispose();
  safeCall(mounted.instance, 'onUnmount', { container: mounted.container }, mounted.scriptName, mounted.scriptCode);
  // onUnmount has run (it may still want to read the DOM), now clear out what
  // the instance left in the container and release its GPU resources.
  removeInstanceDom(mounted.instance, mounted.container);
  mountedInstances.delete(mountKey);
  failedConstructors.delete(mountKey);
}
 
/**
 * Unmount every tracked instance whose mount key is not in the given set
 * of still-active keys (`entityId::scriptId` strings — pass the exact keys
 * the active instances were updated with).
 */
export function pruneCanvasComponents(activeMountKeys) {
  const activeSet = new Set(activeMountKeys);
  for (const [mountKey, mounted] of mountedInstances) {
    // Instances mounted by an export or a bridge frame (namespaced ids, see
    // createCanvasContainerPool) belong to that pool, which releases them.
    if (String(mounted.entityId || '').startsWith(SCRIPT_MOUNT_NAMESPACE_PREFIX)) continue;
    if (!activeSet.has(mountKey)) {
      // The record carries its own ids, so nothing has to be reconstructed by
      // splitting the key back apart.
      unmountCanvasComponent(mounted.entityId, mounted.scriptId);
    }
  }
}
 
function nowMs() {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}
 
/**
 * Remove the DOM an instance left behind in its container, and dispose the
 * renderer it exposed.
 *
 * The container is a plain per-script <div> owned by EntityRenderer and is
 * treated as script-owned throughout this file (container re-attachment moves
 * every child from the old container to the new one), so removing all of its
 * remaining children is exactly "remove what this instance appended".
 */
function removeInstanceDom(instance, container) {
  if (instance && typeof instance === 'object') {
    try {
      instance.renderer?.dispose?.();
    } catch {
      // A throwing dispose() must not abort the rest of the teardown.
    }
    try {
      // dispose() alone leaves the WebGL context alive until GC; after enough
      // remounts the browser's context limit is hit and canvases go blank.
      instance.renderer?.forceContextLoss?.();
    } catch {
      // best effort
    }
  }
  if (!container) return;
  while (container.firstChild) {
    container.removeChild(container.firstChild);
  }
}

/**
 * Call one script hook. Returns true when the hook THREW, false otherwise
 * (including "the script does not implement it"), so callers can react to a
 * failed onMount.
 */
function safeCall(instance, methodName, args, scriptName, scriptCode, onResult = null) {
  const fn = instance?.[methodName];
  if (typeof fn !== 'function') return false;
  // A script disabled for a runaway callback (an infinite or very heavy
  // loop) is skipped from then on. onUnmount is exempt so teardown always
  // runs and nothing is leaked. JS cannot interrupt the loop itself; this
  // catches it after the call returns and stops the freeze recurring.
  if (methodName !== 'onUnmount' && isScriptDisabled(scriptCode)) return false;
  try {
    const t0 = nowMs();
    withScriptConsole(scriptName || 'script', () => {
      const result = fn.call(instance, args);
      onResult?.(result);
    });
    const elapsed = nowMs() - t0;
    // Budgets come from scriptRunner.js so onMount (one-time setup) is allowed
    // to take far longer than onUpdate/onSeek/onStart (per-frame work).
    if (methodName !== 'onUnmount' && elapsed > getCallBudgetMs(methodName)) {
      markScriptSlow(scriptCode, scriptName, elapsed, methodName);
    }
    return false;
  } catch (err) {
    pushRuntimeError(
      formatRuntimeError(err, `error in ${methodName}()`, scriptName),
      scriptName || 'script',
    );
    return true;
  }
}

 
export { getScriptError };