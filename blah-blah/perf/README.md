# perf/ — benchmarks, in-app performance runs and E2E tests

Three tools that share one synthetic project generator. Use them to find out
*where* time goes before optimizing, and to prove an optimization worked (or
that a change did not make things slower).

| Command | What it runs | Needs the app? | Time |
|---|---|---|---|
| `npm run bench` | Pure timeline functions in Node (scene build, canvas draw on Skia, hit test, lasso query, drag preview) | No | ~30 s |
| `npm run perf:e2e` | Real Tauri app, real input: scroll, zoom, hover, lasso, drag, playback. Records fps, frame times, long tasks and main-thread time | Yes | ~1–2 min |
| `npm run e2e` | Functional E2E tests (timeline select, lasso, drag + undo, zoom, scroll sync; playback timecodes; transport buttons) | Yes | ~1 min |
| `npm run trace -- <trace.json>` | Summarize a trace from `perf:e2e --trace`: main-thread time by source file and by function | No | seconds |

`npm test` does not run any of these.

## Before running the app-based tools

- **Close Petalo.** The runner starts its own instance with WebView2 remote
  debugging switched on. A Petalo window that is already open shares its browser
  process with the new one, so the debugger never comes up.
- The runner uses `src-tauri/target/debug/app.exe`. After you change Rust code,
  build it again: `npm run perf:e2e -- --build` or `E2E_BUILD=1 npm run e2e`.
- If something is already serving `localhost:5173`, the runner uses it.
  Otherwise it starts Vite and stops it again at the end.
- A Petalo window opens and is driven by the script. Leave the mouse alone
  until it closes.
- Only tested on Windows (WebView2).

## Typical optimization loop

```sh
npm run bench -- --save-baseline                  # 1. record "before"
npm run perf:e2e -- --repeat 3 --save-baseline
# 2. change code
npm run bench                                     # 3. compare: every case shows now / baseline / change
npm run perf:e2e -- --repeat 3
npm run e2e                                       # 4. make sure nothing broke
```

Add `--check` to make a command exit with code 1 when something regressed
(bench: median more than 15% slower; perf:e2e: more than 25% worse). Use this
before a commit or in CI.

## Options

`npm run bench -- …`
- `--preset small,medium,large,huge` — project sizes (see `fixtures/syntheticProject.mjs`)
- `--filter draw` — run only the cases whose name contains this text
- `--save-baseline`, `--check`, `--threshold 0.1`

`npm run perf:e2e -- …`
- `--preset medium` — `small`, `medium`, `large` or `huge`
- `--scenario zoom,lasso` — scenarios are listed in `e2e/scenarios.mjs`
- `--repeat 3` — the median of three runs is reported; in-app numbers are noisy
- `--prod` — measure a production bundle. React's dev build is several times
  slower and makes render costs look bigger than they are. This mode builds
  with `vite build` and serves the result on :5173 with `vite preview`, so stop
  any running dev server first. Results are stored separately (`e2e-<preset>-prod`).
- `--trace` — also saves a DevTools trace per scenario to `perf/results/`.
  Run `npm run trace -- <file>` for a summary in the terminal
  (`--filter src/` shows only app code), or open the file in Chrome DevTools >
  Performance > Load profile to see every call.
- `--save-baseline`, `--check`, `--build`, `--port 9333`

## Finding the cause of a slow scenario

```sh
npm run perf:e2e -- --scenario playback --trace
npm run trace -- perf/results/trace-medium-playback-1.json --filter src/
```

The "Total time by function" table lists the components and functions that
used the most main-thread time, including the functions they called. A
component near the top that should not be doing work at that moment usually
means it re-renders too often. Typical causes are a time value passed as a
prop, or a new callback created on every render.

## Reading the numbers

- **frame p95** — 95% of frames were faster than this. 16.7 ms is 60 fps.
  Anything over 33 ms is a visible hitch.
- **janky** — frames over 34 ms, i.e. two missed vsyncs.
- **long tasks** — times the main thread was blocked for more than 50 ms
  (input feels stuck).
- **script** — total JavaScript time during the scenario, from CDP.
- **bench `draw.frame`** — this is CPU raster on Skia. The app's WebView2 may
  rasterize on the GPU, so the absolute number differs. The *change* between
  runs is what matters.

Results go to `perf/results/` (git-ignored). Baselines go to `perf/baseline/`
and can be committed. They depend on the machine, so compare runs from the same
computer.

## Layout

```
fixtures/syntheticProject.mjs  deterministic project generator (tracks, linked A/V, transitions, subtitles, a WAV)
lib/stats.mjs                  summaries, results/baseline files, comparison table
bench/timeline.bench.mjs       Node benchmarks
tools/analyze-trace.mjs        trace summary (npm run trace)
e2e/app.mjs                    launch app.exe + Vite, connect playwright-core over CDP
e2e/metrics.mjs                in-page frame/long-task recorder + CDP metrics
e2e/scenarios.mjs              the gestures (add new ones here)
e2e/perf.mjs                   perf:e2e runner
e2e/timeline.e2e.mjs           E2E tests (node:test)
```

The tests read app state through dev-only hooks on `window.__PETALO_TEST__`,
defined in `src/utils/devTestHooks.js` and registered in `App.jsx` (`editor`)
and `TimelineCanvas.jsx` (`timeline`). In a production build they do nothing.
To expose more state to a test, register another hook the same way.
