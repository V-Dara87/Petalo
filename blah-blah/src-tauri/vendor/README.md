# Vendored host crates

Copies of the `truce-rack` host crates, pinned at 1.1.5 from crates.io:

- `truce-rack` — umbrella re-export
- `truce-rack-core` — traits, buffers, events
- `truce-rack-vst3` — the VST3 host wrapper (patched)

They are wired in by `[patch.crates-io]` in
`../vsthost-spike/Cargo.toml`, so the VST Host builds against these copies and
nothing else in the repo sees them.

`truce-rack-vst3/src/lib.rs` carries BlahBlah's patches: host application,
component handler and plug frame, split-controller state, factory metadata,
lazy editor creation and reported latency. See
`docs/adr/0004-vendor-and-patch-the-vst3-host-crate.md` before updating.

License: MIT OR Apache-2.0 (upstream).
