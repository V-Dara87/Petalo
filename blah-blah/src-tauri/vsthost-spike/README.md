# vsthost-spike — the VST Host

The Windows **VST Host** sidecar BlahBlah ships. `scripts/download-sidecars.mjs`
builds this crate into `src-tauri/binaries/vsthost-x86_64-pc-windows-msvc.exe`;
the app never loads plugin binaries in the webview.

It hosts **VST3 effects**:

- **(a)** scanning the standard VST3 folders plus the author's folders, with
  vendor/category metadata and one child process per bundle;
- **(b)** loading one plugin and processing a WAV offline with the plugin's own
  reported latency and a rendered tail;
- **(c)** saving and restoring plugin state (including split controllers)
  through a file;
- **(d)** opening a plugin editor inside a native window, following resize
  requests both ways, and writing state when the window closes;
- built-in **IMPULSE** and **TAIL** self-tests.

The plugin backend lives behind `PluginBackend` and is built on the vendored
`truce-rack` crates under `src-tauri/vendor` (ADR 0004).

## Requirements

- Windows 10/11 x64.
- Rust 1.90 or newer with the **MSVC** toolchain
  (`rustup default stable-x86_64-pc-windows-msvc`).
- No CMake, no Steinberg SDK, no extra system libraries. `truce-rack` uses the
  pure-Rust `vst3` bindings.
- A few real `.vst3` effects to test (the checklist below names the categories).

## Build

Run from this directory:

```bash
cd src-tauri/vsthost-spike
cargo build --release
```

The binary is:

```text
src-tauri\vsthost-spike\target\release\vsthost-spike.exe
```

For a faster iteration build, use `cargo build` and
`target\debug\vsthost-spike.exe`.

Run the logger's unit test with:

```bash
cargo test
```

## Output contract

`stdout` is **JSON lines only**. At startup the host duplicates the original
stdout for protocol events and points CRT stdout (fd 1) at stderr. A plugin's
own `printf`/`std::cout` therefore lands in the log stream instead of
corrupting the JSON:

```json
{"event":"progress","pct":42}
{"event":"result","command":"process","latencySamples":0,...}
{"event":"error","code":"LOAD_FAILED","message":"...","plugin":"..."}
```

Error codes: `PLUGIN_CRASH`, `PLUGIN_MISSING`, `LOAD_FAILED`, `TIMEOUT`,
`BAD_ARGS`, `IO`. Exit code is `0` on success and non-zero on error. Logs and
help go to `stderr`. Plugin instances are intentionally **not unloaded** after
a job: some real plugins crash in `terminate()`/`DllMain` even when their audio
result was correct. The process flushes its result and exits, which is the same
lifetime model the app uses. A crash *during load or processing* is still a real
crash and is reported as `PLUGIN_CRASH`; only scanning contains crashes, by
probing each bundle in a child process.

Every command accepts `--log-file <absolute path>`. The logger keeps
`vsthost.log` plus one rotated `vsthost.log.1`, each capped at 5 MB, and never
logs audio.

The eventual app protocol is versioned. `info` prints the contract this binary
speaks:

```bash
target\release\vsthost-spike.exe info
```

```json
{"event":"result","command":"info","protocolVersion":1,"sidecarVersion":"0.1.0","backend":"truce-rack","backendVersion":"1.1.5","platform":"windows","supportsEditor":true}
```

`protocolVersion` is currently **1**.

## 1. Scan

Scan the standard VST3 locations:

```bash
target\release\vsthost-spike.exe scan --out "C:\temp\vst-scan.json"
```

Scan explicit folders (repeat `--dir` as needed):

```bash
target\release\vsthost-spike.exe scan ^
  --dir "C:\Program Files\Common Files\VST3" ^
  --dir "C:\Users\me\AppData\Local\Programs\Common\VST3" ^
  --out "C:\temp\vst-scan.json"
```

Scanning always includes the standard folders (`%CommonProgramFiles%\VST3` and
`%LOCALAPPDATA%\Programs\Common\VST3`) and adds every `--dir` to them; adding a
folder never replaces the standard locations. Each folder is searched 4 levels
deep and `.vst3` / `.VST3` are both matched.

Every bundle is probed in its own child process with a 30 second limit
(`--per-plugin-timeout-ms`), so one Plugin that crashes or hangs cannot break
the scan. There is deliberately no limit on the whole scan.

The scan result (and the `--out` file) contains every class with `name`,
`vendor`, `version`, `category`, `path`, `classId`, `format`, `hasEditor`, and
`acceptsMidi`. `category` is `effect`, `instrument`, `note-effect`, `analyzer`,
or `tool`, read from the bundle's `IPluginFactory2` sub-categories; `vendor` and
`version` come from the same call. Use `classId` with the other commands.

Bundles that cannot be probed are returned in `failed` with a `path` and a
`reason` (for example `timed out after 30000 ms` or
`crashed or failed while scanning (exit code 3221225477)`). The app turns a
crash or timeout into an unstable warning that survives restarts until the
author retries that Plugin. `--bundle <path> --bundle <path>` probes only those
bundles, which is what that retry uses.

`hasEditor` is **not** probed: creating an editor view while loading crashes
some plugins. The editor is created on first open instead.

## 2. Process a WAV

Input may be mono or stereo, PCM (8/16/24/32-bit) or IEEE float. Output is
always stereo **32-bit float** and is never clamped. The plugin runs at the
input WAV's sample rate; if you pass `--sample-rate`, it must match the file.

```bash
target\release\vsthost-spike.exe process ^
  --plugin "C:\Program Files\Common Files\VST3\OTT.vst3" ^
  --class-id "0123456789abcdef0123456789abcdef" ^
  --in  "C:\temp\in.wav" ^
  --out "C:\temp\out.wav" ^
  --sample-rate 48000 ^
  --block-size 1024 ^
  --tail-max-ms 5000 ^
  --log-file "C:\temp\vsthost.log"
```

Optional pre-roll discard, matching the future `--discard-head-ms` contract:

```bash
  --discard-head-ms 0
```

The output WAV is the input **with the chain's summed latency removed**. Latency
is the value each Plugin reports through
`IAudioProcessor::getLatencySamples`; a Plugin that reports nothing contributes
0 and adds a warning to the result. The chain is loaded once per job — there is
no throw-away instance and no impulse probe.

After the input ends, the renderer keeps feeding silence until the output has
stayed below -80 dBFS for 250 ms or `--tail-max-ms` is reached. The result
reports `latencySamples`, `tailSamples`, `tailMs`, `tailLimitReached`,
`elapsedMs`, and `realTimeFactor` (processing time divided by output audio
duration).

Multiple slots use the same `chain.json` shape the app will send. `stateFile`
is an absolute path or `null`:

```json
[
  {
    "plugin": "C:\\Program Files\\Common Files\\VST3\\OTT.vst3",
    "classId": "0123456789abcdef0123456789abcdef",
    "stateFile": null,
    "bypass": false
  }
]
```

```bash
target\release\vsthost-spike.exe process ^
  --chain "C:\temp\chain.json" ^
  --in "C:\temp\in.wav" ^
  --out "C:\temp\out.wav"
```

Bypassed slots pass audio through and contribute no latency. Up to 8 slots are
accepted, matching the app's per-track limit.

## 3. State round trip

```bash
target\release\vsthost-spike.exe state ^
  --plugin "C:\Program Files\Common Files\VST3\OTT.vst3" ^
  --class-id "0123456789abcdef0123456789abcdef" ^
  --state-in none ^
  --state-out "C:\temp\ott-state.bin"
```

Then load that state back and verify:

```bash
target\release\vsthost-spike.exe state ^
  --plugin "C:\Program Files\Common Files\VST3\OTT.vst3" ^
  --class-id "0123456789abcdef0123456789abcdef" ^
  --state-in "C:\temp\ott-state.bin" ^
  --state-out "C:\temp\ott-state-2.bin"
```

The state is read from the component and, when the plugin uses a separate
controller, from the controller too — one stream, component section first. The
job loads one instance; there is no re-load for a round-trip comparison. A few
plugins intentionally produce non-deterministic state; compare saved files
across runs if you need to know.

## 4. Editor

```bash
target\release\vsthost-spike.exe editor ^
  --plugin "C:\Program Files\Common Files\VST3\OTT.vst3" ^
  --class-id "0123456789abcdef0123456789abcdef" ^
  --state-in "C:\temp\ott-state.bin" ^
  --state-out "C:\temp\ott-state-after-editor.bin" ^
  --title "OTT test"
```

The native frame opens, the plugin's editor is attached to a child window, and
the message loop runs until you close the frame. Keeping the plugin on a child
window means a plugin that subclasses its parent cannot swallow the frame's
close message. The process is per-monitor DPI aware, so the UI is sharp at
125%/150% scaling. A resize the plugin asks for resizes the window (through
`IPlugFrame`), and dragging the window forwards the new size to the plugin's
view. A footer in the window states that closing saves the settings and
rebuilds the Wet Bounce. On close the host calls the plugin's editor `close()`,
then writes the state to `--state-out`. The editor command is Windows-only.

For automated smoke tests, add `--auto-close-ms 5000` to make the host post a
`WM_CLOSE` to the outer frame after five seconds. Leaving it at `0` (the
default) waits for a person to close the window. A watchdog ends the loop 1.5 s
after the requested close time if a plugin editor traps the message; the normal
path closes through `WM_CLOSE`.

## 5. Built-in self-tests

**IMPULSE** processes a one-sample impulse, finds the output peak, and checks
that the peak lands at the measured latency (after compensation, index 0) within
±1 sample:

```bash
target\release\vsthost-spike.exe impulse ^
  --plugin "C:\Program Files\Common Files\VST3\OTT.vst3" ^
  --class-id "0123456789abcdef0123456789abcdef" ^
  --sample-rate 48000 ^
  --block-size 1024
```

**TAIL** feeds a 100 ms burst, then silence, and reports the measured tail until
-80 dBFS has held for 250 ms:

```bash
target\release\vsthost-spike.exe tail ^
  --plugin "C:\Program Files\Common Files\VST3\OTT.vst3" ^
  --class-id "0123456789abcdef0123456789abcdef" ^
  --tail-max-ms 30000
```

Both:

```bash
target\release\vsthost-spike.exe selftest ^
  --plugin "C:\Program Files\Common Files\VST3\OTT.vst3" ^
  --class-id "0123456789abcdef0123456789abcdef"
```

Both commands emit JSON results; the logger's human-readable timing lines go
to stderr.

## Results checklist

Fill this in on the Windows machine that will run BlahBlah. Use `scan`, then
copy the `classId`, then run `process`, `state`, `editor`, `impulse`, and
`tail` for each plugin.

| # | Plugin type | Scan OK | Load OK | Reported latency (samples/ms) | Tail length (ms) | State size (KB) | Editor opens/closes | Crash/hang behavior | Real-time factor |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Plain EQ |  |  |  |  |  |  |  |  |
| 2 | Compressor |  |  |  |  |  |  |  |  |
| 3 | Long-tail reverb |  |  |  |  |  |  |  |  |
| 4 | Look-ahead limiter |  |  |  |  |  |  |  |  |
| 5 | Very large state |  |  |  |  |  |  |  |  |
| 6 | License/login window at startup |  |  |  |  |  |  |  |  |

For the **license/login** plugin, note whether the editor window opens a modal
child, whether the spike stays responsive, and what happens when the modal is
closed. For a **crash/hang**, note whether the spike exits, prints a
`PLUGIN_CRASH`/error event, or must be killed; Phase 1 must never hang on a real
plugin.

Record `realTimeFactor` only from the `process` result. Do not estimate it by
hand.

## Observed smoke test

Recorded on one Windows 11 x64 machine with OTT (VST3) in
`C:\temp\vst-spike-test\OTT.vst3`, on the build **before** the vendored host
patches. It is evidence that the offline path worked end to end at all, not a
number this build reproduces exactly (latency is now reported by the plugin
rather than probed).

- **Scan:** exit 0, one effect found, `elapsedMs: 5`; `failed: []`. `hasEditor`
  was reported as false even though the editor opens.
- **Process:** a chain with one active OTT and one bypassed OTT, 144,000 input
  frames at 48 kHz, 1024-frame blocks, `--discard-head-ms 10`: 156,563 output
  frames, 480 discarded head samples, 269 samples of latency, 907-sample
  (18.90 ms) tail, no tail-limit hit, `realTimeFactor: 0.0223`.
- **IMPULSE:** `peakIndex: 269`, `alignedIndex: 0`, `passed: true`.
- **TAIL:** 965 samples / 20.10 ms until -80 dBFS held for 250 ms.
- **State:** 80-byte state written by one instance (the round-trip re-load was
  removed in the current build).
- **Editor:** 900x650 native window, plugin attached, closed by the
  `--auto-close-ms 2500` `WM_CLOSE` path in 2.9 s, and wrote 80 state bytes.
- **Build/tests:** `cargo build --release` and `cargo test` passed (1 test at
  the time; the crate now also tests folder discovery and scan-dir merging).

iZotope **VEA** (`iZotope\VEA.vst3`) used to fault with an access violation
during load in every command. The current host serves the `IMessage` /
`IAttributeList` objects its controller asks for and treats its `E_NOTIMPL`
`setProcessing` answer as success, so all commands complete on the same machine:
`state` writes 32,932 bytes and reports 4,063 samples of latency, `process`
renders a 1 s input at 0.02x realtime (the tail stays above -80 dBFS until the
5 s tail limit), and the editor opens at 600x400 and saves 32,936 bytes on
close.

## Known limitations

These are real boundaries of the current host, not hidden production behavior:

1. **Scan metadata depends on the bundle.** `vendor`, `version`, `category`
   and `acceptsMidi` come from `IPluginFactory2::getClassInfo2`. A very old
   bundle without that interface falls back to `getClassInfo` and is reported as
   an effect with no vendor. `hasEditor` is always false because creating an
   editor view at scan or load time crashes some plugins.
2. **A probe crash is only reported, not diagnosed.** The parent sees an exit
   code or a timeout and nothing else; the child's log is discarded. Retry from
   Settings > Audio > Plugins is the way to find out whether a Plugin is now
   usable.
3. **Instruments are scanned but not hosted.** They appear in the picker in a
   folded, greyed section and cannot become Inserts. MIDI, `IMidiMapping` and
   instrument buses are not wired.
4. **State is one stream.** The component writes first and a split controller
   appends; a Plugin that expects separate host-managed streams may not
   round-trip every controller-only parameter. Record what the editor writes.
5. **A missing Plugin is bypassed, not processed.** The chain keeps the slot,
   passes audio through it and reports a warning; a missing file never stops a
   bounce.
6. **No live hosting.** Processing is offline and block-based, matching ADR 0003
   (cached Wet Bounce); there is no real-time audio thread.
7. **Plugins are not unloaded after a successful job.** Several real plugins
   crash inside `terminate()`/`DllMain` even when their audio result was
   correct. The process delivers its result and exits, which is the same
   lifetime model the app uses.
8. **A crashed Plugin stays marked unstable.** The app keeps that mark across
   restarts until the author retries it, so a warning is not silently cleared by
   a later scan of a folder that does not contain the bundle.
9. **Windows only.** macOS and Linux builds compile the same code paths but the
   sidecar is only produced on Windows.

## Why the crate is standalone

`src-tauri/vsthost-spike/Cargo.toml` has an empty `[workspace]` table so Cargo
does not treat the host as part of the Tauri app's package. It is not a
dependency of `src-tauri/Cargo.toml`; the app only sees the built binary. Its
host crates are patched to `src-tauri/vendor` with `[patch.crates-io]`, so an
upstream update is a deliberate edit in two places (ADR 0004).
