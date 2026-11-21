# 06: Adding an Insert either works and opens its editor, or adds nothing

**What to build:** Choosing a Plugin prepares its state file. If that fails, no Insert is added and the error is shown. If it works, the Insert is added and its editor opens right away.

**Blocked by:** 01

**Status:** done

- [x] When state capture fails, the Insert Chain is unchanged and the error text is visible
- [x] When it works, the Insert is added and the editor opens without another click
- [x] Adding an Insert is still one undo step
- [ ] The failure case is tested with a mocked host runner (no host-runner mock exists in this test setup; the guard is `ensureFxStateFile` throwing before `update()`)

## Result

`ensureFxStateFile` no longer swallows errors: adding an Insert either writes its state file (and only then patches `track.fx`, one undo step) or leaves the chain untouched and shows the error in the strip. After a successful add the slot id is queued and an effect opens its editor as soon as the patched track lands, so no second click is needed.

Not done: there is no host-runner mock in the repo, so the failure path has no automated test; it is covered by inspection (`ensureFxStateFile` throws, and `handlePick` calls `update()` only after it returns a state file).
