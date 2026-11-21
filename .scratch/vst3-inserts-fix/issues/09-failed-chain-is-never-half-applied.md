# 09: A failed Insert Chain falls back to dry and export asks first

**What to build:** If any Insert in a track's chain fails to bounce, the whole chain fails: preview plays the dry track and the status dot turns red with the error. Export lists every track whose Insert Chain failed and lets the author choose "export anyway" or "cancel". A single failed Plugin is never skipped silently.

**Blocked by:** None (can start immediately)

**Status:** done

- [x] One failing Insert makes the whole track play dry in preview, with a red dot and the message
- [x] Export with failed chains shows the track names and two choices
- [x] Choosing cancel exports nothing; choosing export anyway uses dry audio for those tracks only
- [x] Tracks with working chains are unaffected
- [x] The failed-track report is tested

## Result

A failing Insert fails the whole chain: the host exits with an error, the app deletes the partial wet file so it can never become a cache hit, and the track falls back to dry audio with a red status dot and "Insert chain failed - this track plays dry." in the mixer strip. Export collects `failedTrackIds`, shows a pre-flight listing those track names plus "Cancel export" / "Export anyway with dry audio", and only the chosen path continues; tracks with working chains are unaffected. `failedInsertTrackNames` is unit-tested.
