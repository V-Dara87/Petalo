import test from 'node:test';
import assert from 'node:assert/strict';
import { organizeImports, cleanWhitespaceChanges } from './scriptFormat.js';

const applyEdit = (text, e) => (e ? text.slice(0, e.from) + e.insert + text.slice(e.to) : text);
const applyAll = (text, edits) =>
  [...edits].reverse().reduce((t, e) => t.slice(0, e.from) + e.insert + t.slice(e.to), text);

// ── Organize Imports ──

test('merges repeats, drops unused names, sorts, keeps React', () => {
  const src = [
    "import { num } from './b.js';",
    "import { z, a } from 'lib';",
    "import { b } from 'lib';",
    "import React from 'react';",
    '',
    'export default z;',
    '',
  ].join('\n');
  const out = applyEdit(src, organizeImports(src));
  assert.equal(out, ["import { z } from 'lib';", "import React from 'react';", '', 'export default z;', ''].join('\n'));
});

test('merges two imports of one module into one sorted statement', () => {
  const src = "import { b } from 'lib';\nimport { a, c } from 'lib';\nconsole.log(a, b, c);\n";
  assert.equal(applyEdit(src, organizeImports(src)), "import { a, b, c } from 'lib';\nconsole.log(a, b, c);\n");
});

test('side-effect imports first, packages, then relative files', () => {
  const src = "import { r } from './r';\nimport { p } from 'pkg';\nimport './side.css';\nr(p);\n";
  assert.equal(
    applyEdit(src, organizeImports(src)),
    "import './side.css';\n\nimport { p } from 'pkg';\n\nimport { r } from './r';\nr(p);\n",
  );
});

test('returns null when the imports are already organized', () => {
  const src = "import { a } from 'lib';\nconsole.log(a);\n";
  assert.equal(organizeImports(src), null);
});

test('leaves the file alone for syntax it does not understand', () => {
  assert.equal(organizeImports("import a, b from 'x';\nuse(a, b);\n"), null);
});

test('only the top run of imports is touched', () => {
  const src = "import { b } from 'x';\nimport { a } from 'x';\nuse(a, b);\nimport { c } from 'y';\n";
  const out = applyEdit(src, organizeImports(src));
  assert.equal(out, "import { a, b } from 'x';\nuse(a, b);\nimport { c } from 'y';\n");
});

test('a long import is wrapped one name per line', () => {
  const names = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel', 'india', 'juliet', 'kilo'];
  const src = `import { ${[...names].reverse().join(', ')} } from 'a-very-long-package-name';\n${names.join(';')};\n`;
  const out = applyEdit(src, organizeImports(src));
  assert.ok(out.startsWith("import {\n  alpha,\n  bravo,"));
  assert.ok(out.includes("} from 'a-very-long-package-name';"));
});

test('unused-only imports are removed with their blank lines', () => {
  const src = "import { x } from 'lib';\n\nexport default 1;\n";
  assert.equal(applyEdit(src, organizeImports(src)), 'export default 1;\n');
});

// ── Clean Up Whitespace ──

test('strips trailing spaces and collapses blank runs', () => {
  const src = 'a;  \n\n\n\nb;\t\n';
  assert.equal(applyAll(src, cleanWhitespaceChanges(src)), 'a;\n\nb;\n');
});

test('ends the file with exactly one newline', () => {
  assert.equal(applyAll('a;', cleanWhitespaceChanges('a;')), 'a;\n');
  assert.equal(applyAll('a;\n\n\n', cleanWhitespaceChanges('a;\n\n\n')), 'a;\n');
});

test('protected lines (inside template strings) are left alone', () => {
  const src = 'x = `a  \n\n\nb`;\n';
  const protectedPos = new Set([src.indexOf('a  ') + 3, src.indexOf('\n\n\n') + 1, src.indexOf('\n\n\n') + 2]);
  const out = applyAll(src, cleanWhitespaceChanges(src, (pos) => protectedPos.has(pos)));
  assert.equal(out, src);
});

test('already clean text produces no edits', () => {
  assert.deepEqual(cleanWhitespaceChanges('a;\n\nb;\n'), []);
});