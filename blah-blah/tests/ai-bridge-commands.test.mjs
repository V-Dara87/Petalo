import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validateBridgeCommandShape,
  resolveFrameMaxSide,
  MAX_FRAME_LONG_SIDE,
} from '../src/utils/aiBridgeCore.js';
import { validateBridgeCommand } from '../packages/blahblah-core/src/bridge.js';

const cmd = (type, arg) => ({ id: 'cmd-1-abc', type, arg, timestamp: Date.now() });

test('reload_project needs no argument', () => {
  assert.equal(validateBridgeCommandShape(cmd('reload_project')), null);
  assert.deepEqual(validateBridgeCommand({ type: 'reload_project' }), { type: 'reload_project' });
});

test('render_frame maxSize: default, full size, clamp, and rejects', () => {
  assert.equal(resolveFrameMaxSide({ time: 1 }), MAX_FRAME_LONG_SIDE);
  assert.equal(resolveFrameMaxSide({ time: 1, maxSize: 0 }), 0);
  assert.equal(resolveFrameMaxSide({ time: 1, maxSize: 1920.4 }), 1920);
  assert.equal(validateBridgeCommandShape(cmd('render_frame', { time: 1, maxSize: 0 })), null);
  assert.match(validateBridgeCommandShape(cmd('render_frame', { time: 1, maxSize: 99999 })), /maxSize/);
  assert.deepEqual(validateBridgeCommand({ type: 'render_frame', arg: { time: 2, maxSize: 0 } }), {
    type: 'render_frame',
    arg: { time: 2, format: 'png', maxSize: 0 },
  });
  assert.throws(() => validateBridgeCommand({ type: 'render_frame', arg: { time: 2, maxSize: -1 } }), /maxSize/);
});

test('render_audio needs a start and a bounded duration', () => {
  assert.equal(validateBridgeCommandShape(cmd('render_audio', { start: 10, duration: 30 })), null);
  assert.match(validateBridgeCommandShape(cmd('render_audio', { start: 10 })), /duration/);
  assert.match(validateBridgeCommandShape(cmd('render_audio', { start: -1, duration: 5 })), /start/);
  assert.match(validateBridgeCommandShape(cmd('render_audio', { start: 0, duration: 99999 })), /duration/);
  assert.deepEqual(validateBridgeCommand({ type: 'render_audio', arg: { start: '1', duration: 2 } }), {
    type: 'render_audio',
    arg: { start: 1, duration: 2 },
  });
  assert.throws(() => validateBridgeCommand({ type: 'render_audio', arg: { start: 0, duration: 0 } }), /duration/);
});
