# 03: Scan finds every Plugin in the standard and custom folders

**What to build:** Scanning always includes the standard folders (`%CommonProgramFiles%\VST3` and `%LOCALAPPDATA%\Programs\Common\VST3`) plus the author's folders, searches each 4 levels deep, matches `.vst3` case-insensitively, and returns each Plugin's vendor and whether it is an effect or an instrument.

**Blocked by:** 01

**Status:** done

- [x] Adding a custom folder keeps the standard folders in the scan
- [x] A Plugin inside a vendor sub-folder up to 4 levels deep is found; deeper is not
- [x] A Plugin in the per-user folder is found even though `HOME` is not set
- [x] `.VST3` and `.vst3` are both found
- [x] Each Plugin reports a vendor and an effect-or-instrument category
- [x] Folder discovery is tested against a temporary folder tree

## Result

`scan` always merges the standard folders (`%CommonProgramFiles%\VST3`, `%LOCALAPPDATA%\Programs\Common\VST3`) with every `--dir`, walks each root 4 levels deep, matches `.vst3` case-insensitively, and reads vendor/version/sub-category from `IPluginFactory2`, with `getClassInfo` and `getClassInfoUnicode` fallbacks. On this machine the scan found 11 classes across 10 bundle paths in 1.8 s, including plugins inside `Glitch_2_1_5_Windows_Free/`, `iZotope/` and `Spitfire Audio/`. Folder discovery is covered by `backend::tests` against a temporary tree.
