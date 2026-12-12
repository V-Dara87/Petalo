# 01: Split a Render Plan out of mixdownAudio

**What to build:** A pure function `buildAudioRenderPlan` that returns the Render Plan (one item per audible source: `sourcePath`, `sourceOffset`, `playDuration`, `whenInMix`, `speed`, `volume`, optional 100 Hz `gain` envelope; plus `sampleRate`, `duration`). `mixdownAudio` builds its graph from that plan, so its output does not change.

**Blocked by:** none

**Status:** ready-for-agent

- [ ] Unit tests cover a plain clip, a trimmed clip, speed, a linked video's audio, a transition crossfade (envelope present) and a zero-volume or muted track (excluded)
- [ ] `mixdownAudio` output on the synthetic fixture is identical (sample for sample) before and after
- [ ] Every item has an absolute `sourcePath`, or the plan reports which source could not be resolved
- [ ] The plan for the five-minute fixture track is under 1 MB of JSON
