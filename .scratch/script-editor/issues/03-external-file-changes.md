# 03: External file changes reload or ask

**What to build:** When the Script file changes on disk (VS Code, an AI tool) while the editor is open: if the author has no unsaved edits, the editor reloads silently and keeps the cursor and scroll as well as it can; if there are unsaved edits, it asks "reload or overwrite". This replaces today's behaviour of only refusing the save. The decision rules live in a pure editor-session module with tests.

**Blocked by:** 01 (CodeMirror 6 replaces the plain text box)

**Status:** implemented — needs manual check (edit in VS Code while the editor is open)

- [x] Changing the file in another editor while the Script Editor is open (no unsaved edits) updates the editor silently
- [x] The cursor and scroll position are kept as well as possible after a silent reload
- [x] With unsaved edits, the author gets a clear choice: reload (discard mine) or overwrite (keep mine)
- [x] Choosing overwrite saves the author's version and compiles; choosing reload shows the disk version
- [x] The editor-session module is pure: given a state and an event (edit, save, external change) it returns the next state and an action
- [x] Tests cover: external change with and without unsaved edits, save after an external change, and repeated external changes