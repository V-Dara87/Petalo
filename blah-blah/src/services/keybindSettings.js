/**
 * Persisted, user-customizable keyboard shortcuts (Settings modal ->
 * Keyboard Shortcuts tab). Same localStorage-backed pattern as
 * audioSettings.js — survives reloads without needing a project folder.
 *
 * A "binding" is stored as the normalized string produced by
 * normalizeKeyEvent() below, e.g. "Ctrl+Shift+Z", "Space", "Delete", "C".
 * Modifier order is always Ctrl -> Alt -> Shift -> Meta, so comparisons
 * are always plain string equality — no need to re-parse/re-order at
 * match time.
 */
 
import { readJson, writeJson } from '../utils/appStorage.js';

const STORAGE_KEY = 'blahblah.keybindSettings.v1';
 
// Every rebindable action, with its id (used everywhere in code), a
// human label for the Settings UI, the group it's shown under, and its
// factory-default binding. Add new shortcuts here — EditorPlaybackShortcuts
// and the File/Edit menu config both read from this single source of
// truth instead of hardcoding key literals, so a new entry here is
// immediately rebindable with no other code changes needed.
export const SHORTCUT_ACTIONS = [
  // Project
  { id: 'saveProject', label: 'Save Project', group: 'Project', default: 'Ctrl+S' },
  { id: 'undo', label: 'Undo', group: 'Project', default: 'Ctrl+Z' },
  { id: 'redo', label: 'Redo', group: 'Project', default: 'Ctrl+Shift+Z' },
 
  // Selection
  { id: 'selectAll', label: 'Select All', group: 'Selection', default: 'Ctrl+A' },
  { id: 'clearSelection', label: 'Deselect', group: 'Selection', default: 'Escape' },
  { id: 'duplicateSelected', label: 'Duplicate Clip', group: 'Selection', default: 'Ctrl+D' },
  { id: 'copySelected', label: 'Copy Clip(s)', group: 'Selection', default: 'Ctrl+C' },
  { id: 'cutSelected', label: 'Cut Clip(s)', group: 'Selection', default: 'Ctrl+X' },
  { id: 'pasteClips', label: 'Paste Clip(s)', group: 'Selection', default: 'Ctrl+V' },
 
  // Timeline editing
  { id: 'splitSelected', label: 'Split Clip (Cut)', group: 'Timeline', default: 'W' },
  { id: 'deleteSelected', label: 'Delete Clip', group: 'Timeline', default: 'Delete' },
  { id: 'rippleDeleteBefore', label: 'Ripple Trim to Playhead (Before)', group: 'Timeline', default: 'Q' },
  { id: 'rippleDeleteAfter', label: 'Ripple Trim to Playhead (After)', group: 'Timeline', default: 'E' },
  { id: 'toggleSnapping', label: 'Toggle Snapping', group: 'Timeline', default: 'N' },
  { id: 'zoomIn', label: 'Zoom In', group: 'Timeline', default: '=' },
  { id: 'zoomOut', label: 'Zoom Out', group: 'Timeline', default: '-' },
  { id: 'centerOnPlayhead', label: 'Center View on Playhead', group: 'Timeline', default: 'Ctrl+Home' },
  { id: 'setInPoint', label: 'Set Export In Point', group: 'Timeline', default: 'I' },
  { id: 'setOutPoint', label: 'Set Export Out Point', group: 'Timeline', default: 'O' },
  // Handled by components/notes/NotesSync.jsx (frame notes for AI agents).
  { id: 'addNote', label: 'Add Note at Playhead', group: 'Timeline', default: 'M' },
  { id: 'addRangeNote', label: 'Add Range Note (Export In/Out, else 3 s)', group: 'Timeline', default: 'Shift+M' },
  { id: 'toggleNoteDraw', label: 'Draw Marks on Preview (save as note)', group: 'Timeline', default: 'B' },
 
  // Playback
  { id: 'togglePlay', label: 'Play / Pause', group: 'Playback', default: 'Space' },
  { id: 'seekBack', label: 'Step Back', group: 'Playback', default: 'ArrowLeft' },
  { id: 'seekForward', label: 'Step Forward', group: 'Playback', default: 'ArrowRight' },
  { id: 'jumpToStart', label: 'Jump to Start', group: 'Playback', default: 'Home' },
  { id: 'jumpToEnd', label: 'Jump to End', group: 'Playback', default: 'End' },

  // 3D Transform Tools
  { id: 'gizmoToolMove', label: 'Gizmo Move Tool', group: 'Tools', default: 'W' },
  { id: 'gizmoToolRotate', label: 'Gizmo Rotate Tool', group: 'Tools', default: 'E' },
  { id: 'gizmoToolScale', label: 'Gizmo Scale Tool', group: 'Tools', default: 'R' },

  // Script Editor
  // Handled by components/modals/ScriptEditorModal.jsx (a plain drag on a number scrubs it).
  { id: 'toggleScrubMode', label: 'Toggle Scrub Mode', group: 'Script Editor', default: 'Ctrl+Shift+M' },
];
 
const DEFAULT_BINDINGS = Object.fromEntries(
  SHORTCUT_ACTIONS.map((a) => [a.id, a.default])
);
 
/**
 * Normalizes a KeyboardEvent into the canonical binding string this
 * module stores and compares against. Modifier order is fixed (Ctrl,
 * Alt, Shift, Meta) so the same physical combo always produces the same
 * string regardless of the order keys were physically pressed in.
 * Letter keys are upper-cased; everything else uses e.key as-is (so
 * 'ArrowLeft', 'Escape', 'Delete', ' ' -> 'Space', etc. all come through
 * consistently).
 */
export function normalizeKeyEvent(e) {
  const parts = [];
  if (e.ctrlKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  if (e.metaKey) parts.push('Meta');
 
  let key = e.key;
  if (key === ' ') key = 'Space';
  else if (key.length === 1) key = key.toUpperCase();
 
  // Bare modifier presses (user tapped just Ctrl/Shift/etc.) aren't a
  // valid binding on their own — caller should ignore these and keep
  // listening rather than recording a modifier-only combo.
  if (['Control', 'Alt', 'Shift', 'Meta'].includes(e.key)) return null;
 
  parts.push(key);
  return parts.join('+');
}
 
export function loadKeybindSettings() {
  const parsed = readJson(STORAGE_KEY, null);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ...DEFAULT_BINDINGS };
  }
  // Merge over defaults rather than trusting the stored blob wholesale,
  // so a shortcut added in a later app version (not present in an
  // older saved blob) still gets its default instead of being
  // undefined.
  return { ...DEFAULT_BINDINGS, ...parsed };
}
 
export function saveKeybindSettings(bindings) {
  writeJson(STORAGE_KEY, bindings);
  // Same-tab localStorage writes don't fire the native 'storage' event
  // (that only fires in OTHER tabs), so broadcast our own event to let
  // EditorPlaybackShortcuts (and anything else reading bindings) pick up
  // the change immediately without needing a reload.
  window.dispatchEvent(new CustomEvent('blahblah:keybinds-changed', { detail: bindings }));
}
 
export function resetKeybindSettings() {
  saveKeybindSettings({ ...DEFAULT_BINDINGS });
  return { ...DEFAULT_BINDINGS };
}
 
export function getDefaultBinding(actionId) {
  return DEFAULT_BINDINGS[actionId];
}
 
/** True if `binding` is already assigned to a different action than `excludeActionId`. */
export function findConflict(bindings, binding, excludeActionId) {
  const entry = Object.entries(bindings).find(
    ([id, b]) => id !== excludeActionId && b === binding
  );
  return entry ? entry[0] : null;
}