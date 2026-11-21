# 05: Picker and Settings show instruments, skipped and unstable Plugins

**What to build:** The Plugin picker lists effects normally and puts Instruments in a collapsible section, greyed out, with a warning that they are not supported yet. Plugins that crashed before show a warning but can still be added. Settings > Audio > Plugins lists skipped Plugins with their reasons and has a retry button that clears the unstable mark and rescans that Plugin.

**Blocked by:** 03, 04

**Status:** done

- [x] Instruments appear in a folded section, greyed out, with a warning, and cannot be picked
- [x] An unstable Plugin shows "crashed last time" and can still be added
- [x] Skipped Plugins and their reasons are visible in Settings
- [x] Retry on a Plugin rescans it and clears the unstable mark when it works
- [x] The "No effects found" message is shown only when the scan really found none

## Result

`PluginPicker` lists effects normally, puts every non-effect category into a folded, greyed section with a warning, marks an unstable Plugin with "crashed last time" while keeping it pickable, and only shows "No effects found" after a completed scan found nothing. Settings > Audio > Plugins lists each skipped Plugin with its reason and a Retry button that rescans that one bundle and clears or re-sets its unstable mark. The scan summary separates effects from instruments.
