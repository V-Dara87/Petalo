Status: decided, not implemented

# Script Editor: a real, app-aware code editor

Outcome of a design-tree interview. These notes are the starting point for the work.

## Problem

The Script Editor is a modal with a plain `<textarea>`: no syntax colours, no completion, no inline help. The author is too lazy to switch to another app to edit scripts, and wants coding-support UI that only this app can provide.

## Facts found in the code

- `ScriptEditorModal.jsx`: `<textarea>` plus a hand-made line gutter (`LINE_HEIGHT_PX = 18`). Ctrl+S writes the file and then compiles. Errors from `scriptErrorInfo` mark red line numbers; a failed save jumps to the first bad line. Esc and the backdrop go through a dirty check.
- `ideLauncher` can already open the project folder in VS Code. Scripts are files on disk and hot-reload.
- A save is refused when the file changed on disk since it was loaded.
- `blahblah-sdk/index.d.ts` and `ambient.d.ts` hold type definitions that completion can reuse.
- Entity and asset references are declared in `static props` (`{ type: 'entity' }`) and bound in the Inspector by drag and drop (ID stored there). The code never contains an entity name, so references are not a code-editor concern.

## Decisions

- Core: CodeMirror 6; app-specific features are our own extensions (see ADR 0005).
- Placement: both a dock tab (like the preview and Scene View tabs) and the existing modal. One script is open in one place only; the "open in modal" action moves it. Several scripts can be open as editor tabs. No file tree, no `import` navigation.
- Priority: 1) Scrub, 2) better error display, 3) SDK completion and hover. Reference features were dropped.
- Scrub: applies to number literals and `#rrggbb` strings only (not expression parts or values coming through variables).
  - Alt+drag over a number scrubs it; Shift is x10, Ctrl is x0.1.
  - A Scrub Mode switch (toolbar button and shortcut) makes a plain drag on a number scrub; with the mode off, a plain drag selects text.
  - A small colour swatch sits next to every `#rrggbb`; clicking it opens the existing colour picker.
  - While dragging, the file is saved automatically (about every 100 ms) and the preview follows.
- Compile and errors: unsaved code never runs. While typing, syntax errors (parser only) show immediately as wavy underlines with a hover message (reuse `explainErrorText`). Compile errors appear on save, keeping the red line numbers and the jump to the first bad line.
- External changes: reload silently if there are no unsaved edits; otherwise ask (reload or overwrite).

## Delivery order

1. Foundation: replace the `<textarea>` with CodeMirror 6, still in the modal. JS/JSX colours, line numbers, save and compile, red line numbers and jump, live syntax errors, external-change handling.
2. Dock: dock tab, one place per script, several scripts as tabs. (Can be swapped with phase 3, since Scrub is the main goal.)
3. Scrub: Alt+drag, Scrub Mode, colour swatches and picker, auto-save while dragging.
4. Completion: SDK completion and hover from the existing type definitions, including `props.target.` members.

## Glossary additions (merge into `CONTEXT.md`)

I could not see a `CONTEXT.md` in the packed code, so nothing here overwrites one. If the repo already has it, merge these terms; if not, create it with them.

- **Script Editor**: the editor in which an author edits a Script file. It can be shown as a dock tab or as a modal; a given Script is open in only one of them at a time.
- **Scrub**: changing a number literal or a `#rrggbb` colour in the code by dragging it (or its swatch), with the preview following.
- **Scrub Mode**: a Script Editor switch that makes a plain drag on a number a Scrub instead of a text selection. Alt+drag always scrubs.