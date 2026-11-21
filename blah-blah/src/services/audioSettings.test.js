import test from 'node:test';
import assert from 'node:assert/strict';
import {
  loadAudioSettings,
  updateAudioSettings,
  vstCacheLimitBytes,
} from './audioSettings.js';

const MB = 1024 * 1024;

test('the Wet Bounce cache limit is the saved setting, not a constant', () => {
  assert.equal(vstCacheLimitBytes({ vstCacheLimitMb: 2048 }), 2048 * MB);
  assert.equal(vstCacheLimitBytes({ vstCacheLimitMb: 512 }), 512 * MB);

  updateAudioSettings({ vstCacheLimitMb: 384 });
  assert.equal(loadAudioSettings().vstCacheLimitMb, 384);
  assert.equal(vstCacheLimitBytes(), 384 * MB);

  // Restore the default so this test cannot leak into another one.
  updateAudioSettings({ vstCacheLimitMb: 2048 });
});

test('the cache limit is clamped and falls back to the default', () => {
  assert.equal(vstCacheLimitBytes({ vstCacheLimitMb: 1 }), 128 * MB);
  assert.equal(vstCacheLimitBytes({ vstCacheLimitMb: 99999 }), 8192 * MB);
  assert.equal(vstCacheLimitBytes({ vstCacheLimitMb: 'nope' }), 2048 * MB);
  assert.equal(vstCacheLimitBytes({}), 2048 * MB);
});
