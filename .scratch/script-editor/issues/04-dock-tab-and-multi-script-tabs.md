# 04: Script Editor as a dock tab, with several Scripts open

**What to build:** The Script Editor can be shown as a dock tab next to the preview (the default place), so the author can edit and watch at once, while the modal stays available. Several Scripts can be open as editor tabs, each with an unsaved dot. A given Script is open in only one place: opening it again focuses it, and a move action transfers it between the dock tab and the modal without losing unsaved edits. Closing a tab with unsaved changes asks first. Open tabs survive a dock layout change.

**Blocked by:** 01 (CodeMirror 6 replaces the plain text box), 03 (External file changes reload or ask)

**Status:** implemented — needs manual check (the dock tab opens beside the preview; Move to window and back keeps unsaved edits; tabs survive Reset Layout; dirty dot and close question on a tab)

- [ ] Opening a Script from the Inspector shows it in a dock tab beside the preview
- [x] Several Scripts can be open as tabs; each tab shows an unsaved dot when dirty
- [x] Opening an already-open Script focuses it instead of opening a second copy
- [x] A move action sends an open Script between the dock tab and the modal, keeping unsaved edits
- [x] Closing a tab with unsaved changes asks before discarding
- [x] Open tabs are kept when the dock layout changes
- [x] The one-place-per-Script and move rules are in the pure editor-session module, with tests (second open focuses the first; move keeps unsaved edits; close asks when dirty)