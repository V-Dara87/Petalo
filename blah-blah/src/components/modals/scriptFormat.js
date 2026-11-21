/**
 * Pure text tools behind the Script Editor's Format / Organize actions. No
 * editor in here: text in, edits out, so every rule can be tested alone
 * (scriptFormat.test.js). scriptRefactorCommands.js wires them to the editor.
 *
 * Edits are { from, to, insert } against the text that was passed in.
 */

const LINE_LIMIT = 100;

// ─── Organize Imports ────────────────────────────────────────────────────────
// Rewrites the run of `import` statements at the top of the file: merges
// repeats of one module, drops names nothing uses, sorts, and wraps long
// lines. If anything about the imports looks unusual it changes nothing.

function skipSpace(text, i) {
  let k = i;
  while (k < text.length && /\s/.test(text[k])) k += 1;
  return k;
}

/** Skip whitespace and comments (only used before the first import). */
function skipTrivia(text, i) {
  let k = i;
  for (;;) {
    k = skipSpace(text, k);
    if (text.startsWith('//', k)) {
      const nl = text.indexOf('\n', k);
      k = nl < 0 ? text.length : nl + 1;
    } else if (text.startsWith('/*', k)) {
      const end = text.indexOf('*/', k + 2);
      if (end < 0) return text.length;
      k = end + 2;
    } else {
      return k;
    }
  }
}

const SIDE_RE = /import\s*(['"])([^'"\n]+)\1[ \t]*;?/y;
const FROM_RE = /import(?=[\s{*])\s*(type\s+(?=[\w${*]))?([\w$\s,{}*]+?)\s*\bfrom\b\s*(['"])([^'"\n]+)\3[ \t]*;?/y;

/** One `import ...` statement starting exactly at `i`, or null. */
function matchImport(text, i) {
  SIDE_RE.lastIndex = i;
  let m = SIDE_RE.exec(text);
  if (m) return { start: i, end: i + m[0].length, side: true, module: m[2], quote: m[1] };
  FROM_RE.lastIndex = i;
  m = FROM_RE.exec(text);
  if (m) {
    return {
      start: i,
      end: i + m[0].length,
      side: false,
      typeOnly: !!m[1],
      clauseText: m[2],
      module: m[4],
      quote: m[3],
    };
  }
  return null;
}

/** `Default, { a, b as c }` / `* as ns` -> { def, ns, named } (null when unusual). */
function parseClause(clauseText) {
  const out = { def: null, ns: null, named: [] };
  const c = clauseText.trim();
  const open = c.indexOf('{');
  let head = c;
  let braces = null;
  if (open >= 0) {
    const close = c.indexOf('}', open);
    if (close < 0 || c.slice(close + 1).trim() !== '') return null;
    braces = c.slice(open + 1, close);
    head = c.slice(0, open);
  }
  head = head.replace(/,\s*$/, '').trim();
  if (head) {
    for (const raw of head.split(',')) {
      const part = raw.trim();
      if (!part) continue;
      const ns = /^\*\s*as\s+([\w$]+)$/.exec(part);
      if (ns) {
        if (out.ns) return null;
        out.ns = ns[1];
      } else if (/^[\w$]+$/.test(part)) {
        if (out.def) return null;
        out.def = part;
      } else {
        return null;
      }
    }
  }
  if (braces !== null) {
    for (const raw of braces.split(',')) {
      const s = raw.trim();
      if (!s) continue;
      const m = /^(type\s+)?([\w$]+)(?:\s+as\s+([\w$]+))?$/.exec(s);
      if (!m) return null;
      out.named.push({ type: !!m[1], imported: m[2], local: m[3] || m[2] });
    }
  }
  return out;
}

/** The unbroken run of imports at the top of the file. */
function scanImportBlock(text) {
  let i = skipTrivia(text, 0);
  const found = [];
  while (i < text.length) {
    const m = matchImport(text, i);
    if (!m) break;
    const nl = text.indexOf('\n', m.end);
    // Something else on the same line (a comment, more code): stop before it.
    if (text.slice(m.end, nl < 0 ? text.length : nl).trim() !== '') break;
    found.push(m);
    i = skipSpace(text, m.end);
  }
  if (found.length === 0) return null;
  return { start: found[0].start, end: found[found.length - 1].end, imports: found };
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function compareText(a, b) {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  if (x !== y) return x < y ? -1 : 1;
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/** `import ... from '...';`, wrapped one name per line when it is too long. */
function renderStatement({ typeOnly, head, named, module, quote }) {
  const names = named.map((s) => {
    const base = s.imported === s.local ? s.imported : `${s.imported} as ${s.local}`;
    return s.type && !typeOnly ? `type ${base}` : base;
  });
  const kw = typeOnly ? 'import type' : 'import';
  const tail = ` from ${quote}${module}${quote};`;
  const oneLine = `${kw} ${[head, names.length ? `{ ${names.join(', ')} }` : null].filter(Boolean).join(', ')}${tail}`;
  if (oneLine.length <= LINE_LIMIT || names.length < 2) return oneLine;
  const open = head ? `${kw} ${head}, {` : `${kw} {`;
  return `${open}\n${names.map((n) => `  ${n},`).join('\n')}\n}${tail}`;
}

const isRelative = (module) => module.startsWith('.') || module.startsWith('/');

/**
 * @returns {{from:number,to:number,insert:string}|null} the edit that organizes
 *   the import block, or null when there is nothing to do.
 */
export function organizeImports(text) {
  const block = scanImportBlock(text);
  if (!block) return null;

  const sideEffects = [];
  const entries = new Map();
  for (const imp of block.imports) {
    if (imp.side) {
      if (!sideEffects.some((s) => s.module === imp.module)) sideEffects.push({ module: imp.module, quote: imp.quote });
      continue;
    }
    const clause = parseClause(imp.clauseText);
    if (!clause) return null; // unusual syntax: leave the file alone
    const key = `${imp.typeOnly ? 't' : 'v'}:${imp.module}`;
    let entry = entries.get(key);
    if (!entry) {
      entry = { module: imp.module, quote: imp.quote, typeOnly: imp.typeOnly, defs: [], nss: [], named: new Map() };
      entries.set(key, entry);
    }
    if (clause.def && !entry.defs.includes(clause.def)) entry.defs.push(clause.def);
    if (clause.ns && !entry.nss.includes(clause.ns)) entry.nss.push(clause.ns);
    for (const n of clause.named) entry.named.set(`${n.imported} as ${n.local}`, n);
  }

  // A name nothing else in the file mentions is unused. (React stays: JSX may need it.)
  const rest = text.slice(0, block.start) + text.slice(block.end);
  const used = (name) => name === 'React' || new RegExp(`(^|[^\\w$])${escapeRegExp(name)}(?![\\w$])`).test(rest);

  const statements = [];
  for (const entry of entries.values()) {
    const defs = entry.defs.filter(used);
    const nss = entry.nss.filter(used);
    const named = [...entry.named.values()]
      .filter((n) => used(n.local))
      .sort((a, b) => compareText(a.imported, b.imported) || compareText(a.local, b.local));
    const base = { typeOnly: entry.typeOnly, module: entry.module, quote: entry.quote };
    const out = [];
    if (nss.length === 0) {
      if (defs.length || named.length) out.push({ ...base, head: defs[0] || null, named });
      for (const d of defs.slice(1)) out.push({ ...base, head: d, named: [] });
    } else {
      // `import x, * as ns` is the only form that mixes a namespace with a default.
      nss.forEach((ns, i) => out.push({ ...base, head: [defs[i], `* as ${ns}`].filter(Boolean).join(', '), named: [] }));
      for (const d of defs.slice(nss.length)) out.push({ ...base, head: d, named: [] });
      if (named.length) out.push({ ...base, head: null, named });
    }
    for (const s of out) statements.push({ module: entry.module, typeOnly: entry.typeOnly, text: renderStatement(s) });
  }

  const sortStatements = (list) =>
    list.sort((a, b) => compareText(a.module, b.module) || Number(a.typeOnly) - Number(b.typeOnly));
  const packages = sortStatements(statements.filter((s) => !isRelative(s.module))).map((s) => s.text);
  const relatives = sortStatements(statements.filter((s) => isRelative(s.module))).map((s) => s.text);
  const sides = sideEffects.map((s) => `import ${s.quote}${s.module}${s.quote};`);

  const insert = [sides, packages, relatives]
    .filter((g) => g.length)
    .map((g) => g.join('\n'))
    .join('\n\n');

  if (insert === text.slice(block.start, block.end)) return null;
  // Every import was unused: drop the block and the blank lines after it.
  if (insert === '') return { from: block.start, to: skipSpace(text, block.end), insert: '' };
  return { from: block.start, to: block.end, insert };
}

// ─── Clean Up Whitespace ─────────────────────────────────────────────────────

/**
 * Edits that: strip trailing spaces, collapse runs of blank lines to one, and
 * leave exactly one newline at the end of the file. `isProtected(pos)` says
 * whether the line break at `pos` sits inside a template string or block
 * comment, where the whitespace may matter, so that line is left alone.
 *
 * @returns {{from:number,to:number,insert:string}[]} sorted, non-overlapping
 */
export function cleanWhitespaceChanges(text, isProtected = () => false) {
  const bodyEnd = text.trimEnd().length;
  if (bodyEnd === 0) return [];
  const changes = [];
  const lines = text.slice(0, bodyEnd).split('\n');
  let pos = 0;
  let blankRun = 0;
  lines.forEach((line, i) => {
    const from = pos;
    const to = from + line.length;
    pos = to + 1;
    const guarded = isProtected(to);
    if (line.trim() === '') {
      blankRun += 1;
      // The line (and its break) goes when it is not the first blank in a run.
      if (blankRun > 1 && !guarded && i < lines.length - 1) {
        changes.push({ from, to: to + 1, insert: '' });
        return;
      }
    } else {
      blankRun = 0;
    }
    const trailing = /[ \t]+$/.exec(line);
    if (trailing && !guarded) changes.push({ from: to - trailing[0].length, to, insert: '' });
  });
  if (text.slice(bodyEnd) !== '\n') changes.push({ from: bodyEnd, to: text.length, insert: '\n' });
  return changes;
}