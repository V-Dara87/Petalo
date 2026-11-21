/**
 * scriptPropsDeclared.js — what a Script declares in `static props`, and what the
 * author is typing after `props.` (ticket 09).
 *
 * References stay bound in the Inspector; the editor only needs to know the
 * NAMES and TYPES of the declared props so it can offer the right members:
 *
 *   static props = { size: num(40), target: entity(), clip: { type: 'asset' } }
 *   props.            → size, target, clip
 *   props.target.     → the members of an EntityRef
 *   props.clip.       → the members of an AssetRef
 *   props.size.       → the members of a number
 *
 * The functions here do not import TypeScript. `extractDeclaredProps` is given
 * the `ts` module by its caller (the language worker), so everything stays
 * testable on its own.
 */

/** Type names a prop can have, as TypeScript sees them in the SDK definitions. */
const CALL_TYPES = {
  num: 'number',
  bool: 'boolean',
  color: 'string',
  text: 'string',
  font: 'string',
  asset: 'AssetRef',
  entity: 'EntityRef',
};
/** Declarations that add no readable value (buttons, layout helpers). */
const NO_VALUE_CALLS = new Set(['button', 'group', 'row']);
const OBJECT_TYPES = {
  entity: 'EntityRef',
  asset: 'AssetRef',
  number: 'number',
  boolean: 'boolean',
  color: 'string',
  text: 'string',
  font: 'string',
  select: 'string',
};

/**
 * The type name for one declared prop, or null when it has no value to read.
 *
 * @param {{ call?: string, objectType?: string, literal?: 'number'|'string'|'boolean', firstArg?: 'number'|'string' }} d
 *   What the declaration looked like: a helper call (`num(40)`), an object
 *   (`{ type: 'entity' }`), or a plain literal (`2.5`).
 * @returns {string|null}
 */
export function propTypeName(d) {
  if (d.call) {
    if (NO_VALUE_CALLS.has(d.call)) return null;
    if (d.call === 'select') return d.firstArg === 'number' ? 'number' : d.firstArg === 'string' ? 'string' : 'string | number';
    return CALL_TYPES[d.call] || 'any';
  }
  if (d.objectType) return OBJECT_TYPES[d.objectType] || 'any';
  if (d.literal) return d.literal;
  return 'any';
}

/**
 * Is the caret right after `props.` or `props.<name>.`? Also matches
 * `this.props.` and `args.props.`. A partly typed name is part of the match.
 *
 * @returns {{ kind: 'root' } | { kind: 'member', name: string } | null}
 */
export function propsAccess(text, pos) {
  const before = text.slice(0, pos);
  const member = /(?:^|[^\w$])(?:[\w$]+\.)*props\.([\w$]+)\.[\w$]*$/.exec(before);
  if (member) return { kind: 'member', name: member[1] };
  if (/(?:^|[^\w$])(?:[\w$]+\.)*props\.[\w$]*$/.test(before)) return { kind: 'root' };
  return null;
}

// ─── reading the declaration (needs the TypeScript parser) ───────────────────

function nameOf(ts, node) {
  const n = node.name;
  if (!n) return null;
  if (ts.isIdentifier(n) || ts.isStringLiteral(n) || ts.isNumericLiteral(n)) return n.text;
  return null;
}

function literalKind(ts, node) {
  if (ts.isNumericLiteral(node)) return 'number';
  if (ts.isPrefixUnaryExpression(node) && ts.isNumericLiteral(node.operand)) return 'number';
  if (ts.isStringLiteralLike(node)) return 'string';
  if (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword) return 'boolean';
  return null;
}

function describe(ts, init) {
  if (ts.isCallExpression(init) && ts.isIdentifier(init.expression)) {
    const first = init.arguments[0];
    return { call: init.expression.text, firstArg: first ? literalKind(ts, first) || undefined : undefined };
  }
  if (ts.isObjectLiteralExpression(init)) {
    for (const p of init.properties) {
      if (ts.isPropertyAssignment(p) && nameOf(ts, p) === 'type' && ts.isStringLiteralLike(p.initializer)) {
        return { objectType: p.initializer.text };
      }
    }
    return {};
  }
  const literal = literalKind(ts, init);
  return literal ? { literal } : {};
}

/** The first object literal declared as `props` (a `static props =` field or a `props:` entry). */
function findPropsObject(ts, root) {
  let found = null;
  const visit = (node) => {
    if (found) return;
    if (
      (ts.isPropertyDeclaration(node) || ts.isPropertyAssignment(node)) &&
      nameOf(ts, node) === 'props' &&
      node.initializer &&
      ts.isObjectLiteralExpression(node.initializer)
    ) {
      found = node.initializer;
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(root);
  return found;
}

/**
 * The props a Script declares, in the order written.
 *
 * @param {object} ts    the TypeScript module
 * @param {string} code  the Script's text
 * @returns {Array<{ name: string, type: string }>}
 */
export function extractDeclaredProps(ts, code) {
  const source = ts.createSourceFile('script.tsx', code, ts.ScriptTarget.ES2020, true, ts.ScriptKind.TSX);
  const obj = findPropsObject(ts, source);
  if (!obj) return [];
  const result = [];
  for (const p of obj.properties) {
    if (!ts.isPropertyAssignment(p)) continue;
    const name = nameOf(ts, p);
    if (!name) continue;
    const type = propTypeName(describe(ts, p.initializer));
    if (type) result.push({ name, type });
  }
  return result;
}