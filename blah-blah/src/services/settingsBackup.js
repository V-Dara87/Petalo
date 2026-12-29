/**
 * A copy of the app's settings (every `blahblah…` key of localStorage: panel
 * layout, theme, shortcuts, recent projects, …) as files, put back when the
 * webview's storage turns up empty. See backupFolder.js for why.
 *
 *   settings.json               the latest copy
 *   settings-2026-12-29.json    the last copy of an earlier day, a week of them
 */
const LATEST = 'settings.json';
const DAILY = /^settings-\d{4}-\d\d-\d\d\.json$/;
const KEEP_DAYS = 7;
const CHECK_MS = 10_000;

// The Library has its own backup; it can be large.
const isSetting = (key) => key.startsWith('blahblah') && key !== 'blahblah.sharedLibrary.v1';

/** @returns {Record<string, string>} in a stable order */
export function readSettings(storage) {
  const keys = Array.from({ length: storage.length }, (_, i) => storage.key(i)).filter(isSetting).sort();
  return Object.fromEntries(keys.map((key) => [key, storage.getItem(key)]));
}

const isLost = (storage) => Object.keys(readSettings(storage)).length === 0;

function parseCopy(text) {
  try {
    const copy = JSON.parse(text);
    return copy && typeof copy.values === 'object' && Object.keys(copy.values).length > 0 ? copy : null;
  } catch {
    return null;
  }
}

/**
 * Put the newest usable copy back if there are no settings at all. Has to
 * finish before the app reads its settings (main.jsx).
 * @param {() => Promise<object|null>} openFolder  only called when needed
 * @returns {Promise<boolean>} whether settings were restored
 */
export async function restoreLostSettings(storage, openFolder) {
  if (!isLost(storage)) return false;
  const folder = await openFolder();
  if (!folder) return false;
  const daily = (await folder.list()).filter((name) => DAILY.test(name)).sort().reverse();
  for (const name of [LATEST, ...daily]) {
    const copy = parseCopy(await folder.readText(name));
    if (!copy) continue;
    for (const [key, value] of Object.entries(copy.values)) {
      if (isSetting(key) && typeof value === 'string') storage.setItem(key, value);
    }
    return true;
  }
  return false;
}

/** Local calendar day, "2026-12-29". */
function dayOf(time) {
  const d = new Date(time);
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
}

/** Save a copy if anything changed since `previous`. Returns the saved state. */
export async function backUpSettings(storage, folder, previous = null, now = Date.now()) {
  if (isLost(storage)) return previous; // never replace a copy with nothing
  const values = readSettings(storage);
  const text = JSON.stringify(values);
  if (text === previous) return previous;
  const old = parseCopy(await folder.readText(LATEST));
  if (old && JSON.stringify(old.values) === text) return text;
  if (old?.savedAt && dayOf(old.savedAt) !== dayOf(now)) {
    await folder.writeText(`settings-${dayOf(old.savedAt)}.json`, JSON.stringify(old));
    const daily = (await folder.list()).filter((name) => DAILY.test(name)).sort();
    for (const name of daily.slice(0, -KEEP_DAYS)) await folder.remove(name);
  }
  await folder.writeText(LATEST, JSON.stringify({ savedAt: now, values }));
  return text;
}

/** Keep the copy up to date while the app runs. Returns a stop function. */
export function startSettingsBackup(storage, openFolder) {
  let saved = null;
  let isBusy = false;
  const check = async () => {
    if (isBusy) return;
    isBusy = true;
    try {
      const folder = await openFolder();
      if (folder) saved = await backUpSettings(storage, folder, saved);
    } catch (err) {
      console.warn('Could not back up the settings:', err);
    } finally {
      isBusy = false;
    }
  };
  const timer = setInterval(check, CHECK_MS);
  window.addEventListener('blur', check);
  check();
  return () => {
    clearInterval(timer);
    window.removeEventListener('blur', check);
  };
}
