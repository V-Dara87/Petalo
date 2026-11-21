import test from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { extractDeclaredProps, propsAccess, propTypeName } from './scriptPropsDeclared.js';

const declared = (code) => extractDeclaredProps(ts, code);

test('propsAccess: right after props. offers the declared props', () => {
  assert.deepEqual(propsAccess('props.', 6), { kind: 'root' });
  assert.deepEqual(propsAccess('const s = props.si', 18), { kind: 'root' });
  assert.deepEqual(propsAccess('this.props.', 11), { kind: 'root' });
  assert.deepEqual(propsAccess('draw({ props }) { args.props.', 29), { kind: 'root' });
});

test('propsAccess: after props.<name>. asks for that prop\'s members', () => {
  assert.deepEqual(propsAccess('props.target.', 13), { kind: 'member', name: 'target' });
  assert.deepEqual(propsAccess('this.props.target.get', 21), { kind: 'member', name: 'target' });
});

test('propsAccess: other code is not a props access', () => {
  assert.equal(propsAccess('myprops.', 8), null);
  assert.equal(propsAccess('props', 5), null);
  assert.equal(propsAccess('props.target.x.', 15), null);
  assert.equal(propsAccess('foo.', 4), null);
});

test('helper calls map to value types', () => {
  assert.equal(propTypeName({ call: 'num' }), 'number');
  assert.equal(propTypeName({ call: 'bool' }), 'boolean');
  assert.equal(propTypeName({ call: 'color' }), 'string');
  assert.equal(propTypeName({ call: 'entity' }), 'EntityRef');
  assert.equal(propTypeName({ call: 'asset' }), 'AssetRef');
  assert.equal(propTypeName({ call: 'select', firstArg: 'number' }), 'number');
  assert.equal(propTypeName({ call: 'select', firstArg: 'string' }), 'string');
  assert.equal(propTypeName({ call: 'button' }), null);
  assert.equal(propTypeName({ call: 'somethingElse' }), 'any');
});

test('declared props: helpers, objects and plain literals', () => {
  const code = `
    export default class A extends CanvasComponent {
      static props = {
        size: num(40, { min: 1 }),
        on: bool(true),
        tint: color('#fff'),
        target: entity(),
        clip: asset('video'),
        mode: select('a', ['a', 'b']),
        speed: 2.5,
        offset: -3,
        label: 'hi',
        flag: false,
        other: { type: 'entity', label: 'Other' },
        media: { type: 'asset' },
        go: button('run'),
      };
    }`;
  assert.deepEqual(declared(code), [
    { name: 'size', type: 'number' },
    { name: 'on', type: 'boolean' },
    { name: 'tint', type: 'string' },
    { name: 'target', type: 'EntityRef' },
    { name: 'clip', type: 'AssetRef' },
    { name: 'mode', type: 'string' },
    { name: 'speed', type: 'number' },
    { name: 'offset', type: 'number' },
    { name: 'label', type: 'string' },
    { name: 'flag', type: 'boolean' },
    { name: 'other', type: 'EntityRef' },
    { name: 'media', type: 'AssetRef' },
  ]);
});

test('declared props also read the props: entry of a motion script', () => {
  assert.deepEqual(declared(`export default motionScript({ props: { size: num(40) }, update() {} });`), [
    { name: 'size', type: 'number' },
  ]);
});

test('renaming or removing a declared prop changes the result', () => {
  assert.deepEqual(declared('class A { static props = { a: num(1), b: num(2) } }').map((p) => p.name), ['a', 'b']);
  assert.deepEqual(declared('class A { static props = { a: num(1), c: num(2) } }').map((p) => p.name), ['a', 'c']);
  assert.deepEqual(declared('class A { static props = { a: num(1) } }').map((p) => p.name), ['a']);
});

test('no declaration, or half-typed code, gives an empty list without throwing', () => {
  assert.deepEqual(declared('class A {}'), []);
  assert.deepEqual(declared('class A { static props = { a: num(1), '), [{ name: 'a', type: 'number' }]);
  assert.deepEqual(declared(''), []);
});