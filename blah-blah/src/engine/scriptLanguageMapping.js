/**
 * scriptLanguageMapping.js — turn TypeScript language-service answers into what
 * the Script Editor shows.
 *
 * Pure (no DOM, no CodeMirror, no TypeScript import), so it is testable on its
 * own. The worker (workers/scriptLanguageWorker.js) asks TypeScript; this module
 * decides which entries to offer, how each is labelled, and how hover text reads.
 *
 * Inputs use TypeScript's own shapes, trimmed to the fields used here:
 *   completion entry  { name, kind, sortText, detail? }   (`detail`: the type shown beside the name)
 *   display parts     [{ text, kind }]
 */

/** TypeScript `ScriptElementKind` → CodeMirror completion `type`. */
const KIND_TO_TYPE = {
  function: 'function',
  'local function': 'function',
  method: 'method',
  class: 'class',
  'local class': 'class',
  interface: 'interface',
  type: 'type',
  enum: 'enum',
  'enum member': 'constant',
  const: 'constant',
  let: 'variable',
  var: 'variable',
  'local var': 'variable',
  parameter: 'variable',
  property: 'property',
  getter: 'property',
  setter: 'property',
  module: 'namespace',
  alias: 'variable',
  keyword: 'keyword',
};

export function completionType(kind) {
  return KIND_TO_TYPE[kind] || 'text';
}

/** Entry kinds that are noise for an author (snippets of the language itself). */
const SKIPPED_KINDS = new Set(['keyword', 'primitive type', 'warning', 'script']);

/** Letters, digits, `_` and `$` before `pos`: the name being typed. */
export function wordBefore(text, pos) {
  let start = pos;
  while (start > 0 && /[\w$]/.test(text[start - 1])) start -= 1;
  return { from: start, word: text.slice(start, pos) };
}

/** Is `pos` right after a `.` (member access)? */
export function isMemberAccess(text, pos) {
  const { from } = wordBefore(text, pos);
  return from > 0 && text[from - 1] === '.';
}

/**
 * The completion list for the editor, or null when nothing should pop up.
 *
 * Rules: always after a `.`; otherwise only once at least one character is typed
 * (or `explicit` is true: the author pressed the completion shortcut). Language
 * keywords are left out. Entries are ordered by TypeScript's own `sortText`.
 *
 * @param {{entries?: Array}|null} info  TypeScript's completion info
 * @returns {{from: number, options: Array}|null}
 */
export function buildCompletionResult(info, text, pos, explicit = false) {
  if (!info || !Array.isArray(info.entries) || info.entries.length === 0) return null;
  const { from, word } = wordBefore(text, pos);
  if (!explicit && word.length === 0 && !isMemberAccess(text, pos)) return null;

  const entries = info.entries
    .filter((e) => !SKIPPED_KINDS.has(e.kind))
    .slice()
    .sort((a, b) => (a.sortText || '').localeCompare(b.sortText || '') || a.name.localeCompare(b.name));
  if (entries.length === 0) return null;

  return {
    from,
    options: entries.map((e, i) => ({
      label: e.name,
      type: completionType(e.kind),
      ...(e.detail ? { detail: e.detail } : {}),
      // CodeMirror sorts by `boost` before label; keep TypeScript's order.
      boost: -i / entries.length,
    })),
  };
}

/** Join TypeScript display parts into one string. */
export function displayPartsToText(parts) {
  if (!Array.isArray(parts)) return '';
  return parts.map((p) => p.text).join('');
}

/**
 * What hover shows for a name: its type line and its description.
 *
 * @param {{displayParts?: Array, documentation?: Array, tags?: Array}|null} info  TypeScript quick info
 * @returns {{signature: string, description: string}|null}
 */
export function buildHover(info) {
  if (!info) return null;
  const signature = displayPartsToText(info.displayParts).trim();
  if (!signature) return null;
  const description = displayPartsToText(info.documentation).trim();
  return { signature, description };
}

/** `[start, start+length)` of a hover answer as document offsets. */
export function hoverRange(info) {
  return { from: info.textSpan.start, to: info.textSpan.start + info.textSpan.length };
}