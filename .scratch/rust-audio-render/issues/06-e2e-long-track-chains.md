# 06: E2E, long tracks with chains stay stable

**What to build:** Make `npm run e2e:vst` pass as one suite, including OTT → VEA on the five-minute fixture track after the playback test, and record webview memory during the run.

**Blocked by:** 04

**Status:** ready-for-agent

- [ ] All five tests in `perf/e2e/vst.e2e.mjs` pass in one run, twice in a row
- [ ] WebView2 browser and renderer working sets during the run are recorded here and stay below the pre-change numbers (browser 336 MB peak, renderer 880 MB peak)
- [ ] A bounce of the five-minute track (OTT) finishes in under 15 s including the VST Host
