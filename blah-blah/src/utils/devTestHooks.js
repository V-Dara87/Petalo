/**
 * Dev-only hooks for the E2E and perf tools (perf/e2e).
 *
 * In a dev build (`vite` dev server, i.e. `npm run tauri:dev` or the debug
 * app.exe the E2E runner launches) components register small read-only
 * helpers on `window.__PETALO_TEST__`, so a test can ask "what is selected?"
 * or "where on screen is this clip?" instead of guessing from pixels.
 *
 * In a production build `import.meta.env.DEV` is false, every call is a no-op
 * and nothing is exposed (unless the perf runner built it with
 * VITE_PERF_HOOKS=1 to measure production performance).
 */
const isDev = (() => {
  try {
    // VITE_PERF_HOOKS=1 is set only by the perf runner's production build
    // (`npm run perf:e2e -- --prod`), so real release builds never expose this.
    return Boolean(import.meta.env?.DEV) || import.meta.env?.VITE_PERF_HOOKS === '1';
  } catch {
    return false;
  }
})();

/**
 * Expose `api` as `window.__PETALO_TEST__[name]`. Returns an unregister
 * function (suitable as a useEffect cleanup).
 */
export function registerDevTestHook(name, api) {
  if (!isDev || typeof window === 'undefined') return () => {};
  const root = (window.__PETALO_TEST__ ||= {});
  root[name] = api;
  return () => {
    if (window.__PETALO_TEST__?.[name] === api) delete window.__PETALO_TEST__[name];
  };
}
