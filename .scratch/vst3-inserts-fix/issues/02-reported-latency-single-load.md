# 02: Use the Plugin's reported latency and load each Plugin once

**What to build:** Read latency from the Plugin itself and delete the impulse probe. A Plugin is created once per job, so editor, state capture and bounce no longer load a second throw-away copy.

**Blocked by:** 01

**Status:** done

- [x] Latency in the process result equals the Plugin's reported value; when it is unavailable the value is 0 and a warning is returned
- [x] No second Plugin instance is created for any command
- [x] Wet Bounce alignment is unchanged for Plugins with known latency
- [x] Opening an editor and capturing state are measurably faster than before

## Result

`backend.rs` reads `IAudioProcessor::getLatencySamples` from the single instance it already loaded; the impulse probe and its throw-away instance are gone, and `cmd_state` no longer re-loads for a round-trip comparison. A two-insert chain (OTT + autochroma) reported `latencySamples: 2` (OTT's own 2 samples plus autochroma's 0) and aligned the output with it. State capture for OTT completed in 54 ms with one load.
