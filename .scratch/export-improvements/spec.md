# Export: speed, quality, UI

**Status:** in progress

## Why

The owner exports ~10-minute voice-over videos (1080p30 screen recordings, script
overlays, subtitles, a VEA Insert on the voice track). A 60 s slice took 262 s
(WebCodecs) / 185 s (FFmpeg engine): a 10-minute video took ~30–45 minutes.

## Measured (npm run e2e:export, Devlog01, 90–150 s)

| | before | after |
|---|---|---|
| WebCodecs engine, 60 s | 261.7 s (0.23× realtime) | 20.5 s (2.9×) |
| FFmpeg engine (x264 CRF 23), 60 s | 185.4 s | 38.4 s (1.6×) |
| video seek per frame | 56 ms | ~1–5 ms |
| script/DOM draw per frame | 29 ms | ~4–6 ms |
| MP4 finalize | 10.5 s | 1.0 s |
| audio (mix + encode, cached VEA bounce) | 3.5 s | 0.25 s + 1.6 s mux |

Output video matches the old path frame for frame (PSNR 49 dB at offset 0, 26 dB
at ±1); audio matches (−52 dBFS difference, two AAC encoders, lag 0).

## Done

1. Video clips decode in order with WebCodecs (Mediabunny demux,
   `src/engine/sequentialVideoReader.js`) instead of a `<video>` seek per frame
   (4.3 s GOP recordings made every seek decode ~60 frames). Falls back to
   `<video>` for sources WebCodecs cannot decode.
2. Script DOM snapshots: reused while the markup is unchanged; only the fonts
   the markup uses are embedded.
3. Streamed MP4 writes batched into 4 MB contiguous writes.
4. Export audio rendered in Rust from a Render Plan (`src/services/exportAudio.js`,
   `withWetBounces`), muxed by FFmpeg. No audio in the webview on desktop; the
   Web Audio mixdown remains for the browser and for clips without a file.
5. FFmpeg engine: audio encoded once (from the WAV, not AAC→AAC); intermediate
   at 0.4 bits/pixel (~25 Mbps at 1080p30) instead of 8 Mbps; output is
   limited-range BT.709 (was full range).
6. Export profile (phases + per-frame steps) in the console and the dev
   `exportLog`; `npm run e2e:export` benchmark on a copy of a real project.

## Next

- UI: progress shows phase, elapsed, remaining time and speed; settings are
  remembered; finished card shows real size and time and can open the file;
  plain names instead of "WebCodecs"/"Sidecar".
- WebCodecs engine output is full range (encoder choice). Re-encoding would be
  needed to change it; the FFmpeg engine already writes limited range.
- FFmpeg engine: x264 runs after the frame loop (~18 s per minute of video).
  Options: GPU encoder (NVENC on this machine) as a "fast" choice, or encoding
  while frames render.
- Wet Bounce for export processes the whole track even when exporting a slice.
