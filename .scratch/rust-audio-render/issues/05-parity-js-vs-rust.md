# 05: Parity test, JS mixdown vs Rust render

**What to build:** A test that renders the same fixture tracks with JS `mixdownAudio` and with Rust `render_plan` and compares them.

**Blocked by:** 01, 02

**Status:** done

- [x] Speed 1 tracks: difference below −60 dBFS RMS
- [x] Speed ≠ 1 tracks: difference below −30 dBFS RMS (or the decision in 02 is revisited)
- [x] Transition crossfades are included in the fixture
- [x] Runs from one npm script and fails loudly when the tolerance is exceeded

## Result

`npm run e2e:audio-parity`: speed 1 with transitions −88.8 and −79.8 dBFS RMS difference; speeds 1/1.25/0.8 −89.0 dBFS. Lengths identical. Isolated single-sample differences up to 0.12 at a few clip edges (Web Audio's grain end rounding); not audible at these levels.
