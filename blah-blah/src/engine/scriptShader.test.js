import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildFragmentSource, uniformOf } from './scriptShader.js';

test('uniform values get a GLSL type', () => {
  assert.deepEqual(uniformOf(2), { type: 'float', data: [2] });
  assert.deepEqual(uniformOf(true), { type: 'float', data: [1] });
  assert.deepEqual(uniformOf([1, 2]), { type: 'vec2', data: [1, 2] });
  assert.deepEqual(uniformOf('#ff0000'), { type: 'vec3', data: [1, 0, 0] });
  assert.equal(uniformOf('red'), null);
  assert.equal(uniformOf(NaN).data[0], 0);
});

test('uniforms are declared unless the effect declares them itself', () => {
  const src = buildFragmentSource('uniform float own;\nvec4 effect(vec2 uv) { return pixel(uv); }', { own: 1, tint: '#ffffff', bad: {} });
  assert.equal(src.match(/uniform float own;/g).length, 1);
  assert.match(src, /uniform vec3 tint;/);
  assert.doesNotMatch(src, /bad/);
  assert.match(src, /gl_FragColor = effect\(_uv\)/);
});
