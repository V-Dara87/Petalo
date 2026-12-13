# Render track audio in Rust (step 1 of the Rust audio engine)

Triage label (to apply on publish): `ready-for-agent`

## Problem Statement

VST3 Inserts fail on any track longer than a short clip. To build a Wet Bounce, the webview mixes the track's dry audio with `OfflineAudioContext`, encodes it as a float WAV (about 113 MB for five minutes) and sends it to Rust over Tauri IPC. Measured on the author's machine:

- `plugin-fs` `writeFile` of 113 MB stalls WebView2 for about 50 s and then the page dies.
- Chunked writes through a raw-body command survive alone (about 6 s at 4 MB chunks), but the WebView2 browser process still disconnects when a second full bounce starts while a wet file is loaded for playback (browser process 144 MB → 336 MB, renderer 600–880 MB).

The author hears no effect on the track and sees errors in the mixer. Work-arounds inside the webview have reached their limit.

## Solution

Audio samples stop crossing the webview boundary. The webview builds a **Render Plan**: a small JSON description of which source file plays where, from which offset, at which speed and gain. Rust decodes, mixes and writes the dry audio itself, and hands it to the VST Host. The timing logic (audible windows, linked clips, transitions, track volume) stays in JS, unchanged, so preview and export keep their current meaning.

This is step 1 of a Rust audio engine. The crate built here is the base for later steps (real-time playback, recording, waveforms, export audio); see "Later steps".

## User Stories

1. As an author, I want a VST3 Insert on a five-minute voice-over track to be applied, so that I hear the effect in preview and export.
2. As an author, I want several Inserts and repeated edits on a long track not to crash the app.
3. As an author, I want the bounced track to sound the same as before (same clip positions, trims, volume and crossfades).
4. As an author, I want a bounce of a five-minute track to finish in seconds, not minutes.
5. As an author, I want the editor's live monitor (looping the track through the Plugin) to keep working.

## Implementation Decisions

- **Render Plan** (new term, add to `CONTEXT.md`): produced by a pure JS function split out of `mixdownAudio` (`buildAudioRenderPlan`). One item per audible source: absolute `sourcePath`, `sourceOffset` (s), `playDuration` (source seconds), `whenInMix` (s), `speed`, `volume`, and an optional `gain` envelope sampled at 100 Hz (the existing `gainAt`), plus `sampleRate`, `duration` and channel count. `mixdownAudio` keeps working by consuming the same plan, so the JS export path is unchanged in this step.
- **Crate `petalo-audio`** (`src-tauri/petalo-audio`, library): `render_plan(plan, out_path, progress)`. Decodes each window with the bundled ffmpeg (`-ss/-t`, `f32le`, stereo, plan sample rate) through a pipe, applies speed, mixes with the gain envelope (linear interpolation), and writes a 32-bit float WAV. No webview, no Tauri types, so the CLI and tests can use it too.
- **Tauri command** `render_track_audio(plan, outPath, sessionId)`: validates that every `sourcePath` exists and that `outPath` is inside `<app data>/vst-cache`, runs `render_plan` off the main thread, emits progress, and is cancellable through the existing process registry.
- **Wet Bounce** uses `render_track_audio` instead of `mixdownAudio` + `encodeWavFloat32` + chunked writes. The editor monitor does the same for its 20 s piece. `write_vst_cache_chunk` is removed once nothing uses it.
- **Speed ≠ 1** (decision to confirm in issue 02): export uses `timeStretchChannels` (pitch-preserving). Rust either ports that algorithm or uses ffmpeg `atempo`. Default: `atempo`, accepted if the parity test passes within the looser tolerance below; otherwise port.

## Testing Decisions

- Unit (JS, `node:test`): `buildAudioRenderPlan` for a plain clip, a trimmed clip, speed, a linked video's audio, a transition crossfade (gain envelope present), a muted/zero-volume track (excluded).
- Unit (Rust, `cargo test`): `render_plan` on generated WAVs: placement to the sample, offset, gain envelope, overlap sum, silence where no clip plays.
- Parity: JS `mixdownAudio` vs Rust `render_plan` on the synthetic fixture. Speed 1: difference below −60 dBFS RMS. Speed ≠ 1: below −30 dBFS RMS.
- E2E (`npm run e2e:vst`): all five tests pass, including the OTT → VEA chain on a five-minute track, run as one suite. Webview memory sampled during the run stays below the levels measured before (record numbers in the issue).
- Prior art: `perf/e2e/vst.e2e.mjs`, `src/utils/fxChain.test.js`.

## Out of Scope

- Real-time playback in Rust; the wet file is still played by an `<audio>` element (step 2).
- Moving export audio to Rust (later; this step only makes it possible).
- Recording, waveforms, built-in effects.

## Later steps (not part of this spec)

2. Real-time playback engine (cpal) in `petalo-audio`: the timeline plays from Rust, the audio clock drives video, Insert Chains run live.
3. Built-in effects behind one effect trait (EQ, compressor, gate, de-esser); VST3 (and later CLAP) implement the same trait.
4. Recording to disk from Rust; waveform peaks computed and cached in Rust; export audio from `render_plan`.

## Further Notes

- Related: ADR 0003 (cached offline bounce, still holds), ADR 0006 (this change).
- Groundwork already done (uncommitted at the time of writing): mixer actions revision fix, `--bundle` allowed, editor live monitor (`editor --in`), `write_vst_cache_chunk`, `npm run e2e:vst`, `E2E_APP_LOG`.
