# 03: Tauri command render_track_audio

**What to build:** `render_track_audio(plan, outPath, sessionId)` in the app crate. Validates every `sourcePath` (absolute, exists, no `..`) and that `outPath` is inside `<app data>/vst-cache`, runs `render_plan` off the main thread, emits progress events, and can be cancelled through the existing process registry.

**Blocked by:** 02

**Status:** done

- [x] An `outPath` outside the cache folder, or a relative/`..` source path, is rejected before any work
- [x] Cancelling stops the render and deletes the partial file
- [x] Progress events reach the webview with the session id
- [x] The bundled ffmpeg sidecar is used (dev and installed builds)

## Result

`render_track_audio(plan, outPath, sessionId)` in `src-tauri/src/lib.rs`: validates sources and the cache-folder target, resolves the bundled ffmpeg next to the app executable, runs on a blocking thread, emits `audio-render-progress`, and `cancel_process(sessionId)` cancels it (partial `.part` file removed).
