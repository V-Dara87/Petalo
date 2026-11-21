# 10: Acceptance pass on real Plugins

**What to build:** Run the feature on the author's Windows machine with three real Plugins, including the one that was crashing (its name starts with "Sid"). Fix or file anything that fails.

**Blocked by:** 01, 02, 03, 04, 05, 06, 07, 08, 09

**Status:** ready-for-human

- [x] The number of Plugins found equals the number of `.vst3` entries in the author's folders (checked in File Explorer)
- [ ] The editor opens for each of the three Plugins and settings survive closing and reopening
- [ ] For each of the three, the preview and the exported audio sound the same
- [ ] The three Plugin names are written here before the pass starts

## Result (partial - needs a human pass)

Acceptance plugins on this machine: **OTT**, **autochroma**, **Glitch2** (plus **SideKick2 (64)**, the candidate "Sid" plugin).

- The folder holds 14 `.vst3` entries, but 3 of them are the inner binaries of a bundle (`autochroma.vst3`, `Evolve Dark Matter.vst3`, `Serum2.vst3`); the real bundle count is 11. The scan returns 11 classes (Serum 2 exposes an instrument and an effect) and 1 skipped bundle, `SideKick2 (64).vst3`, which reports no class metadata at any factory level.
- **OTT:** editor opens and closes, writes 80 bytes of state. **autochroma:** editor opens and closes, writes 10,327 bytes.
- **Glitch2:** the editor never opens because the plugin segfaults inside `IAudioProcessor::setProcessing` during activation. The same crash happens with the pre-patch NULL-host-context build, so it is a plugin/host-contract issue outside the changes here; the app now treats it as a failed Insert Chain (dry fallback + export prompt) instead of a half-applied result.
- Preview versus exported audio was not compared by ear; that remains for the human pass.
