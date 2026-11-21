/**
 * scriptDiagnostics.js — turn errors into inline ranges for the Script Editor.
 *
 * Pure (no DOM, no CodeMirror, no engine imports), so it is testable on its
 * own. Two sources feed the same shape `{ from, to, message, source }`:
 *
 *   - syntax errors found WHILE TYPING by the editor's parser (nothing is
 *     executed). The editor hands us the error ranges it found; we choose the
 *     message and make each range visible.
 *   - compile errors reported AFTER A SAVE (`error[E001]: … --> file:line:col`),
 *     mapped from line/column to document offsets.
 *
 * `message` is what the author reads on hover: the plain-language explanation
 * from scriptErrorInfo when one exists, otherwise the raw message.
 *
 * Positions: `from`/`to` are 0-based document offsets; lines and columns in
 * error locations are 1-based (as printed in `--> file:line:col`).
 */
import { errorLinesForScript, explainErrorText, parseErrorBlocks } from './scriptErrorInfo.js';

const CLOSERS = new Set([')', '}', ']']);
const MAX_SYNTAX_DIAGNOSTICS = 20;
const WORD_RE = /[\w$]/;

// ─── positions ───────────────────────────────────────────────────────────────

/** 0-based offset → { line, column }, both 1-based. */
export function posToLineCol(text, pos) {
  const p = Math.max(0, Math.min(pos, text.length));
  let line = 1;
  let lineStart = 0;
  for (let i = 0; i < p; i += 1) {
    if (text.charCodeAt(i) === 10) {
      line += 1;
      lineStart = i + 1;
    }
  }
  return { line, column: p - lineStart + 1 };
}

/** 1-based line/column → 0-based offset, or null when the line does not exist. */
export function lineColToPos(text, line, column) {
  if (!Number.isInteger(line) || line < 1) return null;
  let start = 0;
  for (let l = 1; l < line; l += 1) {
    const nl = text.indexOf('\n', start);
    if (nl === -1) return null;
    start = nl + 1;
  }
  let end = text.indexOf('\n', start);
  if (end === -1) end = text.length;
  const col = Number.isInteger(column) && column >= 1 ? column : 1;
  return Math.min(start + col - 1, end);
}

/** The visible extent of the token starting at `pos`: a word, or one character. */
function tokenEnd(text, pos) {
  if (pos >= text.length || text[pos] === '\n') return pos;
  if (!WORD_RE.test(text[pos])) return pos + 1;
  let end = pos + 1;
  while (end < text.length && WORD_RE.test(text[end])) end += 1;
  return end;
}

/**
 * Make a range visible. An empty range (the parser says "something is missing
 * here") becomes the token that follows it, or the last character of the text
 * when the error is at the very end.
 */
function widen(text, from, to) {
  if (to > from) return { from, to };
  let p = from;
  while (p < text.length && /\s/.test(text[p])) p += 1;
  if (p >= text.length) {
    const trimmed = text.trimEnd().length;
    return trimmed > 0 ? { from: trimmed - 1, to: trimmed } : { from: 0, to: 0 };
  }
  return { from: p, to: Math.max(tokenEnd(text, p), p + 1) };
}

// ─── syntax errors (while typing) ───────────────────────────────────────────

/**
 * An esbuild-style message for a syntax error at [from, to). The parser knows
 * where the problem is but not what to call it, so the message follows the
 * compiler's wording, which lets the existing explanations apply unchanged.
 */
export function describeSyntaxError(text, from, to) {
  const { from: f, to: t } = widen(text, from, to);
  const rest = text.slice(from, Math.max(to, from));
  const atEnd = to <= from && text.slice(from).trim() === '';
  if (atEnd) return 'Unexpected end of file';
  const token = (rest.trim() ? rest : text.slice(f, t)).trim();
  if (!token) return 'Syntax error';
  if (CLOSERS.has(token) || token.length <= 12) return `Unexpected "${token}"`;
  return `Unexpected "${token.slice(0, 12)}…"`;
}

/**
 * @param {string} text
 * @param {{from: number, to: number}[]} errorRanges  from the editor's parser
 * @returns {{from: number, to: number, message: string, raw: string, source: 'syntax'}[]}
 */
export function syntaxDiagnostics(text, errorRanges) {
  const out = [];
  const seen = new Set();
  const sorted = [...(errorRanges || [])].sort((a, b) => a.from - b.from || a.to - b.to);
  for (const r of sorted) {
    const raw = describeSyntaxError(text, r.from, r.to);
    const { from, to } = widen(text, r.from, r.to);
    const key = `${from}:${to}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ from, to, raw, message: explainErrorText(raw) || raw, source: 'syntax' });
    if (out.length >= MAX_SYNTAX_DIAGNOSTICS) break;
  }
  return out;
}

// ─── compile errors (after a save) ──────────────────────────────────────────

/**
 * @param {string} message     formatted compile error (see scriptErrorInfo)
 * @param {string} scriptName  the SAVED name; errors in other files are skipped
 * @param {string} text        the document the error was reported for
 * @returns {{from: number, to: number, message: string, raw: string, source: 'compile'}[]}
 */
export function compileDiagnostics(message, scriptName, text) {
  if (!message) return [];
  // Reuse the gutter's file filter so inline marks and red line numbers agree.
  const ownLines = errorLinesForScript(message, scriptName);
  const out = [];
  for (const block of parseErrorBlocks(message)) {
    if (block.line === null || !ownLines.has(block.line)) continue;
    const at = lineColToPos(text, block.line, block.column);
    if (at === null) continue;
    const { from, to } = widen(text, at, tokenEnd(text, at));
    const raw = block.text || 'Error';
    out.push({ from, to, raw, message: explainErrorText(raw) || raw, source: 'compile' });
  }
  return out;
}