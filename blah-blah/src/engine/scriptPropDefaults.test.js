import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveScriptProps } from './referenceTypes.js';
import { extractScriptProps } from './scriptRunner.js';

const CODE = `export default class T extends CanvasComponent {
  static props = { size: num(12), title: text('Hi'), on: bool(true), logo: asset('image'), bare: { type: 'number' }, go: button('run') };
  onUpdate() {}
}`;

test('missing props get their declared default, set ones are kept', async () => {
  const schema = await extractScriptProps(CODE);
  const p = resolveScriptProps({ title: '', size: null }, schema, [], []);
  assert.equal(p.size, 12);
  assert.equal(p.title, '', 'an emptied text stays empty');
  assert.equal(p.on, true);
  assert.equal(p.logo.exists(), false);
  assert.equal(p.bare, undefined, 'nothing declared, nothing invented');
  assert.equal('go' in p, false);
  assert.equal(resolveScriptProps(undefined, schema, [], []).size, 12);
  assert.equal(resolveScriptProps({ on: false, size: 0 }, schema, [], []).on, false);
  assert.equal(resolveScriptProps({ on: false, size: 0 }, schema, [], []).size, 0);
});
