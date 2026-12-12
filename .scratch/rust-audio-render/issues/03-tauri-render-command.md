# 03: Tauri command render_track_audio

**What to build:** `render_track_audio(plan, outPath, sessionId)` in the app crate. Validates every `sourcePath` (absolute, exists, no `..`) and that `outPath` is inside `<app data>/vst-cache`, runs `render_plan` off the main thread, emits progress events, and can be cancelled through the existing process registry.

**Blocked by:** 02

**Status:** ready-for-agent

- [ ] An `outPath` outside the cache folder, or a relative/`..` source path, is rejected before any work
- [ ] Cancelling stops the render and deletes the partial file
- [ ] Progress events reach the webview with the session id
- [ ] The bundled ffmpeg sidecar is used (dev and installed builds)
