/**
 * Local plugin scan cache. No scan is run at startup: the cache is read when
 * the FX picker or Settings > Audio > Plugins is opened, and refreshed only on
 * request or after it is a day old.
 *
 * A Plugin that crashed or timed out while it was probed is kept in
 * `unstable`, keyed by its lower-cased path, so the warning survives restarts
 * until the author retries that Plugin.
 */

import { readJson, writeJson } from '../utils/appStorage.js';
import { loadAudioSettings, updateAudioSettings } from './audioSettings.js';
import { scanVstPlugins } from './vstHostRunner.js';

const STORAGE_KEY = 'blahblah.vstScan.v1';
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

function pathKey(path) {
  return String(path || '').toLowerCase();
}

function normalizeUnstable(raw) {
  if (!raw || typeof raw !== 'object') return {};
  const out = {};
  for (const [key, value] of Object.entries(raw)) {
    const path = typeof value === 'string' ? value : value?.path;
    if (!path) continue;
    out[pathKey(path) || pathKey(key)] = {
      path,
      reason: String(value?.reason || 'crashed last time'),
      at: Number(value?.at) || 0,
    };
  }
  return out;
}

function normalize(cache) {
  const value = cache && typeof cache === 'object' ? cache : {};
  return {
    dirs: Array.isArray(value.dirs) ? value.dirs.filter((d) => typeof d === 'string') : [],
    plugins: Array.isArray(value.plugins) ? value.plugins : [],
    failed: Array.isArray(value.failed) ? value.failed : [],
    unstable: normalizeUnstable(value.unstable),
    scannedAt: Number(value.scannedAt) || 0,
    backendVersion: typeof value.backendVersion === 'string' ? value.backendVersion : null,
  };
}

export function loadVstScanCache() {
  return normalize(readJson(STORAGE_KEY, null));
}

export function saveVstScanCache(cache) {
  const next = normalize(cache);
  writeJson(STORAGE_KEY, next);
  return next;
}

export function getVstScanDirs() {
  return loadAudioSettings().vstScanDirs;
}

export function addVstScanDir(dir) {
  const trimmed = String(dir || '').trim();
  if (!trimmed) return getVstScanDirs();
  const dirs = [...new Set([...getVstScanDirs(), trimmed])];
  updateAudioSettings({ vstScanDirs: dirs });
  return dirs;
}

export function removeVstScanDir(dir) {
  const dirs = getVstScanDirs().filter((item) => item !== dir);
  updateAudioSettings({ vstScanDirs: dirs });
  return dirs;
}

function sameDirs(a, b) {
  const left = [...(a || [])].sort();
  const right = [...(b || [])].sort();
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

/** A failure that says the probe process died or ran out of time. */
export function isUnstableReason(reason) {
  const text = String(reason || '').toLowerCase();
  return text.includes('crashed') || text.includes('timed out');
}

/**
 * Merge one scan into the previous cache.
 *
 * Unstable marks are history: they survive later scans (a Plugin that once
 * crashed keeps its warning) and are cleared only by retrying that Plugin.
 * Crash/timeout failures add a mark.
 */
export function mergeScanIntoCache(previous, outcome, { dirs, scannedAt = Date.now(), keepDirs = false } = {}) {
  const base = normalize(previous);
  const unstable = { ...base.unstable };
  const failed = Array.isArray(outcome.failed) ? outcome.failed : [];
  const plugins = Array.isArray(outcome.plugins) ? outcome.plugins : [];

  for (const failure of failed) {
    if (!isUnstableReason(failure.reason)) continue;
    unstable[pathKey(failure.path)] = {
      path: failure.path,
      reason: String(failure.reason),
      at: Number(scannedAt) || Date.now(),
    };
  }

  return {
    dirs: keepDirs ? base.dirs : (Array.isArray(dirs) ? dirs : base.dirs),
    plugins,
    failed,
    unstable,
    scannedAt,
    backendVersion: base.backendVersion,
  };
}

export async function scanVstPluginsCached({ dirs, force = false, onProgress } = {}) {
  const scanDirs = dirs ?? getVstScanDirs();
  const cached = loadVstScanCache();
  if (
    !force &&
    cached.scannedAt > 0 &&
    Date.now() - cached.scannedAt < MAX_AGE_MS &&
    sameDirs(cached.dirs, scanDirs)
  ) {
    return cached;
  }

  const outcome = await scanVstPlugins({ dirs: scanDirs, onProgress });
  return saveVstScanCache(
    mergeScanIntoCache(cached, outcome, {
      dirs: scanDirs,
    })
  );
}

/**
 * Rescan one Plugin bundle. Clears its unstable mark when the probe succeeds
 * and puts it back when the probe crashes again.
 */
export async function retryVstPlugin(path) {
  const cached = loadVstScanCache();
  const key = pathKey(path);
  const outcome = await scanVstPlugins({ bundles: [path] });

  const keptPlugins = cached.plugins.filter((plugin) => pathKey(plugin.path) !== key);
  const keptFailed = cached.failed.filter((failure) => pathKey(failure.path) !== key);
  const unstable = { ...cached.unstable };
  const failure = (outcome.failed || []).find((item) => pathKey(item.path) === key);
  if (failure && isUnstableReason(failure.reason)) {
    unstable[key] = { path, reason: String(failure.reason), at: Date.now() };
  } else {
    delete unstable[key];
  }

  return saveVstScanCache({
    ...cached,
    plugins: [...keptPlugins, ...(outcome.plugins || [])],
    failed: [...keptFailed, ...(outcome.failed || [])],
    unstable,
    scannedAt: Date.now(),
  });
}

/** The unstable warning for a scan entry, or null. */
export function unstableWarning(cache, pluginPath) {
  return cache?.unstable?.[pathKey(pluginPath)] || null;
}

/** Effects that can become Inserts. Instruments are listed but not pickable. */
export function isEffectPlugin(plugin) {
  return plugin?.category === 'effect' || plugin?.category === 'analyzer' || plugin?.category === 'tool';
}

export function formatScanAge(scannedAt) {
  if (!scannedAt) return 'never scanned';
  const seconds = Math.max(0, Math.round((Date.now() - scannedAt) / 1000));
  if (seconds < 60) return 'scanned just now';
  if (seconds < 3600) return `scanned ${Math.round(seconds / 60)} min ago`;
  return `scanned ${Math.round(seconds / 3600)} h ago`;
}
