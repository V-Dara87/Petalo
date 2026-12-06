# Vendor and Patch the VST3 Host Crate

Status: accepted

The VST Host builds on `truce-rack-vst3`, which skips parts of the VST3 host contract that real plugins depend on (host context, component handler, plug frame) and scans only one folder level. We decided to copy that crate into the repo and patch it, instead of rewriting a host from scratch or switching to another crate. Our own code keeps talking to the existing `PluginBackend` trait, so the crate stays replaceable.

## The patches we own

`src-tauri/vendor/` holds `truce-rack`, `truce-rack-core` and `truce-rack-vst3`, pinned by `[patch.crates-io]` in `src-tauri/vsthost-spike/Cargo.toml`. The VST3 wrapper carries these changes:

- A host application (`IHostApplication`) is passed to `IComponent::initialize` instead of NULL; `IEditController::initialize` gets the component handler, which also exposes `IHostApplication` for controllers that query the host from that context.
- An `IComponentHandler` is installed on the controller, so an editor's first parameter change does not dereference a NULL handler.
- `IHostApplication::createInstance` serves the host `IMessage` and `IAttributeList` classes, so a plugin that exchanges messages between component and controller (iZotope VEA) does not fault on `kNoInterface`. Message IDs are kept as NUL-terminated C strings, because plugins compare them with `strcmp`/`strlen` and reject or mis-read a bare byte buffer.
- Windows bundles get the VST3 `InitDll` / `ExitDll` calls around `GetPluginFactory`, and the module stays loaded until the component, controller and host objects are released.
- `activate` activates every audio bus before `setActive`, and an `E_NOTIMPL` answer from `setProcessing` is treated as success, matching the reference host.
- An `IPlugFrame` is set on the editor view; a plugin resize request is stored and applied to the host window, which also forwards manual resizes back through `IPlugView::onSize`.
- State for a split controller is saved and restored through one stream: the component section first, the controller section after it, with the position advancing between them.
- Scan metadata comes from `IPluginFactory2::getClassInfo2`, which supplies vendor, version and sub-categories; sub-categories decide effect vs instrument vs analyzer/tool.
- Loading never calls `createView`; the editor view is created on first open, because some plugins build their UI there and crash outside the editor message loop.
- The plugin's reported `IAudioProcessor::getLatencySamples` is exposed, replacing the impulse probe.
- Windows standard folders are built from `LOCALAPPDATA` / `CommonProgramFiles`, because Windows does not set `HOME`.

## Considered Options

- Write a host on the raw `vst3` bindings: rejected for now, because it repeats work the crate already does correctly.
- Switch to another host crate: rejected, because it would still need evaluation and patches.

## Consequences

- We own the fixes and must re-apply them if we ever update the upstream crate. The version is pinned in the spike's `Cargo.toml` and in the vendored manifests, so an update is a deliberate edit in both places.
- The vendored copy is only built into the sidecar; it is not a dependency of the Tauri app crate.
- Host-contract fixes are not upstream, so a bug report against `truce-rack` needs a check of whether the behaviour is already patched here.