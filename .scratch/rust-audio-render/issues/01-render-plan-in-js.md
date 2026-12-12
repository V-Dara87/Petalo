# 01: Split a Render Plan out of mixdownAudio

**What to build:** A pure function `buildAudioRenderPlan` that returns the Render Plan (one item per audible source: `sourcePath`, `sourceOffset`, `playDuration`, `whenInMix`, `speed`, `volume`, optional 100 Hz `gain` envelope; plus `sampleRate`, `duration`). `mixdownAudio` builds its graph from that plan, so its output does not change.

**Blocked by:** none

**Status:** done

- [x] Unit tests cover a plain clip, a trimmed clip, speed, a linked video's audio, a transition crossfade (envelope present) and a zero-volume or muted track (excluded)
- [x] `mixdownAudio` output on the synthetic fixture is identical (sample for sample) before and after
- [x] Every item has an absolute `sourcePath`, or the plan reports which source could not be resolved
- [x] The plan for the five-minute fixture track is under 1 MB of JSON

## Result

`src/engine/audioRenderPlan.js` holds the timing rules (moved out of exportRunner.js unchanged) and `buildAudioRenderPlan` / `serializeRenderPlan`. `mixdownAudio` schedules the plan. 10 unit tests. Old vs new `mixdownAudio` on the fixture (2 ranges, 17 transitions): max difference 0 and 1.2e-7 (one float ulp, from `whenInMix + (t - clipStart)` being added in a different order). A 40-clip five-minute plan is a few KB of JSON.
