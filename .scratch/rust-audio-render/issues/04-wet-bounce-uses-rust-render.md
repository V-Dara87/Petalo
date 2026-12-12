# 04: Wet Bounce and editor monitor use the Rust render

**What to build:** `bounceTrackFx` builds a Render Plan and calls `render_track_audio` instead of `mixdownAudio` + `encodeWavFloat32` + chunked writes. The editor's 20 s monitor piece is rendered the same way. Remove `write_vst_cache_chunk` and its JS caller when nothing uses them.

**Blocked by:** 01, 03

**Status:** done

- [x] No audio samples are sent from the webview for a bounce or an editor monitor (check: no IPC call with a body over 1 MB during `npm run e2e:vst`)
- [x] The cache key and failure behaviour (dry fallback, red dot, export prompt) are unchanged
- [x] `write_vst_cache_chunk` is gone

## Result

`dryTrackPlan` builds the plan from the whole project and keeps this track's audio, which also fixes two old bounce bugs: transitions were not crossfaded, and a linked audio clip lost its parent video's window and speed. The serialized plan is part of the cache key. Editor monitor uses the same path. `write_vst_cache_chunk` removed; the only IPC for audio is the plan JSON and the result paths.
