/**
 * scriptLanguageClient.js — the editor's side of the TypeScript worker
 * (engine/scriptLanguageWorker.js).
 *
 * One worker is shared by every Script Editor. It starts on first use
 * (`warmUp`). While it loads, requests answer `null` straight away, so typing is
 * never held up; once it says 'ready', answers come back normally. If the
 * worker cannot start, every request stays `null` and the editor works as
 * before, just without completion and hover.
 */

let worker = null;
let ready = false;
let failed = false;
let nextId = 1;
const pending = new Map();

function start() {
  if (worker || failed) return;
  if (typeof Worker === 'undefined') {
    failed = true;
    return;
  }
  try {
    worker = new Worker(new URL('../../engine/scriptLanguageWorker.js', import.meta.url), {
      type: 'module',
      name: 'blahblah-script-language',
    });
  } catch {
    failed = true;
    return;
  }
  worker.onmessage = (event) => {
    const msg = event.data;
    if (msg.type === 'ready') {
      ready = true;
    } else if (msg.type === 'failed') {
      failed = true;
      worker?.terminate();
      worker = null;
      for (const resolve of pending.values()) resolve(null);
      pending.clear();
    } else if (msg.id !== undefined) {
      const resolve = pending.get(msg.id);
      if (resolve) {
        pending.delete(msg.id);
        resolve(msg.result ?? null);
      }
    }
  };
  worker.onerror = () => {
    failed = true;
    for (const resolve of pending.values()) resolve(null);
    pending.clear();
  };
}

/** Start loading the language service in the background. */
export function warmUp() {
  start();
}

function request(type, code, pos) {
  start();
  if (!worker || !ready) return Promise.resolve(null);
  return new Promise((resolve) => {
    const id = nextId;
    nextId += 1;
    pending.set(id, resolve);
    worker.postMessage({ id, type, code, pos });
  });
}

/** TypeScript completion info at `pos`, or null (also while the worker loads). */
export function requestCompletions(code, pos) {
  return request('completions', code, pos);
}

/** TypeScript quick info at `pos`, or null. */
export function requestHover(code, pos) {
  return request('hover', code, pos);
}