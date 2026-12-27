/**
 * Images for scripts, loaded by the app instead of by every script.
 *
 * `draw.image(props.logo)` asks the host for a decoded image. If it is not
 * ready the call draws nothing and the image is recorded as pending; the
 * preview draws the script again when it lands, and the export waits for it
 * before it takes the frame (settleCanvasComponent in canvasRunner.js). A
 * script never has to load, decode, cache or wait.
 *
 * Works on the main thread (HTMLImageElement) and in the script Worker, where
 * `Image` does not exist (fetch + createImageBitmap). Always loaded with CORS,
 * so a canvas that draws one can still be exported.
 */

const MAX_CACHED_IMAGES = 128;
const RETRY_FAILED_MS = 3000;

const cache = new Map(); // src -> { status: 'loading'|'ready'|'failed', image, promise, failedAt }

async function decodeImage(src) {
  if (typeof Image !== 'undefined') {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.src = src;
    await img.decode();
    return img;
  }
  const res = await fetch(src);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return createImageBitmap(await res.blob());
}

function requestImage(src, load) {
  const hit = cache.get(src);
  if (hit && !(hit.status === 'failed' && Date.now() - hit.failedAt > RETRY_FAILED_MS)) {
    cache.delete(src); // refresh LRU order
    cache.set(src, hit);
    return hit;
  }
  const entry = { status: 'loading', image: null, promise: null, failedAt: 0 };
  entry.promise = load(src).then(
    (image) => { entry.image = image; entry.status = 'ready'; },
    (err) => {
      entry.status = 'failed';
      entry.failedAt = Date.now();
      console.warn(`[script] Could not load image ${src}:`, err?.message || err);
    },
  );
  cache.set(src, entry);
  while (cache.size > MAX_CACHED_IMAGES) cache.delete(cache.keys().next().value);
  return entry;
}

/** Test hook. */
export function clearScriptImageCache() {
  cache.clear();
}

/**
 * One host per mounted script. `onReady` runs once after everything that was
 * pending has landed (the caller redraws the script then).
 */
export function createScriptHost({ onReady = null, onImageFailed = null, load = decodeImage } = {}) {
  const pending = new Set();
  let disposed = false;

  const track = (promise) => {
    if (pending.has(promise)) return;
    pending.add(promise);
    promise.finally(() => {
      pending.delete(promise);
      if (pending.size === 0 && !disposed) onReady?.();
    });
  };

  return {
    /** A decoded image, or null while it loads / when it failed. */
    image(src) {
      if (!src) return null;
      const entry = requestImage(src, load);
      if (entry.status === 'loading') track(entry.promise);
      if (entry.status === 'failed') onImageFailed?.(src);
      return entry.image;
    },
    /** Count another async resource (e.g. an audio analysis) as pending. */
    track,
    get isPending() {
      return pending.size > 0;
    },
    whenSettled() {
      return Promise.all([...pending]);
    },
    /** Stop counting what is pending now (it took too long). */
    abandon() {
      pending.clear();
    },
    dispose() {
      disposed = true;
    },
    // Set per frame by the runner for scripts that use them:
    /** Canvas with everything below this clip, or null. */
    footage: null,
    /** (fragmentSource, options) => canvas. */
    shader: null,
  };
}
