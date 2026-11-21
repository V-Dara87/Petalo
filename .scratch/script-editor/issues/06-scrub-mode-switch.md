# 06: Scrub Mode switch

**What to build:** A Scrub Mode switch in the Script Editor toolbar (with a shortcut). While it is on, a plain drag on a number scrubs it, just like Alt+drag; while it is off, a plain drag selects text as usual. The toolbar shows clearly which mode is active.

**Blocked by:** 05 (Scrub numbers with Alt+drag)

**Status:** implemented — needs manual check (feel of a plain drag; clicking a number in Scrub Mode puts the caret there; the shortcut on a Japanese keyboard)

- [x] A toolbar switch and a shortcut toggle Scrub Mode, and the active mode is visible
- [x] With Scrub Mode on, a plain drag on a number scrubs it (same rules as Alt+drag)
- [x] With Scrub Mode off, a plain drag selects text, even across a number
- [x] Alt+drag scrubs in both modes
- [x] Scrub Mode state is remembered while the Script Editor stays open