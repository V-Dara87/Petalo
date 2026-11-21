# 05: Scrub numbers with Alt+drag

**What to build:** Hold Alt and drag over a number in the code to change it, and the preview follows. Shift makes the step ten times larger, Ctrl ten times smaller (and may add one digit of precision). The number keeps the precision it was written with, negative numbers and crossing zero work, and a whole drag is one undo step. The cursor shows it can scrub while Alt is over a number. Numbers in comments and strings, parts of expressions, values through variables and exponent notation are not scrubbed. While dragging, the file is auto-saved about every 100 ms and once more on release; if the file changed on disk during the drag, auto-saving stops and the author is asked after the drag. The Scrub text logic is a pure module with tests.

**Blocked by:** 01 (CodeMirror 6 replaces the plain text box), 03 (External file changes reload or ask)

**Status:** implemented — needs manual check (feel of the drag; preview following while the modal is open)

- [x] Alt+drag over `2.5` changes it in tenths and the preview follows the drag
- [x] An integer stays an integer; Shift is 10x, Ctrl is 0.1x with one extra digit of precision allowed
- [x] Negative numbers and crossing zero scrub correctly
- [x] One drag is one undo step
- [x] Numbers in comments or strings, parts of expressions, values behind variables, and exponent notation do not scrub
- [x] While dragging, the file is auto-saved about every 100 ms, and once more on release
- [x] If the file changed on disk during a drag, auto-save stops and the author is asked after the drag
- [x] Tests cover the Scrub engine (targets by syntax tree, steps, precision, undo grouping) and the auto-save throttle in the session module