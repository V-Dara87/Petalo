import test from 'node:test';
import assert from 'node:assert/strict';
import { parseEbur128Summary, computeNormalizationGainDb } from './loudness.js';

const SAMPLE = `
[Parsed_ebur128_0 @ 000001] t: 9.9  TARGET:-23 LUFS    M: -19.2 S: -18.9     I: -18.7 LUFS       LRA:   5.0 LU
[Parsed_ebur128_0 @ 000001] Summary:

  Integrated loudness:
    I:         -18.3 LUFS
    Threshold: -28.6 LUFS

  Loudness range:
    LRA:         6.1 LU
    Threshold: -38.6 LUFS
    LRA low:   -22.1 LUFS
    LRA high:  -16.0 LUFS

  True peak:
    Peak:       -2.4 dBFS
`;

test('reads the final summary, not the running per-window values', () => {
  assert.deepEqual(parseEbur128Summary(SAMPLE), {
    integratedLufs: -18.3,
    loudnessRangeLu: 6.1,
    truePeakDb: -2.4,
  });
});

test('missing values come back as null', () => {
  assert.deepEqual(parseEbur128Summary('no summary here'), {
    integratedLufs: null,
    loudnessRangeLu: null,
    truePeakDb: null,
  });
});

test('gain reaches the target when there is headroom', () => {
  assert.equal(computeNormalizationGainDb({ integratedLufs: -20, truePeakDb: -9 }), 6);
});

test('gain is limited by the true-peak ceiling', () => {
  // -18.3 -> -14 wants +4.3 dB, but the peak at -2.4 may only rise 1.4 dB.
  assert.equal(computeNormalizationGainDb({ integratedLufs: -18.3, truePeakDb: -2.4 }), 1.4);
});

test('a loud mix is turned down', () => {
  assert.equal(computeNormalizationGainDb({ integratedLufs: -9, truePeakDb: 0 }), -5);
});

test('silence or an unmeasured mix gets no gain', () => {
  assert.equal(computeNormalizationGainDb({ integratedLufs: -70, truePeakDb: null }), 0);
  assert.equal(computeNormalizationGainDb({ integratedLufs: null, truePeakDb: null }), 0);
});
