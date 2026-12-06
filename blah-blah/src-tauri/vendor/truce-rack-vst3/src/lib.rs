//! VST3 host implementation for the truce-rack framework.
//!
//! Built on the community `vst3` Rust bindings — no Steinberg SDK
//! submodule, no cmake. A fresh checkout builds in seconds.
//!
//! # Lifecycle
//!
//! Each `.vst3` bundle exports `GetPluginFactory` (and on macOS
//! `bundleEntry` / `bundleExit`). Loading walks:
//!
//! 1. `dlopen` the binary inside the bundle.
//! 2. `bundleEntry()` on macOS (no-op elsewhere).
//! 3. `GetPluginFactory()` → `IPluginFactory`.
//! 4. `createInstance(cid, IComponent::IID)` → `IComponent`.
//! 5. `IPluginBase::initialize(host_context)` on the component.
//! 6. Cast to `IAudioProcessor`.
//! 7. `IComponent::getControllerClassId(&mut cid2)` — if separate,
//!    `factory.createInstance(cid2, IEditController::IID)` and
//!    initialize it. Otherwise cast the component itself.
//! 8. Connect the component and controller `IConnectionPoint`s
//!    (separate-controller case only).
//!
//! Activate calls `setBusArrangements`, `setupProcessing`,
//! `setActive(true)`, `setProcessing(true)`. Deactivate reverses.

use truce_rack_core::buffer::AudioBuffer;
use truce_rack_core::bus::BusLayout;
use truce_rack_core::error::{Error, Result};
use truce_rack_core::events::EventList;
use truce_rack_core::info::{ParameterInfo, PluginCategory, PluginInfo, PresetInfo};
use truce_rack_core::plugin::{Plugin, PluginCore, ProcessContext, ProcessStatus};
use truce_rack_core::scanner::PluginScanner;
use truce_rack_core::transport::TransportInfo;
use truce_rack_core::wrapper::run_audio_block_with;

use std::collections::HashMap;
use std::ffi::{CStr, CString, c_void};
use std::path::{Path, PathBuf};
use std::ptr;
use std::sync::{Arc, Mutex};

use vst3::Steinberg::Vst::{
    AudioBusBuffers, AudioBusBuffers__type0, BusDirections_, Event, Event_::EventTypes_,
    Event__type0, IAttributeList, IAttributeList_, IAttributeList_iid, IAttributeListTrait,
    IAudioProcessor, IAudioProcessorTrait, IComponent, IComponentHandler, IComponentHandlerTrait,
    IComponentTrait, IConnectionPoint, IConnectionPointTrait, IEditController,
    IEditControllerTrait, IEventList, IEventListTrait, IHostApplication, IHostApplicationTrait,
    IMessage, IMessage_iid, IMessageTrait, IParameterChanges, MediaTypes_, NoteOffEvent,
    NoteOnEvent, ParameterInfo as Vst3ParameterInfo, ParameterInfo_::ParameterFlags_,
    PolyPressureEvent, ProcessContext as Vst3ProcessContext, ProcessContext_::StatesAndFlags_,
    ProcessData, ProcessModes_, ProcessSetup, String128, SymbolicSampleSizes_, TChar, ViewType,
};
use vst3::Steinberg::{
    FIDString, FUnknown, IBStream, IBStreamTrait, IPlugFrame, IPlugFrameTrait, IPlugView,
    IPlugViewTrait, IPluginBaseTrait, IPluginFactory, IPluginFactory2, IPluginFactory2Trait,
    IPluginFactory3, IPluginFactory3Trait, IPluginFactoryTrait, PClassInfo, PClassInfo_,
    PClassInfo2, PClassInfo2_, PClassInfoW, PClassInfoW_, TUID, ViewRect, int64, kNoInterface,
    kNotImplemented, kPlatformTypeHWND, kPlatformTypeNSView, kPlatformTypeX11EmbedWindowID,
    kResultFalse, kResultOk, kResultTrue, tresult, uint32,
};
use vst3::{Class, ComPtr, ComWrapper};

/// Format identifier used on returned [`PluginInfo`].
pub const FORMAT: &str = "vst3";

/// Bundle directory suffix every VST3 plugin uses.
pub const VST3_EXTENSION: &str = ".vst3";

/// Symbol name `GetPluginFactory` plugins export. Same on every OS.
const GET_FACTORY_SYMBOL: &[u8] = b"GetPluginFactory\0";

/// macOS-only bundle entry point.
#[cfg(target_os = "macos")]
const BUNDLE_ENTRY_SYMBOL: &[u8] = b"bundleEntry\0";

/// macOS-only bundle exit point.
#[cfg(target_os = "macos")]
const BUNDLE_EXIT_SYMBOL: &[u8] = b"bundleExit\0";

/// Stereo speaker arrangement = `kSpeakerL | kSpeakerR`. Defined
/// here to avoid a `kSpeaker*` import dance.
const STEREO_ARRANGEMENT: u64 = 0x03;

/// Name the host reports to plugins through `IHostApplication::getName`.
const HOST_NAME: &str = "BlahBlah";

/// VST3 scanner.
#[derive(Debug, Default)]
pub struct Vst3Scanner;

impl Vst3Scanner {
    /// Construct a default scanner.
    #[must_use]
    pub fn new() -> Self {
        Self
    }
}

impl PluginScanner for Vst3Scanner {
    type Plugin = Vst3Plugin;

    fn scan(&self) -> Result<Vec<PluginInfo>> {
        let mut out = Vec::new();
        for dir in default_vst3_paths() {
            if dir.exists() {
                scan_dir_into(&dir, &mut out);
            }
        }
        Ok(out)
    }

    fn scan_path(&self, path: &Path) -> Result<Vec<PluginInfo>> {
        let mut out = Vec::new();
        if path.exists() {
            scan_dir_into(path, &mut out);
        }
        Ok(out)
    }

    fn load(&self, info: &PluginInfo) -> Result<Self::Plugin> {
        Vst3Plugin::load_from(info)
    }
}

/// Standard VST3 install locations for the current OS.
///
/// Windows has no `HOME`, so the per-user folder is built from
/// `LOCALAPPDATA` (with `USERPROFILE` as a fallback) instead of
/// `$HOME/AppData/...`. `CommonProgramFiles` is the machine-wide
/// location every installer uses.
#[must_use]
pub fn default_vst3_paths() -> Vec<PathBuf> {
    let mut out = Vec::new();
    #[cfg(not(target_os = "windows"))]
    if let Some(home) = std::env::var_os("HOME") {
        let mut user = PathBuf::from(home);
        #[cfg(target_os = "macos")]
        user.push("Library/Audio/Plug-Ins/VST3");
        #[cfg(target_os = "linux")]
        user.push(".vst3");
        out.push(user);
    }
    #[cfg(target_os = "macos")]
    out.push(PathBuf::from("/Library/Audio/Plug-Ins/VST3"));
    #[cfg(target_os = "linux")]
    out.push(PathBuf::from("/usr/lib/vst3"));
    #[cfg(target_os = "windows")]
    {
        if let Some(local) = std::env::var_os("LOCALAPPDATA") {
            let mut p = PathBuf::from(local);
            for part in ["Programs", "Common", "VST3"] {
                p.push(part);
            }
            out.push(p);
        } else if let Some(profile) = std::env::var_os("USERPROFILE") {
            let mut p = PathBuf::from(profile);
            for part in ["AppData", "Local", "Programs", "Common", "VST3"] {
                p.push(part);
            }
            out.push(p);
        }
        if let Some(pf) = std::env::var_os("CommonProgramFiles") {
            let mut p = PathBuf::from(pf);
            p.push("VST3");
            out.push(p);
        }
    }
    out
}

fn scan_dir_into(dir: &Path, out: &mut Vec<PluginInfo>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = match path.file_name().and_then(|n| n.to_str()) {
            Some(n) => n.to_string(),
            None => continue,
        };
        if !name.ends_with(VST3_EXTENSION) {
            continue;
        }
        if let Err(err) = scan_bundle_into(&path, out) {
            eprintln!("[truce-rack-vst3] skipping {}: {err}", path.display());
        }
    }
}

fn scan_bundle_into(bundle: &Path, out: &mut Vec<PluginInfo>) -> Result<()> {
    let module = unsafe { LoadedModule::open(bundle) }?;
    let factory = module.factory()?;
    // Newer factories want the host context before they enumerate their
    // classes (license checks, host-specific modules).
    let factory3 = factory.as_com_ref().cast::<IPluginFactory3>();
    if let Some(f3) = factory3.as_ref() {
        let host = HostObjects::create();
        unsafe { f3.setHostContext(host.application.as_ptr().cast::<FUnknown>()) };
    }
    let count = unsafe { factory.countClasses() };
    let factory2 = factory.as_com_ref().cast::<IPluginFactory2>();

    for idx in 0..count {
        // Prefer `getClassInfo2` (vendor, version, sub-categories), then the
        // plain class info, then the Unicode variant `getClassInfoW` callers
        // such as SideKick 2 only fill in.
        let plugin = class_from_factory2(&factory2, idx, bundle)
            .or_else(|| class_from_factory1(&factory, idx, bundle))
            .or_else(|| class_from_factory3(&factory3, idx, bundle));
        if let Some(plugin) = plugin {
            out.push(plugin);
        }
    }
    Ok(())
}

fn class_from_factory2(
    factory2: &Option<ComPtr<IPluginFactory2>>,
    idx: i32,
    bundle: &Path,
) -> Option<PluginInfo> {
    let factory2 = factory2.as_ref()?;
    let mut info = empty_pclass_info2();
    if unsafe { factory2.getClassInfo2(idx, &raw mut info) } != kResultOk {
        return None;
    }
    // Some old factories implement `IPluginFactory2` but fill nothing in.
    if info.cid == [0; 16] || info.name[0] == 0 {
        return None;
    }
    if char8_array_to_string(&info.category) != "Audio Module Class" {
        return None;
    }
    let sub_categories = char8_array_to_string(&info.subCategories);
    let category = category_from_subcategories(&sub_categories);
    Some(PluginInfo {
        name: char8_array_to_string(&info.name),
        vendor: char8_array_to_string(&info.vendor),
        version: version_to_u32(&char8_array_to_string(&info.version)),
        category,
        path: bundle.to_path_buf(),
        unique_id: tuid_to_hex(&info.cid),
        format: FORMAT,
        has_editor: false,
        accepts_midi: accepts_midi_for(&category, &sub_categories),
    })
}

fn class_from_factory1(
    factory: &ComPtr<IPluginFactory>,
    idx: i32,
    bundle: &Path,
) -> Option<PluginInfo> {
    let mut info = empty_pclass_info();
    if unsafe { factory.getClassInfo(idx, &raw mut info) } != kResultOk {
        return None;
    }
    if char8_array_to_string(&info.category) != "Audio Module Class"
        || info.cid == [0; 16]
        || info.name[0] == 0
    {
        return None;
    }
    Some(PluginInfo {
        name: char8_array_to_string(&info.name),
        vendor: String::new(),
        version: 0,
        category: PluginCategory::Effect,
        path: bundle.to_path_buf(),
        unique_id: tuid_to_hex(&info.cid),
        format: FORMAT,
        has_editor: false,
        accepts_midi: false,
    })
}

fn class_from_factory3(
    factory3: &Option<ComPtr<IPluginFactory3>>,
    idx: i32,
    bundle: &Path,
) -> Option<PluginInfo> {
    let factory3 = factory3.as_ref()?;
    let mut info = empty_pclass_info_w();
    if unsafe { factory3.getClassInfoUnicode(idx, &raw mut info) } != kResultOk {
        return None;
    }
    if info.cid == [0; 16] || info.name[0] == 0 {
        return None;
    }
    if char8_array_to_string(&info.category) != "Audio Module Class" {
        return None;
    }
    let sub_categories = char8_array_to_string(&info.subCategories);
    let category = category_from_subcategories(&sub_categories);
    Some(PluginInfo {
        name: char16_array_to_string(&info.name),
        vendor: char16_array_to_string(&info.vendor),
        version: version_to_u32(&char16_array_to_string(&info.version)),
        category,
        path: bundle.to_path_buf(),
        unique_id: tuid_to_hex(&info.cid),
        format: FORMAT,
        has_editor: false,
        accepts_midi: accepts_midi_for(&category, &sub_categories),
    })
}

fn empty_pclass_info_w() -> PClassInfoW {
    PClassInfoW {
        cid: [0; 16],
        cardinality: 0,
        category: [0; 32],
        name: [0; 64],
        classFlags: 0,
        subCategories: [0; PClassInfoW_::kSubCategoriesSize as usize],
        vendor: [0; PClassInfoW_::kVendorSize as usize],
        version: [0; PClassInfoW_::kVersionSize as usize],
        sdkVersion: [0; 64],
    }
}

fn char16_array_to_string(array: &[u16]) -> String {
    let len = array
        .iter()
        .position(|&unit| unit == 0)
        .unwrap_or(array.len());
    String::from_utf16_lossy(&array[..len])
}

/// Scan one `.vst3` bundle in the current process.
///
/// The VST Host only ever calls this from a short-lived child process, so a
/// crashing plugin takes the probe down, not the scan.
pub fn scan_bundle(bundle: &Path) -> Result<Vec<PluginInfo>> {
    let mut out = Vec::new();
    scan_bundle_into(bundle, &mut out)?;
    Ok(out)
}

fn empty_pclass_info2() -> PClassInfo2 {
    PClassInfo2 {
        cid: [0; 16],
        cardinality: 0,
        category: [0; 32],
        name: [0; 64],
        classFlags: 0,
        subCategories: [0; PClassInfo2_::kSubCategoriesSize as usize],
        vendor: [0; PClassInfo2_::kVendorSize as usize],
        version: [0; PClassInfo2_::kVersionSize as usize],
        sdkVersion: [0; 64],
    }
}

fn category_from_subcategories(sub_categories: &str) -> PluginCategory {
    let lower = sub_categories.to_ascii_lowercase();
    if lower.contains("instrument") || lower.contains("synth") {
        PluginCategory::Instrument
    } else if lower.contains("analyzer") {
        PluginCategory::Analyzer
    } else if lower.contains("tool") {
        PluginCategory::Tool
    } else if lower.contains("note effect") || lower.contains("noteexpression") {
        PluginCategory::NoteEffect
    } else {
        PluginCategory::Effect
    }
}

/// Effects accept audio in; instruments generate audio and take MIDI events.
fn accepts_midi_for(category: &PluginCategory, sub_categories: &str) -> bool {
    let lower = sub_categories.to_ascii_lowercase();
    lower.contains("instrument")
        || lower.contains("synth")
        || matches!(category, PluginCategory::Instrument)
}

fn version_to_u32(version: &str) -> u32 {
    let mut out = 0u32;
    for part in version.split('.').take(3) {
        let value = part
            .chars()
            .take_while(char::is_ascii_digit)
            .collect::<String>()
            .parse::<u32>()
            .unwrap_or(0)
            .min(255);
        out = (out << 8) | value;
    }
    out
}

fn empty_pclass_info() -> PClassInfo {
    PClassInfo {
        cid: [0; 16],
        cardinality: 0,
        category: [0; PClassInfo_::kCategorySize as usize],
        name: [0; PClassInfo_::kNameSize as usize],
    }
}

#[allow(clippy::cast_sign_loss)]
fn char8_array_to_string(array: &[i8]) -> String {
    // VST3 char8 is signed on Apple, unsigned elsewhere; the cast
    // preserves bit pattern.
    let bytes: Vec<u8> = array
        .iter()
        .take_while(|&&b| b != 0)
        .map(|&b| b as u8)
        .collect();
    String::from_utf8_lossy(&bytes).into_owned()
}

#[allow(clippy::cast_sign_loss)]
fn tuid_to_hex(cid: &[i8; 16]) -> String {
    use std::fmt::Write;
    let mut s = String::with_capacity(32);
    for &b in cid {
        let _ = write!(s, "{:02x}", b as u8);
    }
    s
}

#[allow(clippy::cast_possible_wrap)]
fn hex_to_tuid(hex: &str) -> Option<TUID> {
    if hex.len() != 32 {
        return None;
    }
    let mut out: TUID = [0; 16];
    for i in 0..16 {
        out[i] = u8::from_str_radix(&hex[i * 2..i * 2 + 2], 16).ok()? as i8;
    }
    Some(out)
}

// ---------------------------------------------------------------------------
// Host objects — the parts of the VST3 host contract real plugins expect.
// ---------------------------------------------------------------------------

/// State shared by the host objects a plugin holds for its lifetime.
#[derive(Debug, Default)]
struct HostShared {
    /// Latest editor size a plugin requested through `IPlugFrame`. The editor
    /// window owner polls this after every message-loop pass and resizes the
    /// window, so the plugin never touches the parent window itself.
    pending_resize: Mutex<Option<(u32, u32)>>,
}

/// `IHostApplication`. Plugins query the host's name and may ask it to create
/// host-owned objects; BlahBlah only hosts effects, so creation is a clean
/// `kNoInterface` rather than a NULL dereference.
struct HostApplication;

impl Class for HostApplication {
    type Interfaces = (IHostApplication,);
}

/// Writes the host name into a plugin-provided `String128`.
fn write_host_name(name: *mut String128) -> i32 {
    if name.is_null() {
        return kResultFalse;
    }
    let buffer = unsafe { &mut *name };
    buffer.fill(0);
    for (slot, unit) in buffer.iter_mut().zip(HOST_NAME.encode_utf16()) {
        *slot = unit;
    }
    kResultOk
}

impl IHostApplicationTrait for HostApplication {
    unsafe fn getName(&self, name: *mut String128) -> i32 {
        write_host_name(name)
    }

    unsafe fn createInstance(
        &self,
        cid: *mut TUID,
        iid: *mut TUID,
        obj: *mut *mut std::ffi::c_void,
    ) -> i32 {
        create_host_object(cid, iid, obj)
    }
}

/// `IComponentHandler`. Plugins call this while the editor edits a parameter;
/// the cached offline design has no live automation to forward to, but the
/// handler must exist or some editors crash on the first knob move.
///
/// It also exposes `IHostApplication`: `IEditController::initialize` is given
/// this object as the host context, and controllers that query the host
/// application from that context (iZotope) fault on a NULL answer.
struct HostComponentHandler;

impl Class for HostComponentHandler {
    type Interfaces = (IComponentHandler, IHostApplication);
}

impl IComponentHandlerTrait for HostComponentHandler {
    unsafe fn beginEdit(&self, _id: u32) -> i32 {
        kResultOk
    }

    unsafe fn performEdit(&self, _id: u32, _value: f64) -> i32 {
        kResultOk
    }

    unsafe fn endEdit(&self, _id: u32) -> i32 {
        kResultOk
    }

    unsafe fn restartComponent(&self, _flags: i32) -> i32 {
        kResultOk
    }
}

impl IHostApplicationTrait for HostComponentHandler {
    unsafe fn getName(&self, name: *mut String128) -> i32 {
        write_host_name(name)
    }

    unsafe fn createInstance(
        &self,
        cid: *mut TUID,
        iid: *mut TUID,
        obj: *mut *mut std::ffi::c_void,
    ) -> i32 {
        create_host_object(cid, iid, obj)
    }
}

/// `IAttributeList`. Backs the host `IMessage` object with the value types a
/// plugin can exchange: int, float, UTF-16 string and binary blob.
enum AttrValue {
    Int(i64),
    Float(f64),
    String(Vec<u16>),
    Binary(Arc<[u8]>),
}

/// Values stored in a host `IMessage`. Keyed by the plugin's attribute name.
struct HostAttributeList {
    values: Mutex<HashMap<String, AttrValue>>,
    /// Binary buffers handed out by `getBinary`. The plugin keeps the raw
    /// pointer until it is done with the message, not until the mutex lock is
    /// released, so the buffers are retained for the list's lifetime.
    returned_binary: Mutex<Vec<Arc<[u8]>>>,
}

impl HostAttributeList {
    fn new() -> Self {
        Self {
            values: Mutex::new(HashMap::new()),
            returned_binary: Mutex::new(Vec::new()),
        }
    }
}

impl Class for HostAttributeList {
    type Interfaces = (IAttributeList,);
}

fn attr_key(id: IAttributeList_::AttrID) -> Option<String> {
    if id.is_null() {
        return None;
    }
    Some(unsafe { CStr::from_ptr(id) }.to_string_lossy().into_owned())
}

impl IAttributeListTrait for HostAttributeList {
    unsafe fn setInt(&self, id: IAttributeList_::AttrID, value: int64) -> tresult {
        let Some(key) = attr_key(id) else {
            return kResultFalse;
        };
        match self.values.lock() {
            Ok(mut values) => {
                values.insert(key, AttrValue::Int(value));
                kResultOk
            }
            Err(_) => kResultFalse,
        }
    }

    unsafe fn getInt(&self, id: IAttributeList_::AttrID, value: *mut int64) -> tresult {
        let Some(key) = attr_key(id) else {
            return kResultFalse;
        };
        if value.is_null() {
            return kResultFalse;
        }
        let read = self.values.lock().ok().and_then(|values| {
            values.get(&key).and_then(|entry| match entry {
                AttrValue::Int(number) => Some(*number),
                _ => None,
            })
        });
        match read {
            Some(number) => {
                unsafe { *value = number };
                kResultOk
            }
            None => kResultFalse,
        }
    }

    unsafe fn setFloat(&self, id: IAttributeList_::AttrID, value: f64) -> tresult {
        let Some(key) = attr_key(id) else {
            return kResultFalse;
        };
        match self.values.lock() {
            Ok(mut values) => {
                values.insert(key, AttrValue::Float(value));
                kResultOk
            }
            Err(_) => kResultFalse,
        }
    }

    unsafe fn getFloat(&self, id: IAttributeList_::AttrID, value: *mut f64) -> tresult {
        let Some(key) = attr_key(id) else {
            return kResultFalse;
        };
        if value.is_null() {
            return kResultFalse;
        }
        let read = self.values.lock().ok().and_then(|values| {
            values.get(&key).and_then(|entry| match entry {
                AttrValue::Float(number) => Some(*number),
                _ => None,
            })
        });
        match read {
            Some(number) => {
                unsafe { *value = number };
                kResultOk
            }
            None => kResultFalse,
        }
    }

    unsafe fn setString(&self, id: IAttributeList_::AttrID, string: *const TChar) -> tresult {
        let Some(key) = attr_key(id) else {
            return kResultFalse;
        };
        let mut units = Vec::new();
        if !string.is_null() {
            let mut cursor = string;
            loop {
                let unit = unsafe { *cursor };
                if unit == 0 {
                    break;
                }
                units.push(unit);
                cursor = unsafe { cursor.add(1) };
            }
        }
        match self.values.lock() {
            Ok(mut values) => {
                values.insert(key, AttrValue::String(units));
                kResultOk
            }
            Err(_) => kResultFalse,
        }
    }

    unsafe fn getString(
        &self,
        id: IAttributeList_::AttrID,
        string: *mut TChar,
        size_in_bytes: uint32,
    ) -> tresult {
        let Some(key) = attr_key(id) else {
            return kResultFalse;
        };
        if string.is_null() || size_in_bytes < 2 {
            return kResultFalse;
        }
        let read = self.values.lock().ok().and_then(|values| {
            values.get(&key).and_then(|entry| match entry {
                AttrValue::String(units) => Some(units.clone()),
                _ => None,
            })
        });
        let Some(units) = read else {
            return kResultFalse;
        };
        let capacity = usize::try_from(size_in_bytes / 2).unwrap_or(0);
        if capacity == 0 {
            return kResultFalse;
        }
        let count = units.len().min(capacity - 1);
        for (index, unit) in units.iter().take(count).enumerate() {
            unsafe { *string.add(index) = *unit };
        }
        unsafe { *string.add(count) = 0 };
        kResultOk
    }

    unsafe fn setBinary(
        &self,
        id: IAttributeList_::AttrID,
        data: *const c_void,
        size_in_bytes: uint32,
    ) -> tresult {
        let Some(key) = attr_key(id) else {
            return kResultFalse;
        };
        let mut bytes = Vec::new();
        let size = usize::try_from(size_in_bytes).unwrap_or(0);
        if !data.is_null() && size > 0 {
            bytes.extend_from_slice(unsafe { std::slice::from_raw_parts(data.cast::<u8>(), size) });
        }
        match self.values.lock() {
            Ok(mut values) => {
                values.insert(key, AttrValue::Binary(bytes.into()));
                kResultOk
            }
            Err(_) => kResultFalse,
        }
    }

    unsafe fn getBinary(
        &self,
        id: IAttributeList_::AttrID,
        data: *mut *const c_void,
        size_in_bytes: *mut uint32,
    ) -> tresult {
        let Some(key) = attr_key(id) else {
            return kResultFalse;
        };
        if data.is_null() || size_in_bytes.is_null() {
            return kResultFalse;
        }
        let read = self.values.lock().ok().and_then(|values| {
            values.get(&key).and_then(|entry| match entry {
                AttrValue::Binary(bytes) => Some(Arc::clone(bytes)),
                _ => None,
            })
        });
        let Some(bytes) = read else {
            return kResultFalse;
        };
        if let Ok(mut returned) = self.returned_binary.lock() {
            returned.push(Arc::clone(&bytes));
        }
        unsafe {
            *size_in_bytes = u32::try_from(bytes.len()).unwrap_or(u32::MAX);
            *data = bytes.as_ptr().cast();
        }
        kResultOk
    }
}

/// `IMessage`. The component and controller talk through `IConnectionPoint`
/// messages; a controller that asks the host for one (iZotope VEA does this
/// during `initialize`) dereferences a NULL answer.
struct HostMessage {
    /// `FIDString` is a NUL-terminated C string, so the stored bytes keep the
    /// terminator; VEA reads it with `strlen`/`strcmp` and runs off the end of
    /// a bare byte vector.
    id: Mutex<Option<CString>>,
    attributes: ComPtr<IAttributeList>,
}

impl HostMessage {
    fn new() -> Self {
        let attributes = ComWrapper::new(HostAttributeList::new())
            .to_com_ptr::<IAttributeList>()
            .expect("HostAttributeList exposes IAttributeList");
        Self {
            id: Mutex::new(None),
            attributes,
        }
    }
}

impl Class for HostMessage {
    type Interfaces = (IMessage,);
}

impl IMessageTrait for HostMessage {
    unsafe fn getMessageID(&self) -> FIDString {
        match self.id.lock() {
            Ok(id) => id.as_ref().map_or(ptr::null(), |id| id.as_ptr()),
            Err(_) => ptr::null(),
        }
    }

    unsafe fn setMessageID(&self, id: FIDString) {
        let value = if id.is_null() {
            None
        } else {
            Some(CString::new(unsafe { CStr::from_ptr(id) }.to_bytes()).unwrap_or_default())
        };
        if let Ok(mut slot) = self.id.lock() {
            *slot = value;
        }
    }

    unsafe fn getAttributes(&self) -> *mut IAttributeList {
        // The caller owns the returned reference.
        self.attributes.clone().into_raw()
    }
}

/// `IHostApplication::createInstance`. Host effects only need the message and
/// attribute-list classes the VST3 host contract defines.
fn create_host_object(cid: *mut TUID, iid: *mut TUID, obj: *mut *mut c_void) -> i32 {
    if obj.is_null() {
        return kResultFalse;
    }
    unsafe { *obj = ptr::null_mut() };
    if cid.is_null() {
        return kNoInterface;
    }
    let class_id = unsafe { *cid };
    if !iid.is_null() && unsafe { *iid } != class_id {
        return kNoInterface;
    }
    if class_id == IMessage_iid {
        if let Some(message) = ComWrapper::new(HostMessage::new()).to_com_ptr::<IMessage>() {
            unsafe { *obj = message.into_raw().cast() };
            return kResultOk;
        }
    }
    if class_id == IAttributeList_iid {
        if let Some(list) = ComWrapper::new(HostAttributeList::new()).to_com_ptr::<IAttributeList>()
        {
            unsafe { *obj = list.into_raw().cast() };
            return kResultOk;
        }
    }
    kNoInterface
}

/// `IPlugFrame`. A plugin asks for a new editor size here; the request is
/// stored and the window owner applies it after the current message.
struct HostPlugFrame {
    shared: Arc<HostShared>,
}

impl Class for HostPlugFrame {
    type Interfaces = (IPlugFrame,);
}

impl IPlugFrameTrait for HostPlugFrame {
    unsafe fn resizeView(&self, _view: *mut IPlugView, new_size: *mut ViewRect) -> i32 {
        if new_size.is_null() {
            return kResultFalse;
        }
        let rect = unsafe { *new_size };
        let width = u32::try_from((rect.right - rect.left).max(1)).unwrap_or(1);
        let height = u32::try_from((rect.bottom - rect.top).max(1)).unwrap_or(1);
        if let Ok(mut pending) = self.shared.pending_resize.lock() {
            *pending = Some((width, height));
        }
        kResultOk
    }
}

/// The three host interfaces plus the shared resize slot. Created once per
/// plugin instance and kept alive for exactly that lifetime.
struct HostObjects {
    application: ComPtr<IHostApplication>,
    component_handler: ComPtr<IComponentHandler>,
    plug_frame: ComPtr<IPlugFrame>,
    shared: Arc<HostShared>,
}

impl HostObjects {
    fn create() -> Self {
        let shared = Arc::new(HostShared::default());
        let application = ComWrapper::new(HostApplication);
        let component_handler = ComWrapper::new(HostComponentHandler);
        let plug_frame = ComWrapper::new(HostPlugFrame {
            shared: Arc::clone(&shared),
        });
        Self {
            application: application
                .to_com_ptr::<IHostApplication>()
                .expect("HostApplication exposes IHostApplication"),
            component_handler: component_handler
                .to_com_ptr::<IComponentHandler>()
                .expect("HostComponentHandler exposes IComponentHandler"),
            plug_frame: plug_frame
                .to_com_ptr::<IPlugFrame>()
                .expect("HostPlugFrame exposes IPlugFrame"),
            shared,
        }
    }
}

#[cfg(target_os = "macos")]
mod mac {
    //! `CFBundle`-backed loader for VST3 bundles on macOS.
    //!
    //! Plugins like Surge XT Effects call into `CFPlugin` during
    //! `bundleEntry` (specifically `CFPlugInRegisterFactories`,
    //! which lives behind the `AddInstanceForFactory` log line).
    //! Those APIs only work when the dylib was loaded through a
    //! registered `CFBundle` — raw `dlopen` leaves the bundle
    //! unknown to CoreFoundation and the plugin dereferences
    //! garbage. Going through `CFBundleLoadExecutable` gives the
    //! plugin the context it expects.

    use std::path::{Path, PathBuf};

    use core_foundation::base::TCFType;
    use core_foundation::bundle::CFBundle;
    use core_foundation::string::CFString;
    use core_foundation::url::{CFURL, kCFURLPOSIXPathStyle};

    use truce_rack_core::error::{Error, Result};

    pub(super) struct MacBundle {
        bundle: CFBundle,
        path: PathBuf,
    }

    impl MacBundle {
        pub(super) fn open(bundle_path: &Path) -> Result<Self> {
            let path_str = bundle_path.to_str().ok_or_else(|| Error::LoadFailed {
                path: bundle_path.to_path_buf(),
                reason: "bundle path is not valid UTF-8".into(),
            })?;
            let cf_path = CFString::new(path_str);
            // CFURLCreateWithFileSystemPath with `isDirectory = true`
            // is what every reference VST3 host uses on macOS — a
            // bundle URL has to be flagged as a directory or
            // CFBundleCreate silently picks the wrong layout.
            let url = unsafe {
                use core_foundation_sys::base::kCFAllocatorDefault;
                use core_foundation_sys::url::CFURLCreateWithFileSystemPath;
                let raw = CFURLCreateWithFileSystemPath(
                    kCFAllocatorDefault,
                    cf_path.as_concrete_TypeRef(),
                    kCFURLPOSIXPathStyle,
                    1,
                );
                if raw.is_null() {
                    return Err(Error::LoadFailed {
                        path: bundle_path.to_path_buf(),
                        reason: "CFURLCreateWithFileSystemPath returned NULL".into(),
                    });
                }
                CFURL::wrap_under_create_rule(raw)
            };

            let bundle = CFBundle::new(url).ok_or_else(|| Error::LoadFailed {
                path: bundle_path.to_path_buf(),
                reason: "CFBundleCreate returned NULL".into(),
            })?;

            // CFBundleLoadExecutable must run before any function
            // pointer lookup. Returns true on success.
            let loaded = unsafe {
                use core_foundation_sys::bundle::CFBundleLoadExecutable;
                CFBundleLoadExecutable(bundle.as_concrete_TypeRef()) != 0
            };
            if !loaded {
                return Err(Error::LoadFailed {
                    path: bundle_path.to_path_buf(),
                    reason: "CFBundleLoadExecutable failed".into(),
                });
            }

            Ok(Self {
                bundle,
                path: bundle_path.to_path_buf(),
            })
        }

        pub(super) fn path(&self) -> &Path {
            &self.path
        }

        /// The raw `CFBundleRef`, type-erased to `*mut c_void` so
        /// the call site doesn't need to depend on
        /// `core-foundation-sys`. Hand this to `bundleEntry` —
        /// it's the host's identity to the plugin.
        pub(super) fn raw(&self) -> *mut std::ffi::c_void {
            self.bundle.as_concrete_TypeRef().cast::<std::ffi::c_void>()
        }

        /// Look up an exported symbol. `name` may end in a trailing
        /// NUL (we strip it before handing the text to `CFString`).
        pub(super) unsafe fn function_ptr(&self, name: &[u8]) -> Option<*mut std::ffi::c_void> {
            let name = match name.split_last() {
                Some((0, rest)) => rest,
                _ => name,
            };
            let name_str = std::str::from_utf8(name).ok()?;
            let cf_name = CFString::new(name_str);
            let ptr = unsafe {
                use core_foundation_sys::bundle::CFBundleGetFunctionPointerForName;
                CFBundleGetFunctionPointerForName(
                    self.bundle.as_concrete_TypeRef(),
                    cf_name.as_concrete_TypeRef(),
                )
            };
            if ptr.is_null() {
                None
            } else {
                Some(ptr.cast_mut().cast::<std::ffi::c_void>())
            }
        }
    }

    // SAFETY: CFBundle is reference-counted by CoreFoundation; we
    // hold one owned reference and CoreFoundation itself is
    // thread-safe for read access. The Drop impl releases the
    // CFBundle but deliberately never calls
    // `CFBundleUnloadExecutable` — VST3 plugins leave Objective-C
    // class registrations and runloop callbacks pointing into the
    // dylib, and unloading invalidates them. Same "don't dlclose"
    // discipline truce-loader follows on the plugin side.
    unsafe impl Send for MacBundle {}
}

/// Per-platform VST3 bundle layout. Linux uses
/// `Contents/<arch>-linux/<stem>.so`; Windows uses
/// `Contents/<arch>-win/<stem>.vst3`. macOS goes through CFBundle
/// instead (see [`mac::MacBundle`]) so its binary lookup lives
/// there.
#[cfg(not(target_os = "macos"))]
fn bundle_binary_path(bundle: &Path) -> PathBuf {
    let stem = bundle
        .file_stem()
        .map(std::ffi::OsStr::to_os_string)
        .unwrap_or_default();
    #[cfg(target_os = "linux")]
    {
        if bundle.is_dir() {
            let arch_dir = format!("{}-linux", std::env::consts::ARCH);
            let mut binary = stem.clone();
            binary.push(".so");
            return bundle.join("Contents").join(arch_dir).join(binary);
        }
    }
    #[cfg(target_os = "windows")]
    {
        if bundle.is_dir() {
            let arch_dir = format!("{}-win", std::env::consts::ARCH);
            let mut binary = stem.clone();
            binary.push(".vst3");
            return bundle.join("Contents").join(arch_dir).join(binary);
        }
    }
    let _ = stem;
    bundle.to_path_buf()
}

/// RAII wrapper around the loaded module. On macOS this is a real
/// `CFBundle` so the plugin's `bundleEntry` sees the CFPlugin /
/// CFBundleGetIdentifier context it expects (raw dlopen crashes
/// some bundles — Surge XT Effects calls into CFPlugin's
/// `AddInstanceForFactory` during init). On Linux / Windows the
/// underlying file is a plain dynamic library; `libloading` is
/// enough.
#[cfg(not(target_os = "macos"))]
struct LoadedModule {
    library: libloading::Library,
    /// Windows only: `InitDll` ran, so `ExitDll` must run before the module
    /// is unloaded.
    #[cfg(target_os = "windows")]
    entered: bool,
}

#[cfg(target_os = "macos")]
struct LoadedModule {
    bundle: mac::MacBundle,
    entered: bool,
}

#[cfg(not(target_os = "macos"))]
impl LoadedModule {
    unsafe fn open(bundle: &Path) -> Result<Self> {
        let binary = bundle_binary_path(bundle);
        let library =
            unsafe { libloading::Library::new(&binary) }.map_err(|e| Error::LoadFailed {
                path: bundle.to_path_buf(),
                reason: format!("dlopen: {e}"),
            })?;

        // VST3 on Windows: call `InitDll` after `LoadLibrary` and before
        // `GetPluginFactory`. Bundles that set up COM/UI state there (iZotope)
        // fault inside the factory or on the first real call when it is
        // skipped. A bundle without the export is tolerated.
        #[cfg(target_os = "windows")]
        let entered = match unsafe { library.get::<unsafe extern "C" fn() -> bool>(b"InitDll\0") } {
            Ok(init) => {
                if !unsafe { init() } {
                    return Err(Error::LoadFailed {
                        path: bundle.to_path_buf(),
                        reason: "InitDll returned false".into(),
                    });
                }
                true
            }
            Err(_) => false,
        };

        Ok(Self {
            library,
            #[cfg(target_os = "windows")]
            entered,
        })
    }

    fn factory(&self) -> Result<ComPtr<IPluginFactory>> {
        let get_factory: libloading::Symbol<'_, unsafe extern "C" fn() -> *mut IPluginFactory> =
            unsafe { self.library.get(GET_FACTORY_SYMBOL) }.map_err(|e| Error::LoadFailed {
                path: PathBuf::new(),
                reason: format!("missing GetPluginFactory: {e}"),
            })?;
        let ptr = unsafe { get_factory() };
        let factory = unsafe { ComPtr::<IPluginFactory>::from_raw(ptr) }.ok_or_else(|| {
            Error::LoadFailed {
                path: PathBuf::new(),
                reason: "GetPluginFactory returned NULL".into(),
            }
        })?;
        Ok(factory)
    }
}

#[cfg(target_os = "macos")]
impl LoadedModule {
    unsafe fn open(bundle: &Path) -> Result<Self> {
        let mac_bundle = mac::MacBundle::open(bundle)?;

        // VST3 macOS spec: bundleEntry takes the CFBundleRef the
        // host loaded the plugin from. Surge XT Effects (and any
        // bundle that touches CFPlugin/AU registration in init)
        // dereferences that argument; passing nothing crashes
        // inside CFRetain on a register that happened to be
        // non-zero. Reference impl: Steinberg's `module_mac.mm`.
        let entered = unsafe {
            match mac_bundle.function_ptr(BUNDLE_ENTRY_SYMBOL) {
                Some(ptr) => {
                    let entry: unsafe extern "C" fn(*mut std::ffi::c_void) -> bool =
                        std::mem::transmute(ptr);
                    entry(mac_bundle.raw())
                }
                None => false,
            }
        };

        Ok(Self {
            bundle: mac_bundle,
            entered,
        })
    }

    fn factory(&self) -> Result<ComPtr<IPluginFactory>> {
        let raw = unsafe {
            self.bundle
                .function_ptr(GET_FACTORY_SYMBOL)
                .ok_or_else(|| Error::LoadFailed {
                    path: self.bundle.path().to_path_buf(),
                    reason: "missing GetPluginFactory".into(),
                })?
        };
        let get_factory: unsafe extern "C" fn() -> *mut IPluginFactory =
            unsafe { std::mem::transmute(raw) };
        let ptr = unsafe { get_factory() };
        let factory = unsafe { ComPtr::<IPluginFactory>::from_raw(ptr) }.ok_or_else(|| {
            Error::LoadFailed {
                path: self.bundle.path().to_path_buf(),
                reason: "GetPluginFactory returned NULL".into(),
            }
        })?;
        Ok(factory)
    }
}

#[cfg(not(target_os = "macos"))]
impl Drop for LoadedModule {
    fn drop(&mut self) {
        // Windows: `ExitDll` is the symmetric partner to `InitDll` and must
        // run while the module is still mapped — `library` is released after
        // this Drop body.
        #[cfg(target_os = "windows")]
        if self.entered {
            if let Ok(exit) = unsafe {
                self.library
                    .get::<unsafe extern "C" fn() -> bool>(b"ExitDll\0")
            } {
                unsafe {
                    exit();
                }
            }
        }
    }
}

#[cfg(target_os = "macos")]
impl Drop for LoadedModule {
    fn drop(&mut self) {
        // bundleExit is the symmetric partner to bundleEntry and
        // takes no arguments per the VST3 macOS spec — only
        // bundleEntry sees the CFBundleRef. Most plugins are
        // no-ops; some unregister CFPlugin factories here.
        if self.entered
            && let Some(ptr) = unsafe { self.bundle.function_ptr(BUNDLE_EXIT_SYMBOL) }
        {
            let exit: unsafe extern "C" fn() -> bool = unsafe { std::mem::transmute(ptr) };
            unsafe {
                exit();
            }
        }
    }
}

/// One loaded VST3 plugin instance.
///
/// Holds three COM smart pointers — component, audio processor,
/// edit controller — plus the dlopen handle that keeps the
/// underlying dylib mapped. When `Drop`s, the COM pointers
/// release their objects which triggers `terminate()` and
/// component disposal.
pub struct Vst3Plugin {
    info: PluginInfo,
    layouts: Vec<BusLayout>,
    active_layout: Option<BusLayout>,

    component: ComPtr<IComponent>,
    processor: ComPtr<IAudioProcessor>,
    controller: ComPtr<IEditController>,
    /// `true` when controller and component are *different* COM
    /// objects (separate-controller architecture) and we've wired
    /// their connection points.
    separate_controller: bool,
    component_cp: Option<ComPtr<IConnectionPoint>>,
    controller_cp: Option<ComPtr<IConnectionPoint>>,

    param_count: usize,
    processing: bool,

    /// Cached `IPlugView` for the plugin's editor. Created on
    /// `open()`, released on `close()` / Drop.
    view: Option<ComPtr<IPlugView>>,
    editor_open: bool,

    /// Host objects the plugin holds references to. These must outlive the
    /// component and controller, so they are declared last and released last.
    host: HostObjects,
    /// Hold the module open for the lifetime of the instance. Declared after
    /// the COM pointers and the host objects so it is unloaded last.
    _module: LoadedModule,
}

impl Vst3Plugin {
    fn load_from(info: &PluginInfo) -> Result<Self> {
        let module = unsafe { LoadedModule::open(&info.path) }?;
        let factory = module.factory()?;

        let cid = hex_to_tuid(&info.unique_id).ok_or_else(|| Error::LoadFailed {
            path: info.path.clone(),
            reason: format!("could not parse VST3 unique_id {:?}", info.unique_id),
        })?;

        // Create IComponent.
        let component_ptr =
            unsafe { create_instance::<IComponent>(&factory, &cid) }.ok_or_else(|| {
                Error::LoadFailed {
                    path: info.path.clone(),
                    reason: "factory.createInstance(IComponent) returned NULL".into(),
                }
            })?;
        let component = component_ptr;

        // Initialize the component. Many plugins accept a NULL
        // context (hosts only need to supply IHostApplication for
        // plugins that look it up via queryInterface).
        let host = HostObjects::create();

        // A NULL context works for simple plugins, but anything that stores or
        // queries the host crashes on the first real use. Hand it the host
        // application like every VST3 host does.
        if unsafe { component.initialize(host.application.as_ptr().cast::<FUnknown>()) }
            != kResultOk
        {
            return Err(Error::LoadFailed {
                path: info.path.clone(),
                reason: "IComponent::initialize returned non-OK".into(),
            });
        }

        // Cast to IAudioProcessor.
        let processor = component
            .as_com_ref()
            .cast::<IAudioProcessor>()
            .ok_or_else(|| Error::LoadFailed {
                path: info.path.clone(),
                reason: "component does not implement IAudioProcessor".into(),
            })?;

        // Look up the separate-controller class id; if present we
        // create a separate controller and connect to it. Otherwise
        // the component is itself the controller.
        let mut controller_cid: TUID = [0; 16];
        let cls_id_status = unsafe { component.getControllerClassId(&raw mut controller_cid) };
        let (controller, separate_controller) = if cls_id_status == kResultTrue {
            let ctrl_ptr = unsafe { create_instance::<IEditController>(&factory, &controller_cid) }
                .ok_or_else(|| Error::LoadFailed {
                    path: info.path.clone(),
                    reason: "factory.createInstance(IEditController) returned NULL".into(),
                })?;
            // VST3 gives `IEditController::initialize` a host *context*, and
            // the reference host passes the component handler. Controllers
            // that cast the context to `IComponentHandler` (iZotope VEA) fault
            // when they are handed the `IHostApplication` instead. Our handler
            // also exposes `IHostApplication` for the other direction.
            if unsafe { ctrl_ptr.initialize(host.component_handler.as_ptr().cast::<FUnknown>()) }
                != kResultOk
            {
                return Err(Error::LoadFailed {
                    path: info.path.clone(),
                    reason: "IEditController::initialize returned non-OK".into(),
                });
            }
            (ctrl_ptr, true)
        } else {
            // Single-component plugin — controller and component
            // share an object. Cast through queryInterface so the
            // refcount is correct.
            let ctrl = component
                .as_com_ref()
                .cast::<IEditController>()
                .ok_or_else(|| Error::LoadFailed {
                    path: info.path.clone(),
                    reason:
                        "component is not its own controller and didn't report a controller cid"
                            .into(),
                })?;
            (ctrl, false)
        };

        // Optional: connect the two connection points so the
        // plugin's component and controller can talk to each
        // other (param/audio synchronisation). Best-effort —
        // some plugins skip these even when the controller is
        // separate.
        let (component_cp, controller_cp) = if separate_controller {
            let cp_a = component.as_com_ref().cast::<IConnectionPoint>();
            let cp_b = controller.as_com_ref().cast::<IConnectionPoint>();
            if let (Some(a), Some(b)) = (&cp_a, &cp_b) {
                unsafe {
                    a.connect(b.as_com_ref().as_ptr().cast());
                    b.connect(a.as_com_ref().as_ptr().cast());
                }
            }
            (cp_a, cp_b)
        } else {
            (None, None)
        };

        // Editors call back into the component handler on the first parameter
        // change. Without one, plugins dereference a NULL handler and the
        // process exits with an access violation.
        unsafe { controller.setComponentHandler(host.component_handler.as_ptr()) };

        let param_count_raw = unsafe { controller.getParameterCount() }.max(0);
        #[allow(clippy::cast_sign_loss)]
        let param_count = param_count_raw as usize;

        // Never create or probe the editor view while loading: some plugins
        // build their UI on first `createView` and crash if that happens
        // outside the editor window's message loop. `has_editor` therefore
        // stays false unless the scanner reported it; `editor()` handles the
        // "create it now" case.
        let info = info.clone();

        Ok(Self {
            info,
            layouts: vec![BusLayout::stereo()],
            active_layout: None,
            component,
            processor,
            controller,
            separate_controller,
            component_cp,
            controller_cp,
            param_count,
            processing: false,
            view: None,
            editor_open: false,
            host,
            _module: module,
        })
    }

    /// The plugin's own reported latency, in samples.
    ///
    /// `IAudioProcessor::getLatencySamples` is only meaningful after
    /// `setupProcessing`, which `activate` does. A negative value means the
    /// plugin did not report one; the caller treats that as 0 and warns.
    #[must_use]
    pub fn reported_latency_samples(&self) -> Option<usize> {
        let latency = unsafe { self.processor.getLatencySamples() };
        usize::try_from(latency).ok()
    }

    /// Take the latest editor size a plugin requested, if any.
    pub fn take_editor_resize(&self) -> Option<(u32, u32)> {
        self.host
            .shared
            .pending_resize
            .lock()
            .ok()
            .and_then(|mut pending| pending.take())
    }
}

/// Call `IEditController::createView("editor")` and wrap the raw
/// pointer. Returns `None` when the plugin has no editor.
unsafe fn create_editor_view(controller: &ComPtr<IEditController>) -> Option<ComPtr<IPlugView>> {
    let raw = unsafe { controller.createView(ViewType::kEditor) };
    if raw.is_null() {
        return None;
    }
    unsafe { ComPtr::<IPlugView>::from_raw(raw) }
}

fn platform_type_for_handle(
    handle: truce_rack_core::editor::WindowHandle,
) -> (*const i8, *mut std::ffi::c_void) {
    use truce_rack_core::editor::WindowHandle;
    match handle {
        WindowHandle::NSView(p) => (kPlatformTypeNSView, p),
        WindowHandle::HWND(p) => (kPlatformTypeHWND, p),
        WindowHandle::X11(id) => (kPlatformTypeX11EmbedWindowID, id as *mut std::ffi::c_void),
    }
}

/// Run `factory.createInstance` for `I` and wrap the result as a
/// `ComPtr<I>`. The factory call uses the interface's `IID`
/// directly so the plugin returns the correct `*mut c_void`.
unsafe fn create_instance<I>(factory: &ComPtr<IPluginFactory>, cid: &TUID) -> Option<ComPtr<I>>
where
    I: vst3::Interface,
{
    let mut obj: *mut std::ffi::c_void = ptr::null_mut();
    // `com_scrape_types::Guid` and `TUID` share the same
    // `[i8; 16]` layout — reinterpret to avoid an extra copy.
    let iid_bytes: &TUID =
        unsafe { &*(std::ptr::from_ref::<vst3::com_scrape_types::Guid>(&I::IID).cast::<TUID>()) };
    let cid_ptr = cid.as_ptr();
    let iid_ptr = iid_bytes.as_ptr();
    if unsafe { factory.createInstance(cid_ptr, iid_ptr, &raw mut obj) } != kResultOk
        || obj.is_null()
    {
        return None;
    }
    unsafe { ComPtr::<I>::from_raw(obj.cast()) }
}

impl Drop for Vst3Plugin {
    fn drop(&mut self) {
        if self.processing {
            unsafe { self.processor.setProcessing(0) };
        }
        if self.active_layout.is_some() {
            unsafe { self.component.setActive(0) };
        }
        if let (Some(a), Some(b)) = (&self.component_cp, &self.controller_cp) {
            unsafe {
                a.disconnect(b.as_com_ref().as_ptr().cast());
                b.disconnect(a.as_com_ref().as_ptr().cast());
            }
        }
        if self.separate_controller {
            unsafe { self.controller.terminate() };
        }
        unsafe { self.component.terminate() };
    }
}

impl PluginCore for Vst3Plugin {
    fn info(&self) -> &PluginInfo {
        &self.info
    }
    fn active_layout(&self) -> Option<&BusLayout> {
        self.active_layout.as_ref()
    }
    fn supported_layouts(&self) -> &[BusLayout] {
        &self.layouts
    }

    fn parameter_count(&self) -> usize {
        self.param_count
    }

    fn parameter_info(&self, index: usize) -> Result<ParameterInfo> {
        if index >= self.param_count {
            return Err(Error::InvalidParameter(index));
        }
        let mut info = empty_parameter_info();
        let i32_index = i32::try_from(index).map_err(|_| Error::InvalidParameter(index))?;
        if unsafe { self.controller.getParameterInfo(i32_index, &raw mut info) } != kResultOk {
            return Err(Error::InvalidParameter(index));
        }
        Ok(vst3_param_info_to_rack(&info))
    }

    fn parameter_value(&self, index: usize) -> Result<f64> {
        if index >= self.param_count {
            return Err(Error::InvalidParameter(index));
        }
        let mut info = empty_parameter_info();
        let i32_index = i32::try_from(index).map_err(|_| Error::InvalidParameter(index))?;
        if unsafe { self.controller.getParameterInfo(i32_index, &raw mut info) } != kResultOk {
            return Err(Error::InvalidParameter(index));
        }
        Ok(unsafe { self.controller.getParamNormalized(info.id) })
    }

    fn parameter_value_string(&self, index: usize, _value: f64) -> Result<String> {
        // VST3 exposes IEditController::getParamStringByValue —
        // wiring it requires a TChar (UTF-16) buffer round-trip.
        // Tracked as a follow-on to avoid pulling in a wide-char
        // dep here.
        let _ = index;
        Err(Error::Other("vst3 parameter_value_string TODO".into()))
    }

    fn set_parameter(&mut self, index: usize, value: f64) -> Result<()> {
        if index >= self.param_count {
            return Err(Error::InvalidParameter(index));
        }
        let mut info = empty_parameter_info();
        let i32_index = i32::try_from(index).map_err(|_| Error::InvalidParameter(index))?;
        if unsafe { self.controller.getParameterInfo(i32_index, &raw mut info) } != kResultOk {
            return Err(Error::InvalidParameter(index));
        }
        let clamped = value.clamp(0.0, 1.0);
        if unsafe { self.controller.setParamNormalized(info.id, clamped) } != kResultOk {
            return Err(Error::Other(
                "IEditController::setParamNormalized failed".into(),
            ));
        }
        Ok(())
    }

    fn preset_count(&self) -> usize {
        // VST3 exposes presets via the `IUnitInfo` interface,
        // wired in a follow-on. Treat as zero for now.
        0
    }
    fn preset_info(&self, index: usize) -> Result<PresetInfo> {
        Err(Error::InvalidParameter(index))
    }
    fn load_preset(&mut self, _preset_number: i32) -> Result<()> {
        Err(Error::Other("vst3 preset loading not yet wired".into()))
    }

    fn save_state(&self) -> Result<Vec<u8>> {
        let stream = ComWrapper::new(MemoryStream::default());
        let stream_ptr = stream
            .to_com_ptr::<IBStream>()
            .ok_or_else(|| Error::Other("MemoryStream missing IBStream IID".into()))?;
        let status = unsafe { self.component.getState(stream_ptr.as_ptr()) };
        if status != kResultOk {
            return Err(Error::Other(format!(
                "IComponent::getState returned {status}"
            )));
        }
        // Split controllers keep their own parameter and UI state. The stream
        // position continues after the component section, which is exactly the
        // single-stream layout the VST3 state format specifies.
        if self.separate_controller {
            let status = unsafe { self.controller.getState(stream_ptr.as_ptr()) };
            // Some controllers do not implement their own state (E_NOTIMPL);
            // the component section written above is still their full state.
            if status != kResultOk && status != kNotImplemented && status != kResultFalse {
                return Err(Error::Other(format!(
                    "IEditController::getState returned {status}"
                )));
            }
        }
        Ok(stream.data.borrow().clone())
    }

    fn load_state(&mut self, bytes: &[u8]) -> Result<()> {
        let stream = ComWrapper::new(MemoryStream {
            data: std::cell::RefCell::new(bytes.to_vec()),
            position: std::cell::Cell::new(0),
        });
        let stream_ptr = stream
            .to_com_ptr::<IBStream>()
            .ok_or_else(|| Error::Other("MemoryStream missing IBStream IID".into()))?;
        let status = unsafe { self.component.setState(stream_ptr.as_ptr()) };
        if status != kResultOk {
            return Err(Error::Other(format!(
                "IComponent::setState returned {status}"
            )));
        }
        // Hand the rest of the stream to a split controller. The component has
        // already advanced the position past its own section.
        if self.separate_controller {
            let status = unsafe { self.controller.setState(stream_ptr.as_ptr()) };
            // A controller without its own state simply has nothing to read.
            if status != kResultOk && status != kNotImplemented && status != kResultFalse {
                return Err(Error::Other(format!(
                    "IEditController::setState returned {status}"
                )));
            }
        }
        Ok(())
    }

    fn activate(
        &mut self,
        layout: BusLayout,
        sample_rate: f64,
        max_block_size: usize,
    ) -> Result<()> {
        let mut input_arr = STEREO_ARRANGEMENT;
        let mut output_arr = STEREO_ARRANGEMENT;
        let _ = unsafe {
            self.processor
                .setBusArrangements(&raw mut input_arr, 1, &raw mut output_arr, 1)
        };

        // VST3 requires active buses before `IComponent::setActive`. Most
        // plugins default their buses to active, but some (iZotope VEA) reject
        // `setProcessing(true)` when the host never activated them.
        for dir in [
            BusDirections_::kInput as i32,
            BusDirections_::kOutput as i32,
        ] {
            let count =
                unsafe { self.component.getBusCount(MediaTypes_::kAudio as i32, dir) }.max(0);
            for index in 0..count {
                let _ = unsafe {
                    self.component
                        .activateBus(MediaTypes_::kAudio as i32, dir, index, 1)
                };
            }
        }

        let mut setup = ProcessSetup {
            #[allow(clippy::cast_possible_wrap)]
            processMode: ProcessModes_::kOffline as i32,
            #[allow(clippy::cast_possible_wrap)]
            symbolicSampleSize: SymbolicSampleSizes_::kSample32 as i32,
            maxSamplesPerBlock: i32::try_from(max_block_size).unwrap_or(i32::MAX),
            sampleRate: sample_rate,
        };
        if unsafe { self.processor.setupProcessing(&raw mut setup) } != kResultOk {
            return Err(Error::Other(
                "IAudioProcessor::setupProcessing failed".into(),
            ));
        }
        if unsafe { self.component.setActive(1) } != kResultOk {
            return Err(Error::Other("IComponent::setActive(true) failed".into()));
        }
        let processing_status = unsafe { self.processor.setProcessing(1) };
        // `E_NOTIMPL` is a "nothing to prepare" answer some plugins (iZotope
        // VEA) give even though they process normally; the SDK host treats it
        // as success too.
        if processing_status != kResultOk && processing_status != kNotImplemented {
            return Err(Error::Other(format!(
                "IAudioProcessor::setProcessing(true) failed ({processing_status})"
            )));
        }
        self.processing = true;
        self.active_layout = Some(layout);
        Ok(())
    }

    fn deactivate(&mut self) {
        if self.processing {
            unsafe { self.processor.setProcessing(0) };
            self.processing = false;
        }
        if self.active_layout.is_some() {
            unsafe { self.component.setActive(0) };
        }
        self.active_layout = None;
    }
    fn is_active(&self) -> bool {
        self.active_layout.is_some()
    }

    fn editor(&mut self) -> Option<&mut dyn truce_rack_core::editor::PluginEditor> {
        // Whether a plugin has an editor is only knowable by asking it for one,
        // and doing that at load time crashes some plugins. Offer the editor
        // and let `open()` report a plugin that genuinely has none.
        Some(self)
    }
}

impl truce_rack_core::editor::PluginEditor for Vst3Plugin {
    fn open(
        &mut self,
        parent: truce_rack_core::editor::WindowHandle,
        _scale: f64,
    ) -> truce_rack_core::error::Result<()> {
        if self.editor_open {
            return Ok(());
        }
        let view = unsafe { create_editor_view(&self.controller) }
            .ok_or_else(|| Error::Other("IEditController::createView returned NULL".into()))?;
        // The frame receives the plugin's resize requests; without it some
        // editors resize themselves into a zero-sized window or crash on
        // layout.
        unsafe { view.setFrame(self.host.plug_frame.as_ptr()) };
        let (type_str, parent_ptr) = platform_type_for_handle(parent);
        if unsafe { view.isPlatformTypeSupported(type_str) } != kResultOk {
            return Err(Error::Other(
                "IPlugView::isPlatformTypeSupported returned false".into(),
            ));
        }
        if unsafe { view.attached(parent_ptr, type_str) } != kResultOk {
            return Err(Error::Other("IPlugView::attached returned non-OK".into()));
        }
        self.view = Some(view);
        self.editor_open = true;
        Ok(())
    }

    fn close(&mut self) {
        if let Some(view) = self.view.take() {
            unsafe { view.removed() };
        }
        self.editor_open = false;
    }

    fn is_open(&self) -> bool {
        self.editor_open
    }

    fn size(&self) -> Option<(u32, u32)> {
        let view = self.view.as_ref()?;
        let mut rect = ViewRect {
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
        };
        if unsafe { view.getSize(&raw mut rect) } != kResultOk {
            return None;
        }
        let w = u32::try_from(rect.right - rect.left).ok()?;
        let h = u32::try_from(rect.bottom - rect.top).ok()?;
        Some((w, h))
    }

    fn is_resizable(&self) -> bool {
        let Some(view) = self.view.as_ref() else {
            return false;
        };
        unsafe { view.canResize() == kResultOk }
    }

    fn set_size(&mut self, width: u32, height: u32) -> Option<(u32, u32)> {
        let view = self.view.as_ref()?;
        let mut rect = ViewRect {
            left: 0,
            top: 0,
            right: i32::try_from(width).ok()?,
            bottom: i32::try_from(height).ok()?,
        };
        // Plugins may snap to a constraint via checkSizeConstraint.
        let _ = unsafe { view.checkSizeConstraint(&raw mut rect) };
        if unsafe { view.onSize(&raw mut rect) } != kResultOk {
            return None;
        }
        let w = u32::try_from(rect.right - rect.left).ok()?;
        let h = u32::try_from(rect.bottom - rect.top).ok()?;
        Some((w, h))
    }

    fn show(&mut self) {
        // VST3 attaches once and stays visible — no show/hide
        // separate from attached/removed.
    }

    fn hide(&mut self) {
        // Same as show — VST3 has no distinct hide.
    }
}

fn empty_parameter_info() -> Vst3ParameterInfo {
    Vst3ParameterInfo {
        id: 0,
        title: [0; 128],
        shortTitle: [0; 128],
        units: [0; 128],
        stepCount: 0,
        defaultNormalizedValue: 0.0,
        unitId: 0,
        flags: 0,
    }
}

fn vst3_param_info_to_rack(info: &Vst3ParameterInfo) -> ParameterInfo {
    let name = string128_to_string(&info.title);
    let short_name = string128_to_string(&info.shortTitle);
    let unit = string128_to_string(&info.units);
    let mut flags = truce_rack_core::info::ParameterFlags::empty();
    if info.flags & ParameterFlags_::kIsBypass != 0 {
        flags |= truce_rack_core::info::ParameterFlags::BYPASS;
    }
    if info.flags & ParameterFlags_::kCanAutomate != 0 {
        flags |= truce_rack_core::info::ParameterFlags::AUTOMATABLE;
    }
    if info.flags & ParameterFlags_::kIsHidden != 0 {
        flags |= truce_rack_core::info::ParameterFlags::HIDDEN;
    }
    if info.flags & ParameterFlags_::kIsReadOnly != 0 {
        flags |= truce_rack_core::info::ParameterFlags::READ_ONLY;
    }
    if info.flags & ParameterFlags_::kIsList != 0 {
        flags |= truce_rack_core::info::ParameterFlags::ENUMERATED;
    }
    ParameterInfo {
        id: info.id,
        name,
        short_name,
        unit,
        min: 0.0,
        max: 1.0,
        default: info.defaultNormalizedValue,
        step_count: u32::try_from(info.stepCount).unwrap_or(0),
        flags,
    }
}

/// VST3 `String128` is `[char16; 128]` (UTF-16). Walk the slice
/// until the first NUL and decode to UTF-8.
fn string128_to_string(buf: &[u16; 128]) -> String {
    let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    String::from_utf16_lossy(&buf[..len])
}

/// Translate a host [`TransportInfo`] snapshot into Steinberg's
/// `Vst::ProcessContext`. Only the fields the host reported get
/// their `k…Valid` flag set; everything else stays zero so the
/// plugin treats it as absent.
// `StatesAndFlags` is `c_int` or `c_uint` depending on platform, so
// the `as u32` casts are only redundant on some targets.
#[allow(clippy::unnecessary_cast)]
fn build_vst3_context(t: &TransportInfo, sample_rate: f64) -> Vst3ProcessContext {
    // SAFETY: ProcessContext is a repr(C) aggregate of integers,
    // floats, and small POD sub-structs (Chord, FrameRate). An
    // all-zero value is the valid "no flags set" state; we then
    // fill in the fields the host actually reported.
    let mut ctx: Vst3ProcessContext = unsafe { std::mem::zeroed() };
    ctx.sampleRate = sample_rate;

    let mut state: u32 = 0;
    if let Some(tempo) = t.tempo_bpm {
        ctx.tempo = tempo;
        state |= StatesAndFlags_::kTempoValid as u32;
    }
    if let Some((num, den)) = t.time_signature {
        ctx.timeSigNumerator = i32::try_from(num).unwrap_or(4);
        ctx.timeSigDenominator = i32::try_from(den).unwrap_or(4);
        state |= StatesAndFlags_::kTimeSigValid as u32;
    }
    if let Some(beats) = t.song_position_beats {
        // projectTimeMusic is in quarter notes (TQuarterNotes = f64).
        ctx.projectTimeMusic = beats;
        state |= StatesAndFlags_::kProjectTimeMusicValid as u32;
    }
    if let Some(samples) = t.song_position_samples {
        ctx.projectTimeSamples = samples;
    }
    if let Some(bar) = t.bar_start_beats {
        ctx.barPositionMusic = bar;
        state |= StatesAndFlags_::kBarPositionValid as u32;
    }
    if t.playing {
        state |= StatesAndFlags_::kPlaying as u32;
    }
    if t.recording {
        state |= StatesAndFlags_::kRecording as u32;
    }
    if t.loop_active {
        state |= StatesAndFlags_::kCycleActive as u32;
    }
    ctx.state = state;
    ctx
}

impl Plugin<f32> for Vst3Plugin {
    fn process(
        &mut self,
        buffer: &mut AudioBuffer<'_, f32>,
        events: &EventList,
        context: &mut ProcessContext<'_>,
    ) -> Result<ProcessStatus> {
        if !self.is_active() {
            return Err(Error::NotActivated);
        }
        let frames = buffer.num_frames();

        // Build an IEventList for the plugin's inputEvents slot.
        // We translate truce-rack MIDI events to VST3 Event structs.
        let mut translated = EventBuffer::default();
        for event in events {
            translated.push_rack(event);
        }
        let input_events_wrapper = ComWrapper::new(EventList3 {
            events: std::cell::RefCell::new(translated.events),
        });
        let input_events_ptr = input_events_wrapper
            .to_com_ptr::<IEventList>()
            .ok_or_else(|| Error::Other("EventList3 missing IEventList IID".into()))?;
        let output_events_wrapper = ComWrapper::new(EventList3::default());
        let output_events_ptr = output_events_wrapper
            .to_com_ptr::<IEventList>()
            .ok_or_else(|| Error::Other("EventList3 missing IEventList IID".into()))?;

        let main_inputs = buffer.main_inputs();
        let mut input_ptrs: Vec<*mut f32> =
            main_inputs.iter().map(|c| c.as_ptr().cast_mut()).collect();
        let mut input_bus = AudioBusBuffers {
            numChannels: i32::try_from(input_ptrs.len()).unwrap_or(0),
            silenceFlags: 0,
            __field0: AudioBusBuffers__type0 {
                channelBuffers32: input_ptrs.as_mut_ptr(),
            },
        };

        let main_outputs = buffer.main_outputs();
        let mut output_ptrs: Vec<*mut f32> =
            main_outputs.iter_mut().map(|c| c.as_mut_ptr()).collect();
        let mut output_bus = AudioBusBuffers {
            numChannels: i32::try_from(output_ptrs.len()).unwrap_or(0),
            silenceFlags: 0,
            __field0: AudioBusBuffers__type0 {
                channelBuffers32: output_ptrs.as_mut_ptr(),
            },
        };

        // Build the transport context up front so its backing
        // struct outlives the process call.
        let mut process_context = context
            .transport
            .map(|t| build_vst3_context(&t, context.sample_rate));

        let mut data = ProcessData {
            #[allow(clippy::cast_possible_wrap)]
            processMode: ProcessModes_::kOffline as i32,
            #[allow(clippy::cast_possible_wrap)]
            symbolicSampleSize: SymbolicSampleSizes_::kSample32 as i32,
            numSamples: i32::try_from(frames).unwrap_or(i32::MAX),
            numInputs: 1,
            numOutputs: 1,
            inputs: &raw mut input_bus,
            outputs: &raw mut output_bus,
            inputParameterChanges: ptr::null_mut::<IParameterChanges>(),
            outputParameterChanges: ptr::null_mut::<IParameterChanges>(),
            inputEvents: input_events_ptr.as_ptr(),
            outputEvents: output_events_ptr.as_ptr(),
            processContext: process_context
                .as_mut()
                .map_or(ptr::null_mut(), std::ptr::from_mut),
        };

        let processor_ptr = self.processor.as_ptr();
        let status = run_audio_block_with::<Vst3Plugin, i32>(FORMAT, -1, || unsafe {
            ((*(*processor_ptr).vtbl).process)(processor_ptr, &raw mut data)
        });
        if status == kResultOk {
            Ok(ProcessStatus::Continue)
        } else {
            Ok(ProcessStatus::Error)
        }
    }
}

// ---------------------------------------------------------------------------
// EventList3 — in-memory IEventList impl for MIDI in/out.
// ---------------------------------------------------------------------------

/// Translation buffer for truce-rack-core `EventList` → VST3 `Event[]`.
#[derive(Default)]
struct EventBuffer {
    events: Vec<Event>,
}

impl EventBuffer {
    fn push_rack(&mut self, event: &truce_rack_core::events::Event) {
        use truce_rack_core::events::{EventBody, MidiData};
        let offset = i32::try_from(event.sample_offset).unwrap_or(i32::MAX);
        let EventBody::Midi(body) = event.body else {
            return;
        };
        let header = |type_: u16| Event {
            busIndex: 0,
            sampleOffset: offset,
            ppqPosition: 0.0,
            flags: 0,
            r#type: type_,
            __field0: Event__type0 {
                noteOn: NoteOnEvent {
                    channel: 0,
                    pitch: 0,
                    tuning: 0.0,
                    velocity: 0.0,
                    length: 0,
                    noteId: -1,
                },
            },
        };
        match body {
            MidiData::NoteOn {
                channel,
                note,
                velocity,
            } => {
                let mut ev = header(u16::try_from(EventTypes_::kNoteOnEvent).unwrap_or(0));
                ev.__field0 = Event__type0 {
                    noteOn: NoteOnEvent {
                        channel: i16::from(channel),
                        pitch: i16::from(note),
                        tuning: 0.0,
                        velocity: f32::from(velocity) / 127.0,
                        length: 0,
                        noteId: -1,
                    },
                };
                self.events.push(ev);
            }
            MidiData::NoteOff {
                channel,
                note,
                velocity,
            } => {
                let mut ev = header(u16::try_from(EventTypes_::kNoteOffEvent).unwrap_or(0));
                ev.__field0 = Event__type0 {
                    noteOff: NoteOffEvent {
                        channel: i16::from(channel),
                        pitch: i16::from(note),
                        velocity: f32::from(velocity) / 127.0,
                        noteId: -1,
                        tuning: 0.0,
                    },
                };
                self.events.push(ev);
            }
            MidiData::PolyAftertouch {
                channel,
                note,
                pressure,
            } => {
                let mut ev = header(u16::try_from(EventTypes_::kPolyPressureEvent).unwrap_or(0));
                ev.__field0 = Event__type0 {
                    polyPressure: PolyPressureEvent {
                        channel: i16::from(channel),
                        pitch: i16::from(note),
                        pressure: f32::from(pressure) / 127.0,
                        noteId: -1,
                    },
                };
                self.events.push(ev);
            }
            // VST3 routes CC / ProgramChange / ChannelAftertouch /
            // PitchBend / Sysex through IParameterChanges or
            // IMidiMapping rather than IEventList. Wiring those is
            // a follow-on; for hosting test purposes notes are the
            // primary need.
            _ => {}
        }
    }
}

#[derive(Default)]
struct EventList3 {
    events: std::cell::RefCell<Vec<Event>>,
}

impl Class for EventList3 {
    type Interfaces = (IEventList,);
}

#[allow(clippy::cast_sign_loss)]
impl IEventListTrait for EventList3 {
    unsafe fn getEventCount(&self) -> i32 {
        i32::try_from(self.events.borrow().len()).unwrap_or(i32::MAX)
    }

    unsafe fn getEvent(&self, index: i32, out: *mut Event) -> i32 {
        if out.is_null() || index < 0 {
            return -1;
        }
        let events = self.events.borrow();
        let Some(event) = events.get(index as usize) else {
            return -1;
        };
        unsafe { *out = *event };
        kResultOk
    }

    unsafe fn addEvent(&self, event: *mut Event) -> i32 {
        if event.is_null() {
            return -1;
        }
        self.events.borrow_mut().push(unsafe { *event });
        kResultOk
    }
}

// ---------------------------------------------------------------------------
// MemoryStream — in-memory IBStream impl for state save/load.
// ---------------------------------------------------------------------------

/// Backing storage for the `IBStream` we hand to
/// `IComponent::setState` / `getState`. The plugin reads and
/// writes through `read`/`write`; the host inspects
/// `data` / `position` after the call.
#[derive(Default)]
struct MemoryStream {
    data: std::cell::RefCell<Vec<u8>>,
    position: std::cell::Cell<usize>,
}

impl Class for MemoryStream {
    type Interfaces = (IBStream,);
}

impl IBStreamTrait for MemoryStream {
    unsafe fn read(
        &self,
        buffer: *mut std::ffi::c_void,
        num_bytes: i32,
        num_bytes_read: *mut i32,
    ) -> i32 {
        if buffer.is_null() || num_bytes < 0 {
            return -1;
        }
        let pos = self.position.get();
        #[allow(clippy::cast_sign_loss)]
        let want = num_bytes as usize;
        let data = self.data.borrow();
        let available = data.len().saturating_sub(pos);
        let take = want.min(available);
        if take > 0 {
            unsafe {
                std::ptr::copy_nonoverlapping(data.as_ptr().add(pos), buffer.cast::<u8>(), take);
            }
        }
        self.position.set(pos + take);
        if !num_bytes_read.is_null() {
            unsafe {
                *num_bytes_read = i32::try_from(take).unwrap_or(i32::MAX);
            }
        }
        kResultOk
    }

    unsafe fn write(
        &self,
        buffer: *mut std::ffi::c_void,
        num_bytes: i32,
        num_bytes_written: *mut i32,
    ) -> i32 {
        if buffer.is_null() || num_bytes < 0 {
            return -1;
        }
        let pos = self.position.get();
        #[allow(clippy::cast_sign_loss)]
        let want = num_bytes as usize;
        let mut data = self.data.borrow_mut();
        if data.len() < pos + want {
            data.resize(pos + want, 0);
        }
        unsafe {
            std::ptr::copy_nonoverlapping(buffer.cast::<u8>(), data.as_mut_ptr().add(pos), want);
        }
        self.position.set(pos + want);
        if !num_bytes_written.is_null() {
            unsafe {
                *num_bytes_written = i32::try_from(want).unwrap_or(i32::MAX);
            }
        }
        kResultOk
    }

    #[allow(clippy::cast_possible_wrap)]
    unsafe fn seek(&self, pos: i64, mode: i32, result: *mut i64) -> i32 {
        // VST3 SDK SeekMode: 0 = `SeekSet`, 1 = `SeekCur`, 2 = `SeekEnd`.
        let data_len = self.data.borrow().len() as i64;
        let current = self.position.get() as i64;
        let new_pos = match mode {
            0 => pos,
            1 => current + pos,
            2 => data_len + pos,
            _ => return -1,
        };
        if new_pos < 0 {
            return -1;
        }
        #[allow(clippy::cast_sign_loss, clippy::cast_possible_truncation)]
        self.position.set(new_pos as usize);
        if !result.is_null() {
            unsafe {
                *result = new_pos;
            }
        }
        kResultOk
    }

    #[allow(clippy::cast_possible_wrap)]
    unsafe fn tell(&self, pos: *mut i64) -> i32 {
        if pos.is_null() {
            return -1;
        }
        unsafe {
            *pos = self.position.get() as i64;
        }
        kResultOk
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tuid_hex_roundtrip() {
        let cid: TUID = [
            0x01, 0x23, 0x45, 0x67, -0x10, -0x10, -0x10, -0x10, 0, 0, 0, 0, 0, 0, 0, 0,
        ];
        let hex = tuid_to_hex(&cid);
        let parsed = hex_to_tuid(&hex).expect("parse");
        assert_eq!(parsed, cid);
    }

    #[test]
    fn char8_skips_trailing_nul() {
        let mut arr = [0i8; 16];
        for (i, &b) in b"Hello".iter().enumerate() {
            // ASCII byte → i8 always fits losslessly; the cast is
            // bit-pattern-identical for `b` < 128.
            arr[i] = i8::try_from(b).expect("ASCII byte fits in i8");
        }
        assert_eq!(char8_array_to_string(&arr), "Hello");
    }
}
