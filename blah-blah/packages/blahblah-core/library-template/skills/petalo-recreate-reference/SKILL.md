---
name: petalo-recreate-reference
description: Recreates the look of a Reference (an example image or video moment, such as a title card, caption or emphasis effect) as a Petalo Script. Use when the user shows an example and asks for something that looks like it.
---

# Recreate a Reference

Follow `{{LIBRARY}}/RULES.md` for the whole session.

A Reference is only studied. Build the result from shapes, text, motion and the user's own media; the Reference's own pictures, logos and characters stay outside the project.

## Steps

1. **Study the Reference.** For an image, open it. For a video moment, `bb reference frame --file <video> --time <sec> --out ref.png` (several times across an animation). Write a look list: position and size as fractions of the frame, font weight and size relative to frame height, colours as hex, outline and shadow, and how it enters, holds and leaves (with seconds). Done when every item on the list has a value.
2. **Reuse first.** `bb catalog` and open CATALOG.md to see the samples. If a Script is close, `bb catalog import <Name>` and adjust its props. Otherwise `bb script new <Name> --type canvas` and write it, with every text and colour as a prop and every moment as a cue (`cue.progress('appear', 0.4, 1)`; `bb cue set`) so it can be reused. Done when `bb script check scripts/<file>` passes.
3. **Place it.** `bb entity add --name <label> --script <Name> --track <id> --start <sec> --duration <sec> --props '<json>'`.
4. **Compare, at most 3 rounds.** Each round: `bb render frame --time <sec> --out attempt-<n>.png` (the app open on the project), view it next to the Reference, list the differences from biggest to smallest, and fix the biggest ones. For motion, compare frames at entrance, +0.25 s, +0.5 s and the hold. Done when the look list matches, or after round 3.
5. **Hand over.** Show the user the Reference and your last attempt side by side, with any differences left. After round 3, ask which direction to take instead of guessing again.
6. **Offer the Library.** Ask whether to keep it for other videos. On yes: `bb script promote <Name> --description "<what it shows, when to use it>"`, show `bb library diff`, and run `bb library accept -m "<why>"` after their yes.
