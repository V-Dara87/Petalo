# 08: Wet Bounce cache follows Plugin updates and the size setting

**What to build:** The cache key includes each Plugin file's size and modified time, so updating a Plugin rebuilds the Wet Bounce. The cache is pruned to the size saved in Settings instead of a fixed 2048 MB.

**Blocked by:** None (can start immediately)

**Status:** done

- [x] Changing a Plugin file's size or modified time changes the cache key
- [x] The prune limit equals the Settings value, and changing the setting changes the limit
- [x] Existing caches are rebuilt once without errors
- [x] Covered by tests next to the existing cache-key tests

## Result

`fxCacheKey` now includes each Plugin's bundle path plus the inner `Contents/x86_64-win/<name>.vst3` size and modified time, so a Plugin update changes the key and invalidates old Wet Bounces. The prune limit is `vstCacheLimitBytes()`, read from the saved `vstCacheLimitMb` setting (default 2048, clamped 128-8192, editable in Settings). Both behaviours are covered by `fxChain.test.js` and `audioSettings.test.js`.
