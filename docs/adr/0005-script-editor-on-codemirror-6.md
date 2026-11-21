# Script Editor Is Built on CodeMirror 6

Status: accepted

The Script Editor was a modal with a plain `<textarea>` and a line-number gutter. We decided to make it a real code editor with features that only this app can offer (drag a number or colour in the code and watch the preview follow). Its core is CodeMirror 6; every app-specific feature is our own CodeMirror extension. Unsaved code never runs in the preview: the script is compiled when it is saved. The exception is Scrub, which saves automatically (about every 100 ms while the drag lasts) so the preview follows the drag.

## Considered Options

- Keep the `<textarea>`: rejected, because inline widgets (number handles, colour swatches) cannot be anchored to text in a textarea.
- Monaco: rejected. It is heavy (several MB), its inline widgets are harder to build, and its main strength (TypeScript language service) serves the lowest-priority feature (SDK completion).
- Write the editor core ourselves: rejected. The code volume is small, but the long tail is not: IME composition (Japanese, Khmer), selection, clipboard, undo, accessibility, and keeping inline widgets anchored while text changes. Each bug would have to be found and verified on real machines by the author.
- Ace: rejected, because its extension model is weak.

## Consequences

- The core is a replaceable dependency. App-specific features live in our extensions, so swapping the core later does not mean rewriting them.
- SDK completion and hover (lowest priority) later need a TypeScript worker attached to CodeMirror, using the existing `@blahblah/sdk` type definitions.
- Scrub writes the script file repeatedly while dragging, so file watchers (VS Code, hot reload) see many small writes. Changing a number or a `#rrggbb` colour cannot cause a syntax error, which keeps this safe.
- While typing, only syntax errors (parser only, nothing is executed) show immediately. Compile errors still appear on save.
- An external change to the file reloads silently when there are no unsaved edits, and asks when there are.