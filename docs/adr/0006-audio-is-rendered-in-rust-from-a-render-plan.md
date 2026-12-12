# Audio Is Rendered in Rust From a Render Plan

Status: proposed

The webview no longer produces audio samples for the VST Host. It builds a Render Plan (which source file plays where, from which offset, at which speed and gain) and Rust decodes, mixes and writes the audio. The timing rules (audible windows, linked clips, transitions, track volume) stay in JS, so their meaning does not change; only decoding and mixing move. This is the first piece of a Rust audio engine that will later also play the timeline in real time, record and compute waveforms.

We chose this because moving audio through WebView2 does not hold up for real projects. A five-minute track is about 113 MB of float audio: `plugin-fs` `writeFile` stalled the page for about 50 s and then killed it, and even 4 MB raw-body chunks (about 6 s per write) left the WebView2 browser process disconnecting when a second bounce ran while a wet file was loaded for playback.

## Considered Options

- Keep mixing in the webview and write in chunks: rejected. It survives a single bounce, but the browser process still dies under repeated bounces with playback, and every future audio feature (recording, waveforms, live Inserts) would hit the same limit.
- Port all audio logic to Rust at once, including the timing rules: rejected for now. It duplicates rules that preview still uses in JS, and a mismatch would make preview and export sound different.
- Rewrite the app natively (Rust UI and renderer): rejected. Much larger cost, and it would lose the web-based scripting and UI that make the editor flexible.

## Consequences

- Webview ↔ Rust traffic for audio is a few kilobytes of JSON per render instead of tens or hundreds of megabytes.
- Two mixers exist until export audio also moves to Rust: JS `mixdownAudio` and Rust `render_plan`. A parity test keeps them in step.
- Speed changes use one time-stretch implementation per side until they converge; the parity tolerance for speed ≠ 1 is looser.
- The `petalo-audio` crate has no Tauri types, so the CLI, MCP tools and tests can render audio without the app.
