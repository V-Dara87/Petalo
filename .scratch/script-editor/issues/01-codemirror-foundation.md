# 01: CodeMirror 6 replaces the plain text box

**What to build:** Open a Script from the Inspector as today, in the modal, and edit it in a real code editor: JS/JSX syntax colours, line numbers, comfortable indentation (Tab indents), and Japanese IME input that works correctly. Everything the author already relies on keeps working exactly as before: Ctrl+S saves and compiles, a failed save marks the red line numbers and jumps to the first bad line, closing with unsaved changes asks first (Esc, backdrop, X), and the unsaved dot and rename field stay. Keep the save-and-compile logic in one place the new editor reuses, so later tickets do not copy it.

**Blocked by:** None (can start immediately)

**Status:** implemented — needs manual check (Japanese IME, Open in VS Code)

- [x] The modal edits the Script in CodeMirror 6, with JS and JSX syntax colours and line numbers
- [x] Ctrl+S saves and compiles exactly as before, and the Save button shows the same outcomes
- [x] A failed save shows the compile error box, marks the red line numbers and jumps to the first bad line
- [x] Closing with unsaved changes asks first (Esc, backdrop and X), and the unsaved dot still shows
- [ ] Japanese IME composition (underlined, unconfirmed text) works in comments and strings
- [x] Unsaved code is not run in the preview; only a save compiles
- [ ] "Open in VS Code" still works
- [x] The editor core is bundled with the app (no CDN)