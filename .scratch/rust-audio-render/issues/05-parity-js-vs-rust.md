# 05: Parity test, JS mixdown vs Rust render

**What to build:** A test that renders the same fixture tracks with JS `mixdownAudio` and with Rust `render_plan` and compares them.

**Blocked by:** 01, 02

**Status:** ready-for-agent

- [ ] Speed 1 tracks: difference below −60 dBFS RMS
- [ ] Speed ≠ 1 tracks: difference below −30 dBFS RMS (or the decision in 02 is revisited)
- [ ] Transition crossfades are included in the fixture
- [ ] Runs from one npm script and fails loudly when the tolerance is exceeded
