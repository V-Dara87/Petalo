/**
 * scriptSave.js — the one place that knows how a Script is saved and compiled.
 *
 * The Script Editor (modal today, dock tab later) calls `saveAndCompile` and
 * reports its outcome. No DOM and no engine imports: the compile-cache readers
 * are passed in (`deps`), so this stays pure and testable.
 *
 * Flow: the host writes the file first and compiles afterwards. As soon as the
 * write is done the editor must treat the text as saved (even when the compile
 * fails), so `onWritten` fires between the two steps.
 */

const POLL_TIMEOUT_MS = 2000;
const POLL_STEP_MS = 50;

/**
 * Turn whatever the host returned into a definite pass/fail.
 * `result` is the precompile result `{ ok, error }`; when a host returns
 * nothing, poll the compile caches (up to ~2s) so the status is still real.
 *
 * @param {{ok?: boolean, error?: string}|undefined} result
 * @param {string} code
 * @param {{getScriptError: (code: string) => string|null,
 *          isScriptBundlePending: (code: string) => boolean,
 *          sleep?: (ms: number) => Promise<void>,
 *          now?: () => number}} deps
 * @returns {Promise<{ok: true}|{error: string}>}
 */
export async function settleCompile(result, code, deps) {
  const { getScriptError, isScriptBundlePending } = deps;
  const sleep = deps.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const now = deps.now || Date.now;

  if (result && typeof result.ok === 'boolean') {
    if (result.ok) {
      const err = getScriptError(code);
      return err ? { error: err } : { ok: true };
    }
    return { error: result.error || getScriptError(code) || 'Compilation failed.' };
  }

  const deadline = now() + POLL_TIMEOUT_MS;
  while (now() < deadline) {
    const err = getScriptError(code);
    if (err) return { error: err };
    if (!isScriptBundlePending(code)) return { ok: true };
    await sleep(POLL_STEP_MS);
  }
  const lastErr = getScriptError(code);
  return lastErr ? { error: lastErr } : { ok: true };
}

/**
 * Write the Script, then compile it.
 *
 * @param {object} args
 * @param {string} args.scriptId
 * @param {string} args.name
 * @param {string} args.code
 * @param {(id: string, updates: {name: string, code: string}) => Promise<any>} args.onSaveScript
 * @param {() => void} [args.onWritten]  called once the file is on disk, before the compile outcome
 * @param {object} args.deps             see settleCompile
 * @returns {Promise<{written: false, error: string}
 *                  |{written: true, outcome: {ok: true}|{error: string}}>}
 */
export async function saveAndCompile({ scriptId, name, code, onSaveScript, onWritten, deps }) {
  let result;
  try {
    result = await onSaveScript(scriptId, { name, code });
  } catch (err) {
    // The write itself failed: the working copy is still unsaved.
    return { written: false, error: err?.message || String(err) };
  }
  if (onWritten) onWritten();
  const outcome = await settleCompile(result, code, deps);
  return { written: true, outcome };
}