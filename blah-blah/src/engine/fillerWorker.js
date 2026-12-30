/** Runs detectFillers off the UI thread (a 30-minute voice takes a few seconds). */
import { detectFillers } from '../../packages/blahblah-core/src/fillers.js';

self.onmessage = ({ data }) => {
  const { id, samples, sampleRate, options } = data;
  try {
    self.postMessage({ id, fillers: detectFillers(samples, sampleRate, options) });
  } catch (err) {
    self.postMessage({ id, error: err?.message || String(err) });
  }
};
