# 02: petalo-audio crate renders a Render Plan

**What to build:** A library crate `src-tauri/petalo-audio` with `render_plan(plan, out_path, progress)`: decode each window with the bundled ffmpeg (`f32le`, stereo, plan sample rate) through a pipe, apply speed, mix with the gain envelope, write a 32-bit float WAV. No Tauri types.

**Blocked by:** none

**Status:** ready-for-agent

- [ ] `cargo test` covers placement to the sample, source offset, gain envelope interpolation, summing overlaps and silence where nothing plays (generated WAV inputs)
- [ ] Decision recorded here: ffmpeg `atempo` or a port of `timeStretchChannels` for speed ≠ 1, with the parity numbers from issue 05
- [ ] A five-minute plan renders in under 5 s on the author's machine, with memory bounded by one block per source (no whole-track buffers per source)
- [ ] A missing or undecodable source fails the render with the source named; no partial file is left behind
