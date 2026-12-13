# 06: E2E, long tracks with chains stay stable

**What to build:** Make `npm run e2e:vst` pass as one suite, including OTT → VEA on the five-minute fixture track after the playback test, and record webview memory during the run.

**Blocked by:** 04

**Status:** done

- [x] All five tests in `perf/e2e/vst.e2e.mjs` pass in one run, twice in a row
- [x] WebView2 browser and renderer working sets during the run are recorded here and stay below the pre-change numbers (browser 336 MB peak, renderer 880 MB peak)
- [x] A bounce of the five-minute track (OTT) finishes in under 15 s including the VST Host

## Result

Five consecutive full passes after the change (two before and three after the startup-timeout fix in `perf/e2e/app.mjs`, 60 s → 120 s: a cold Vite server sometimes needed more than 60 s). WebView2 peaks during two full runs: browser 141 MB (was 336), renderer 419 MB (was 880). Five-minute OTT bounce: 2.2 s render + 5.2 s VST Host = 7.4 s.
