# 08: SDK completion and hover

**What to build:** Typing in a Script offers completion for the scripting API (the functions and classes of the SDK), and hovering a name shows its description and type. This uses the existing SDK type definitions through a TypeScript worker attached to the editor.

**Blocked by:** 01 (CodeMirror 6 replaces the plain text box)

**Status:** implemented — needs manual check (install `typescript@^5` and `@codemirror/autocomplete`; completion list and hover in the real editor; first-open responsiveness)

- [x] Typing the start of an SDK function or class offers it in a completion list, with its type
- [x] Hovering an SDK name shows its description and type
- [x] Completion works in JSX and in plain JS Scripts
- [x] The SDK type definitions are the ones that ship with the app (no network)
- [x] The editor stays responsive while the worker loads

Note: TypeScript 7 (the native port) has no JS language-service API, so the worker needs `typescript@^5` (verified on 5.9.3).