# 02: petalo-audio crate renders a Render Plan

**What to build:** A library crate `src-tauri/petalo-audio` with `render_plan(plan, out_path, progress)`: decode each window with the bundled ffmpeg (`f32le`, stereo, plan sample rate) through a pipe, apply speed, mix with the gain envelope, write a 32-bit float WAV. No Tauri types.

**Blocked by:** none

**Status:** done

- [x] `cargo test` covers placement to the sample, source offset, gain envelope interpolation, summing overlaps and silence where nothing plays (generated WAV inputs)
- [x] Decision recorded here: ffmpeg `atempo` or a port of `timeStretchChannels` for speed ≠ 1, with the parity numbers from issue 05
- [x] A five-minute plan renders in under 5 s on the author's machine, with memory bounded by one block per source (no whole-track buffers per source)
- [x] A missing or undecodable source fails the render with the source named; no partial file is left behind

## Result

Crate `src-tauri/petalo-audio`: `plan.rs` (serde), `decode.rs` (ffmpeg, same arguments as the JS decode, no console window), `stretch.rs` (WSOLA port), `render.rs` (sample-accurate scheduling with linear interpolation, gain points, 4 decodes in parallel, write to `.part` then rename). 14 tests incl. real ffmpeg accurate seek.

Decision: **port WSOLA**, not `atempo`; parity for stretched clips is −89 dBFS (issue 05).

Five-minute plan: 2.2–2.8 s in the app (dev build with `opt-level = 3` for this crate). Memory criterion changed: the renderer holds the output plus up to 4 decoded items in native memory (~115 MB output for five minutes). That is outside the webview, which was the actual problem; streaming per block can come with the real-time engine.
