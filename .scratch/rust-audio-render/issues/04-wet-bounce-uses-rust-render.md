# 04: Wet Bounce and editor monitor use the Rust render

**What to build:** `bounceTrackFx` builds a Render Plan and calls `render_track_audio` instead of `mixdownAudio` + `encodeWavFloat32` + chunked writes. The editor's 20 s monitor piece is rendered the same way. Remove `write_vst_cache_chunk` and its JS caller when nothing uses them.

**Blocked by:** 01, 03

**Status:** ready-for-agent

- [ ] No audio samples are sent from the webview for a bounce or an editor monitor (check: no IPC call with a body over 1 MB during `npm run e2e:vst`)
- [ ] The cache key and failure behaviour (dry fallback, red dot, export prompt) are unchanged
- [ ] `write_vst_cache_chunk` is gone
