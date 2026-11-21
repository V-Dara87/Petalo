import test from 'node:test';
import assert from 'node:assert/strict';
import { prettifyScript } from './scriptPrettier.js';

test('a long one-line object is broken into one field per line', async () => {
  const out = await prettifyScript(
    "const p = { type: 'number', default: 360, min: 20, max: 1600, label: 'Width', tab: 'Shape', box: 'Box Size', inline: true };\n",
  );
  assert.equal(
    out,
    "const p = {\n  type: 'number',\n  default: 360,\n  min: 20,\n  max: 1600,\n  label: 'Width',\n  tab: 'Shape',\n  box: 'Box Size',\n  inline: true,\n};\n",
  );
});

test('a split-up short object is joined back when it fits', async () => {
  const out = await prettifyScript('const a = { x: 1,\n  y: 2 };\n');
  assert.equal(out, 'const a = { x: 1, y: 2 };\n');
});

test('JSX and class fields are understood', async () => {
  const out = await prettifyScript("export default class A { static props = { a: { type: 'number' } };\n render() { return <div>hi</div>; } }\n");
  assert.ok(out.includes('<div>hi</div>'));
});

test('a syntax error gives null, not a throw', async () => {
  assert.equal(await prettifyScript('const = ;'), null);
});