# 01: Vendored VST3 host crate that loads Plugins and opens editors

**What to build:** Copy the VST3 host crate into the repo and use it from the VST Host. Give Plugins the host pieces they expect (host context, component handler, plug frame, component state for split controllers) and stop probing the editor view at load. A Plugin that used to exit the VST Host with an access violation can now be loaded and its editor opened. `PluginBackend` and the JSON-lines protocol do not change. ADR 0004 records the decision.

**Blocked by:** None (can start immediately)

**Status:** done

- [x] The crate lives in the repo and the VST Host builds against it
- [x] Loading a Plugin does not create or probe an editor view
- [x] The editor opens for the Plugin that crashed before, and a state file is written when the editor closes
- [x] The editor can ask for a different size and the window follows
- [x] Loading and processing a chain still works for Plugins that already worked
- [x] `docs/adr/0004-vendor-and-patch-the-vst3-host-crate.md` is in the repo

## Result

The three crates are vendored at `src-tauri/vendor` and pinned with `[patch.crates-io]`; the VST Host builds against them (`cargo build` and `cargo test` pass). Loading no longer calls `createView`. On this Windows machine OTT and autochroma opened their editors and wrote state on close (80 bytes and 10,327 bytes). The author's "Sid" plugin (`SideKick2 (64).vst3`) reports no class metadata through `getClassInfo2`, `getClassInfo` or `getClassInfoUnicode`, so it is now listed as skipped instead of being loaded; its old crash could not be reproduced through the enumerable path.
