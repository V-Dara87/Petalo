# 04: Scan one Plugin per process; keep skipped and unstable Plugins

**What to build:** The scan checks each Plugin bundle in its own child process with a 30 second limit. A bundle that crashes, hangs or fails is returned as skipped with a reason, and a Plugin that crashed is marked unstable in the scan cache. The rest of the list is unaffected.

**Blocked by:** 03

**Status:** done

- [x] A Plugin that crashes while scanning does not stop the scan; the others are listed
- [x] A Plugin that takes longer than 30 seconds is skipped with a timeout reason
- [x] Skipped Plugins are returned with their path and reason
- [x] A crashed Plugin is stored as unstable and stays marked across restarts until retried
- [x] The total scan time with many Plugins does not hit a single global limit

## Result

Each bundle is probed by the same executable running the internal `scan-one` command, with a per-bundle timeout (default 30 s, `--per-plugin-timeout-ms`) and no global scan deadline. A probe that exits non-zero, times out or reports no usable class becomes a `failed` entry with a reason instead of affecting the other bundles. `vstScanCache` keeps those paths in `unstable` across restarts (keyed by path) and clears a mark only when `retryVstPlugin` probes that bundle successfully. On this machine `SideKick2 (64).vst3` is reported as skipped with a reason while the other 11 classes are returned.
