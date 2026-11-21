Triage label (to apply on publish): `ready-for-agent`

# Script Editor: a real, app-aware code editor

## Problem Statement

The Script Editor is a modal with a plain text box and a line-number gutter. It has no syntax colours, no completion and no inline help, so the author edits scripts in another app (VS Code) and switches back to see the result. The author is too lazy to switch apps, and also wants coding-support UI that only this app can provide, such as dragging a number in the code and watching the preview follow. The modal also covers the preview, so the author cannot edit and watch at the same time.

## Solution

The Script Editor becomes a real code editor built on CodeMirror 6, with app-specific features written as our own extensions:

- Syntax colours for JS/JSX, line numbers, and the save-and-compile flow the author already knows.
- Syntax errors appear immediately as wavy underlines while typing. Compile errors appear on save, as before, now also inline.
- Scrub: drag a number (Alt+drag, or a plain drag in Scrub Mode) or click a colour swatch next to a `#rrggbb` colour, and the preview follows while the file is auto-saved.
- The Script Editor can be shown as a dock tab next to the preview, or as the existing modal. Several Scripts can be open as editor tabs; a given Script is open in only one place at a time.
- External changes to the file (VS Code, AI tools) reload silently when nothing is unsaved, and ask when something is.
- Later: SDK completion and hover, and member completion for `props.<reference>.`.

The "Open in VS Code" action stays. Unsaved code never runs in the preview.

## User Stories

1. As an author, I want JS and JSX coloured by syntax, so that I can read my script at a glance.
2. As an author, I want line numbers, so that I can match errors to lines.
3. As an author, I want Ctrl+S to save and compile the Script exactly as today, so that my habits still work.
4. As an author, I want the editor to ask before discarding unsaved changes when I close it, so that I never lose work.
5. As an author, I want Esc and the backdrop to close the modal through the same unsaved-changes check, so that closing is safe.
6. As an author, I want Tab to indent instead of leaving the editor, so that typing code feels normal.
7. As an author, I want Japanese (and other IME) input to work correctly in comments and strings, including the underlined composition text, so that I can write in my own language.
8. As an author, I want a syntax error to get a wavy underline as soon as I type it, so that I notice a missing bracket before saving.
9. As an author, I want hovering an underline to show a plain explanation of the error, so that I understand it.
10. As an author, I want compile errors after a save to be underlined inline as well as marked on the line number, so that I see them where they are.
11. As an author, I want a failed save to jump to the first bad line, as today, so that I do not hunt for it.
12. As an author, I want the red line numbers to keep working, so that the existing signal is not lost.
13. As an author, I want unsaved code never to run in the preview, so that the preview always shows what is on disk.
14. As an author, I want the file on disk to be the source of truth, so that VS Code and AI tools can edit the same Script.
15. As an author, I want the editor to reload silently when the file changed on disk and I have no unsaved edits, so that external edits just appear.
16. As an author, I want to be asked "reload or overwrite" when the file changed on disk and I have unsaved edits, so that I decide which version wins.
17. As an author, I want my cursor and scroll position kept as well as possible after a silent reload, so that I do not lose my place.
18. As an author, I want to Alt+drag over a number in my code to change it, so that I can tune values by feel.
19. As an author, I want the preview to follow while I drag a number, so that I see the effect immediately.
20. As an author, I want Shift to make the drag step ten times larger and Ctrl ten times smaller, so that I can move coarsely or finely.
21. As an author, I want the number to keep the precision it was written with (an integer stays an integer, `2.5` moves in tenths), so that the code stays tidy.
22. As an author, I want Ctrl (fine) to be able to add one more digit of precision, so that I can fine-tune past what was written.
23. As an author, I want negative numbers to scrub correctly, so that values can cross zero.
24. As an author, I want the cursor to show it can scrub while Alt is held over a number, so that I know the feature is available.
25. As an author, I want a whole drag to count as one undo step, so that Ctrl+Z returns to the value before the drag.
26. As an author, I want numbers inside comments and strings not to scrub, so that I never change text by accident.
27. As an author, I want parts of expressions and values that come through variables not to scrub, so that only literal numbers are affected.
28. As an author, I want a Scrub Mode switch (button and shortcut) that makes a plain drag on a number scrub, so that I do not need to hold Alt.
29. As an author, I want a plain drag to select text normally when Scrub Mode is off, so that selecting text is never hijacked.
30. As an author, I want Scrub Mode to be visible in the toolbar, so that I know which mode I am in.
31. As an author, I want a small colour swatch next to every `#rrggbb` colour, so that I can see colours in the code.
32. As an author, I want clicking a swatch to open the existing colour picker, so that I use the control I already know.
33. As an author, I want picking a colour to rewrite the text and update the preview as I pick, so that I see the colour in use.
34. As an author, I want auto-save during Scrub to happen every ~100 ms while I drag and once more when I release, so that the preview follows without flooding the disk.
35. As an author, I want an auto-save during Scrub never to leave a syntax error behind, so that the preview does not break mid-drag.
36. As an author, I want Scrub to stop auto-saving and ask me after the drag if the file changed on disk during the drag, so that I do not overwrite an external edit.
37. As an author, I want Scrub to be unavailable (not misleading) when a Script cannot be saved, so that I understand why nothing updates.
38. As an author, I want the Script Editor as a dock tab next to the preview, so that I can edit and watch at once.
39. As an author, I want the Script Editor still available as a modal, so that I can open it large when I want.
40. As an author, I want opening a Script already open somewhere to focus it there, so that I never have two editing states for one Script.
41. As an author, I want an action to move an open Script between the dock tab and the modal, so that I can change my layout without losing edits.
42. As an author, I want several Scripts open as editor tabs, so that I can switch between them.
43. As an author, I want an unsaved dot on a tab, so that I can see which Scripts have unsaved changes.
44. As an author, I want closing a tab with unsaved changes to ask first, so that tab closing is as safe as modal closing.
45. As an author, I want my open editor tabs to survive switching dock layouts, so that a layout change does not close my work.
46. As an author, I want SDK completion and hover for the scripting API, so that I can use it without reading the docs.
47. As an author, I want completion after `props.<reference>.` to list the methods of that reference, so that I can use references without guessing.
48. As an author, I want "Open in VS Code" to stay, so that I can still use a full editor for heavy work.
49. As a maintainer, I want the editor core to be a replaceable dependency with all app-specific features as our own extensions, so that changing the core later does not mean rewriting features.
50. As a maintainer, I want the Scrub text logic and the editor session rules to be pure functions, so that they can be tested without the UI.
51. As a maintainer, I want the editor and its glossary terms (Script Editor, Scrub, Scrub Mode) recorded in `CONTEXT.md`, so that future work uses the same words.

## Implementation Decisions

- **Editor core.** CodeMirror 6 replaces the plain text box (ADR 0005). It is bundled with the app. All app-specific behaviour (Scrub, swatches, diagnostics, completion) are our own extensions, so the core stays replaceable.
- **Placement.** The Script Editor can be a dock tab (like the preview and Scene View tabs) or the existing modal. One Script is open in one place only; opening it again focuses it; a move action transfers it between tab and modal without losing unsaved edits. Several Scripts can be open as editor tabs. There is no file tree and no `import` navigation.
- **Save and compile.** Unchanged for typing: Ctrl+S writes the file and then compiles. Unsaved code never runs in the preview. The red line numbers and the jump to the first bad line stay.
- **Diagnostics.** While typing, only syntax errors are shown, from the parser alone (nothing is executed), as wavy underlines with a hover message that reuses the existing error explanations. Compile errors appear after a save, both inline and on the line number. The existing error-info logic is extended rather than replaced.
- **External changes.** If the file changed on disk and there are no unsaved edits, the editor reloads silently and keeps the cursor and scroll as well as it can. If there are unsaved edits, the author is asked to reload or overwrite. This replaces the current behaviour of only refusing the save.
- **Session rules (pure).** The editor session is a state machine that takes events (edit, save, external change, open, move to tab or modal, close, Scrub tick, Scrub end) and returns the next state and any required action (reload, prompt, write). It owns: dirty state, one-place-per-Script, the external-change decision, and the auto-save throttle during Scrub.
- **Scrub scope.** Number literals and `#rrggbb` colour strings only. Not scrubbed: numbers in comments or strings, parts of expressions, values coming through variables, exponent notation, and colours in other forms (`#rgb`, `#rrggbbaa`, `rgb()`, named). Targets are found with the syntax tree, never with text patterns alone.
- **Scrub behaviour.** Alt+drag over a number scrubs it; Shift is 10x and Ctrl is 0.1x of the base step. The base step follows the precision the literal was written with (integer: 1; one decimal: 0.1; and so on); the fine step may add one digit of precision. Negative numbers and crossing zero work. A drag is one undo step.
- **Scrub Mode.** A toolbar switch (and a shortcut) makes a plain drag on a number a Scrub; with it off, a plain drag selects text. Alt+drag always scrubs.
- **Colour swatches.** A swatch sits next to each `#rrggbb`. Clicking opens the existing colour picker; changing the colour rewrites the text and auto-saves like a Scrub.
- **Auto-save during Scrub.** The file is saved about every 100 ms while dragging (trailing, throttled) and once more on release, so the preview follows. Editing a number or a `#rrggbb` colour cannot create a syntax error. If the file changed on disk during a drag, auto-save stops and the author is asked after the drag.
- **Completion (last).** SDK completion and hover use the existing SDK type definitions through a TypeScript worker attached to the editor. Member completion after `props.<reference>.` uses the Script's declared `static props`. References themselves stay Inspector-bound (drag-and-drop slots); the code editor does not bind them.
- **Unchanged.** "Open in VS Code", Script files on disk with hot reload, and the Inspector. No schema or project-file change.

## Testing Decisions

- **What makes a good test:** assert external behaviour only. Given a text and a position, what does Scrub return? Given a session and an event, what is the next state and action? Not which editor calls were made.
- **Seams (two new, one existing):**
  1. The Scrub engine: a pure module that finds the Scrub target at a position and applies a drag amount with modifiers.
  2. The editor session rules: a pure module (state plus event gives next state plus action).
  3. The existing error-info module, extended for parser-only syntax errors and inline compile errors.
- **Scrub cases:** integer, decimal, negative, crossing zero; Shift and Ctrl steps and the extra fine digit; one drag equals one change set; number inside a comment or a string is not a target; number inside an expression part or behind a variable is not a target; exponent notation is not a target; `#rrggbb` is a target, `#rgb` and `#rrggbbaa` are not; result is never a syntax error for a number or colour edit.
- **Session cases:** external change with no edits reloads; with edits asks; one Script open in two places is refused and focuses the first; moving between tab and modal keeps unsaved edits; auto-save throttle (at most about one write per 100 ms during a drag, plus a final one on release); external change during a drag stops auto-save and asks after the drag; closing with unsaved edits asks.
- **Diagnostics cases:** syntax error positions map to lines and columns; the explanation text is chosen from the existing explanations; compile error blocks map to inline ranges.
- **Prior art:** the existing pure-engine tests such as the gizmo engine tests and the error-info tests.
- **UI wiring** (extensions, dock tab, toolbar) gets no unit tests; it is checked by hand: IME input in Japanese, Alt+drag feel, the preview following a drag, silent reload after an edit in VS Code.

## Out of Scope

- A file tree, multi-file navigation, `import` navigation or refactoring across files.
- Scrubbing expression parts, variables, exponent notation, or colours in other forms.
- Running unsaved code in the preview.
- Binding references from code (references stay Inspector slots).
- Native 3D / shared Three.js stage (parked; see its own notes).
- Replacing the editor core or building one from scratch.
- AI editing inside the editor.
- A change to the Inspector, project files or schema.

## Further Notes

- Decisions: ADR 0005 (CodeMirror 6, unsaved code never runs, Scrub auto-saves). Terms: Script Editor, Scrub, Scrub Mode (see `.scratch/script-editor/notes.md`; merge into `CONTEXT.md`).
- Assumption to confirm: the dock tab is the default place a Script opens in; the modal is reached with a move action. This was not decided explicitly.
- Delivery order, as tickets: foundation first, then diagnostics and external changes, then dock, then Scrub (numbers, Scrub Mode, colours), then completion. Dock and Scrub can be swapped since Scrub is the main goal.
- Manual checks still needed on a real machine: Japanese IME composition, Khmer text, Alt+drag feel, and the preview following a drag.