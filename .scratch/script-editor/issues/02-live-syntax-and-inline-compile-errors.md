# 02: Live syntax errors and inline compile errors

**What to build:** While typing, a syntax error gets a wavy underline right away, and hovering it shows a plain explanation (reusing the existing error explanations). Nothing is executed for this. After a save, compile errors are also underlined inline, in addition to the red line numbers and the jump to the first bad line.

**Blocked by:** 01 (CodeMirror 6 replaces the plain text box)

**Status:** implemented — needs manual check (hover tooltip look)

- [x] Typing a missing bracket or similar syntax error underlines it immediately, without saving
- [ ] Hovering an underline shows the explanation text; unknown errors fall back to the raw message
- [x] No script code is executed to find syntax errors
- [x] After a failed save, compile errors are underlined inline and also kept on the red line numbers
- [x] Fixing the error removes the underline without needing a save
- [x] Tests cover mapping of error positions to lines and columns, explanation selection, and compile error blocks to inline ranges