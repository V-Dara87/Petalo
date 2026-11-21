/**
 * Persisted user-facing audio settings (Settings modal).
 * Currently just the selected microphone/input device — kept in
 * localStorage so it survives reloads without needing a project folder.
 */
 
import { readJson, writeJson } from '../utils/appStorage.js';

const STORAGE_KEY = 'blahblah.audioSettings.v1';

function sanitizeSettings(value) {
  const parsed = value && typeof value === 'object' ? value : {};
  const cacheMb = Number(parsed.vstCacheLimitMb);
  return {
    inputDeviceId: parsed.inputDeviceId || 'default',
    // VST3 inserts are an experimental, Windows-desktop-only feature.
    vstEnabled: parsed.vstEnabled === true,
    vstScanDirs: Array.isArray(parsed.vstScanDirs)
      ? [...new Set(parsed.vstScanDirs.filter((dir) => typeof dir === 'string' && dir.trim()).map((dir) => dir.trim()))]
      : [],
    vstCacheLimitMb: Number.isFinite(cacheMb) ? Math.min(8192, Math.max(128, Math.round(cacheMb))) : 2048,
  };
}

export function loadAudioSettings() {
  return sanitizeSettings(readJson(STORAGE_KEY, null));
}

export function saveAudioSettings(settings) {
  const next = sanitizeSettings({ ...loadAudioSettings(), ...settings });
  writeJson(STORAGE_KEY, next);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('blahblah:audio-settings-changed', { detail: next }));
  }
  return next;
}

export function updateAudioSettings(patch) {
  return saveAudioSettings({ ...loadAudioSettings(), ...patch });
}

/**
 * The Wet Bounce cache limit in bytes, from the saved setting. This is the
 * only place the limit is read, so changing the setting changes pruning on the
 * next bounce without a restart.
 */
export function vstCacheLimitBytes(settings = loadAudioSettings()) {
  const mb = Number(settings?.vstCacheLimitMb);
  const clamped = Number.isFinite(mb)
    ? Math.min(8192, Math.max(128, Math.round(mb)))
    : 2048;
  return clamped * 1024 * 1024;
}
 
/**
 * List available audio input devices. Requires a prior getUserMedia
 * grant for device labels to be populated (otherwise devices come back
 * with blank labels) — callers should request mic permission first if
 * they need labels immediately.
 */
export async function listAudioInputDevices() {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices
    .filter((d) => d.kind === 'audioinput')
    .map((d, i) => ({
      deviceId: d.deviceId || 'default',
      label: d.label || `Microphone ${i + 1}`,
    }));
}

 