// WHY THIS EXISTS
//
// This is the only file that may call into the plugin-host library. Everything
// else (CLI, chain, WAV, tests) talks to the small PluginBackend trait below,
// so replacing truce-rack with vst3-host means changing this file and the
// dependency, not rewriting the renderer.
//
// The spike deliberately loads plugins in-process. Phase 1 moves scanning and
// processing into the isolated sidecar and adds child-process scan probes.

use std::collections::HashSet;
use std::ffi::c_void;
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use truce_rack::core::buffer::{AudioBuffer, BusRange};
use truce_rack::core::bus::BusLayout;
use truce_rack::core::editor::{PluginEditor, WindowHandle};
use truce_rack::core::events::EventList;
use truce_rack::core::info::{PluginCategory, PluginInfo};
use truce_rack::core::plugin::{Plugin, PluginCore, ProcessContext, ProcessStatus};
use truce_rack::core::scanner::PluginScanner;
use truce_rack::core::Error as RackError;
use truce_rack::vst3::{default_vst3_paths, Vst3Plugin, Vst3Scanner};

/// Default per-bundle probe budget. One plugin gets one child process and this
/// long to answer; there is deliberately no limit on the whole scan.
pub const DEFAULT_SCAN_TIMEOUT_MS: u64 = 30_000;

/// How many directory levels below a scan root a `.vst3` bundle is found.
pub const MAX_SCAN_DEPTH: usize = 4;

use crate::protocol::{CliError, CliResult, ErrorCode};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScannedPlugin {
    pub name: String,
    pub vendor: String,
    pub version: u32,
    pub category: String,
    pub path: PathBuf,
    pub class_id: String,
    pub format: String,
    pub has_editor: bool,
    pub accepts_midi: bool,
    #[serde(skip)]
    pub(crate) info: PluginInfo,
}

impl ScannedPlugin {
    fn from_info(info: PluginInfo) -> Self {
        let category = match info.category {
            PluginCategory::Effect => "effect",
            PluginCategory::Instrument => "instrument",
            PluginCategory::NoteEffect => "note-effect",
            PluginCategory::Analyzer => "analyzer",
            PluginCategory::Tool => "tool",
        };
        Self {
            name: info.name.clone(),
            vendor: info.vendor.clone(),
            version: info.version,
            category: category.to_string(),
            path: info.path.clone(),
            class_id: info.unique_id.clone(),
            format: info.format.to_string(),
            has_editor: info.has_editor,
            accepts_midi: info.accepts_midi,
            info,
        }
    }

    /// Builds the minimum PluginInfo a load needs from a chain entry. The
    /// scanner later replaces the display metadata with the plugin's own.
    pub fn from_path_and_class(
        path: impl AsRef<Path>,
        class_id: &str,
    ) -> CliResult<Self> {
        let path = validate_plugin_path(path.as_ref())?;
        let class_id = validate_class_id(class_id)?;
        let name = path
            .file_stem()
            .and_then(|stem| stem.to_str())
            .unwrap_or("VST3 plugin")
            .to_string();
        Ok(Self::from_info(PluginInfo {
            name,
            vendor: String::new(),
            version: 0,
            category: PluginCategory::Effect,
            path,
            unique_id: class_id,
            format: "vst3",
            has_editor: false,
            accepts_midi: false,
        }))
    }

    /// Build a scan entry from a child probe's metadata.
    fn from_probe(probe: ProbeClass) -> Self {
        let category = match probe.category.as_str() {
            "instrument" => PluginCategory::Instrument,
            "note-effect" => PluginCategory::NoteEffect,
            "analyzer" => PluginCategory::Analyzer,
            "tool" => PluginCategory::Tool,
            _ => PluginCategory::Effect,
        };
        Self::from_info(PluginInfo {
            name: probe.name,
            vendor: probe.vendor,
            version: probe.version,
            category,
            path: probe.path,
            unique_id: probe.class_id,
            format: "vst3",
            has_editor: probe.has_editor,
            accepts_midi: probe.accepts_midi,
        })
    }
}

impl ProbeClass {
    /// Convert loaded metadata into the JSON the child process writes.
    #[must_use]
    pub fn from_info(info: PluginInfo) -> Self {
        let category = match info.category {
            PluginCategory::Effect => "effect",
            PluginCategory::Instrument => "instrument",
            PluginCategory::NoteEffect => "note-effect",
            PluginCategory::Analyzer => "analyzer",
            PluginCategory::Tool => "tool",
        };
        Self {
            name: info.name,
            vendor: info.vendor,
            version: info.version,
            category: category.to_string(),
            path: info.path,
            class_id: info.unique_id,
            format: info.format.to_string(),
            has_editor: info.has_editor,
            accepts_midi: info.accepts_midi,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanFailure {
    pub path: PathBuf,
    pub reason: String,
}

/// The JSON a per-bundle child probe writes. It carries only display and
/// routing metadata; loading a plugin builds its own minimal descriptor.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeClass {
    pub name: String,
    pub vendor: String,
    pub version: u32,
    pub category: String,
    pub path: PathBuf,
    pub class_id: String,
    pub format: String,
    pub has_editor: bool,
    pub accepts_midi: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanOutcome {
    pub dirs: Vec<PathBuf>,
    pub plugins: Vec<ScannedPlugin>,
    pub failed: Vec<ScanFailure>,
    pub elapsed_ms: u128,
}

/// Native parent handle for an editor. Kept as an integer so the trait does
/// not leak the plugin library's WindowHandle type.
#[derive(Debug, Clone, Copy)]
pub struct EditorParent(pub isize);

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EditorInfo {
    pub width: u32,
    pub height: u32,
    pub resizable: bool,
}

pub trait PluginBackend {
    type Plugin;

    fn load(
        &self,
        plugin: &ScannedPlugin,
        state: Option<&[u8]>,
        sample_rate: f64,
        block_size: usize,
    ) -> CliResult<Self::Plugin>;
    fn get_state(&self, plugin: &Self::Plugin) -> CliResult<Vec<u8>>;
    fn process_block(
        &self,
        plugin: &mut Self::Plugin,
        input_l: &[f32],
        input_r: &[f32],
        output_l: &mut [f32],
        output_r: &mut [f32],
        sample_rate: f64,
        max_block_size: usize,
    ) -> CliResult<()>;
    fn latency_samples(&self, plugin: &Self::Plugin) -> usize;
    /// Optional warning about the latency the plugin reported.
    fn latency_warning(&self, _plugin: &Self::Plugin) -> Option<String> {
        None
    }
    fn open_editor(
        &self,
        plugin: &mut Self::Plugin,
        parent: EditorParent,
    ) -> CliResult<EditorInfo>;
    fn editor_idle(&self, plugin: &mut Self::Plugin);
    fn close_editor(&self, plugin: &mut Self::Plugin);
}

pub struct HostedPlugin {
    plugin: Vst3Plugin,
    latency_samples: usize,
    latency_reported: bool,
}

pub struct TruceRackBackend {
    scanner: Vst3Scanner,
}

impl TruceRackBackend {
    pub fn new() -> Self {
        Self {
            scanner: Vst3Scanner::new(),
        }
    }

    /// Scan the standard VST3 folders plus `custom_dirs`, probing every bundle
    /// in its own child process with a per-bundle timeout.
    ///
    /// The standard folders are always included: adding a folder must add to
    /// the scan, never replace it.
    pub fn scan_with_timeout(
        &self,
        custom_dirs: &[PathBuf],
        timeout_ms: u64,
    ) -> CliResult<ScanOutcome> {
        let started = Instant::now();
        let custom = custom_dirs
            .iter()
            .map(|dir| validate_scan_dir(dir))
            .collect::<CliResult<Vec<_>>>()?;
        let scan_dirs = merge_scan_dirs(default_vst3_paths(), &custom);
        let custom_keys: HashSet<String> = custom.iter().map(|dir| path_key(dir)).collect();

        let mut plugins = Vec::new();
        let mut failed = Vec::new();
        let mut seen_bundles = HashSet::new();
        let mut seen_classes = HashSet::new();

        for dir in &scan_dirs {
            if !dir.is_dir() {
                if custom_keys.contains(&path_key(dir)) {
                    failed.push(ScanFailure {
                        path: dir.clone(),
                        reason: "scan folder does not exist".to_string(),
                    });
                }
                continue;
            }

            for bundle in discover_bundles(dir, MAX_SCAN_DEPTH) {
                if !seen_bundles.insert(path_key(&bundle)) {
                    continue;
                }
                probe_into(
                    &bundle,
                    timeout_ms,
                    &mut plugins,
                    &mut failed,
                    &mut seen_classes,
                );
            }
        }

        sort_plugins(&mut plugins);

        Ok(ScanOutcome {
            dirs: scan_dirs,
            plugins,
            failed,
            elapsed_ms: started.elapsed().as_millis(),
        })
    }

    /// Probe a specific list of bundles, used by Settings > Retry so retrying
    /// one Plugin does not rescan every folder.
    pub fn scan_bundles(&self, bundles: &[PathBuf], timeout_ms: u64) -> CliResult<ScanOutcome> {
        let started = Instant::now();
        let mut plugins = Vec::new();
        let mut failed = Vec::new();
        let mut seen_classes = HashSet::new();
        for bundle in bundles {
            let bundle = validate_plugin_path(bundle)?;
            probe_into(
                &bundle,
                timeout_ms,
                &mut plugins,
                &mut failed,
                &mut seen_classes,
            );
        }
        sort_plugins(&mut plugins);
        Ok(ScanOutcome {
            dirs: Vec::new(),
            plugins,
            failed,
            elapsed_ms: started.elapsed().as_millis(),
        })
    }

    /// Ask the plugin for the editor size a resize request asked for.
    pub fn take_editor_resize(&self, plugin: &HostedPlugin) -> Option<(u32, u32)> {
        plugin.plugin.take_editor_resize()
    }

    /// Forward a manual window resize to the plugin's editor view.
    pub fn resize_editor(
        &self,
        plugin: &mut HostedPlugin,
        width: u32,
        height: u32,
    ) -> Option<(u32, u32)> {
        plugin.plugin.set_size(width, height)
    }

    fn load_raw(
        &self,
        descriptor: &ScannedPlugin,
        state: Option<&[u8]>,
        sample_rate: f64,
        block_size: usize,
    ) -> CliResult<Vst3Plugin> {
        if !(sample_rate.is_finite() && sample_rate > 0.0) {
            return Err(CliError::bad_args("sample rate must be positive"));
        }
        if block_size == 0 {
            return Err(CliError::bad_args("block size must be positive"));
        }
        let mut plugin = self
            .scanner
            .load(&descriptor.info)
            .map_err(|error| load_error("load", descriptor, error))?;
        if let Some(state) = state {
            plugin
                .load_state(state)
                .map_err(|error| load_error("set state", descriptor, error))?;
        }
        plugin
            .activate(BusLayout::stereo(), sample_rate, block_size)
            .map_err(|error| load_error("activate", descriptor, error))?;
        Ok(plugin)
    }

    fn process_raw(
        &self,
        plugin: &mut Vst3Plugin,
        input_l: &[f32],
        input_r: &[f32],
        output_l: &mut [f32],
        output_r: &mut [f32],
        frames: usize,
        sample_rate: f64,
        max_block_size: usize,
    ) -> CliResult<()> {
        let inputs: [&[f32]; 2] = [&input_l[..frames], &input_r[..frames]];
        let mut outputs: [&mut [f32]; 2] =
            [&mut output_l[..frames], &mut output_r[..frames]];
        let ranges = [BusRange::new(0, 2)];
        let mut buffer = AudioBuffer::new(&inputs, &mut outputs, frames, &ranges, &ranges);
        let events = EventList::new();
        let mut output_events = EventList::new();
        let mut context = ProcessContext {
            sample_rate,
            max_block_size,
            transport: None,
            output_events: &mut output_events,
        };

        match Plugin::<f32>::process(plugin, &mut buffer, &events, &mut context) {
            Ok(ProcessStatus::Continue | ProcessStatus::Sleep | ProcessStatus::Tail { .. }) => {
                Ok(())
            }
            Ok(ProcessStatus::Error) => Err(CliError::new(
                ErrorCode::PluginCrash,
                "plugin reported an error while processing",
            )),
            Err(error) => Err(process_error(error)),
        }
    }
}

impl Default for TruceRackBackend {
    fn default() -> Self {
        Self::new()
    }
}

impl PluginBackend for TruceRackBackend {
    type Plugin = HostedPlugin;

    fn load(
        &self,
        plugin: &ScannedPlugin,
        state: Option<&[u8]>,
        sample_rate: f64,
        block_size: usize,
    ) -> CliResult<Self::Plugin> {
        // One instance per job: the reported latency comes from this instance,
        // not from a throw-away impulse probe.
        let actual = self.load_raw(plugin, state, sample_rate, block_size)?;
        let reported = actual.reported_latency_samples();
        Ok(HostedPlugin {
            plugin: actual,
            latency_samples: reported.unwrap_or(0),
            latency_reported: reported.is_some(),
        })
    }

    fn latency_warning(&self, plugin: &Self::Plugin) -> Option<String> {
        (!plugin.latency_reported).then(|| {
            "plugin did not report latency; assuming 0 samples".to_string()
        })
    }

    fn get_state(&self, plugin: &Self::Plugin) -> CliResult<Vec<u8>> {
        plugin
            .plugin
            .save_state()
            .map_err(|error| state_error("save state", error))
    }

    fn process_block(
        &self,
        plugin: &mut Self::Plugin,
        input_l: &[f32],
        input_r: &[f32],
        output_l: &mut [f32],
        output_r: &mut [f32],
        sample_rate: f64,
        max_block_size: usize,
    ) -> CliResult<()> {
        let frames = input_l
            .len()
            .min(input_r.len())
            .min(output_l.len())
            .min(output_r.len());
        self.process_raw(
            &mut plugin.plugin,
            input_l,
            input_r,
            output_l,
            output_r,
            frames,
            sample_rate,
            max_block_size,
        )
    }

    fn latency_samples(&self, plugin: &Self::Plugin) -> usize {
        plugin.latency_samples
    }

    fn open_editor(
        &self,
        plugin: &mut Self::Plugin,
        parent: EditorParent,
    ) -> CliResult<EditorInfo> {
        let editor = plugin
            .plugin
            .editor()
            .ok_or_else(|| CliError::new(ErrorCode::LoadFailed, "plugin has no editor"))?;
        editor
            .open(WindowHandle::HWND(parent.0 as *mut c_void), 1.0)
            .map_err(|error| CliError::new(ErrorCode::LoadFailed, format!("open editor: {error}")))?;
        editor.show();
        let mut size = editor.size().unwrap_or((900, 650));
        // Some VST3 editors report a placeholder size until the host asks for
        // a real one. set_size also lets the plugin apply its own constraints.
        if size.0 < 32 || size.1 < 32 {
            size = editor
                .set_size(900, 650)
                .filter(|(width, height)| *width >= 32 && *height >= 32)
                .unwrap_or((900, 650));
        }
        Ok(EditorInfo {
            width: size.0,
            height: size.1,
            resizable: editor.is_resizable(),
        })
    }

    fn editor_idle(&self, plugin: &mut Self::Plugin) {
        if let Some(editor) = plugin.plugin.editor() {
            editor.on_idle();
        }
    }

    fn close_editor(&self, plugin: &mut Self::Plugin) {
        if let Some(editor) = plugin.plugin.editor() {
            editor.close();
        }
    }
}

pub fn validate_plugin_path(path: &Path) -> CliResult<PathBuf> {
    if path.as_os_str().is_empty() || !path.is_absolute() {
        return Err(CliError::bad_args(format!(
            "plugin path must be absolute: {}",
            path.display()
        )));
    }
    if path.components().any(|part| matches!(part, Component::ParentDir)) {
        return Err(CliError::bad_args(format!(
            "plugin path may not contain '..': {}",
            path.display()
        )));
    }
    let is_vst3 = path
        .file_name()
        .and_then(|name| name.to_str())
        .map(|name| name.to_ascii_lowercase().ends_with(".vst3"))
        .unwrap_or(false);
    if !is_vst3 {
        return Err(CliError::bad_args(format!(
            "plugin path must end in .vst3: {}",
            path.display()
        )));
    }
    if !path.exists() {
        return Err(CliError::new(
            ErrorCode::PluginMissing,
            format!("plugin does not exist: {}", path.display()),
        ));
    }
    Ok(path.to_path_buf())
}

pub fn validate_class_id(class_id: &str) -> CliResult<String> {
    let trimmed = class_id.trim();
    if trimmed.len() != 32 || !trimmed.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(CliError::bad_args(
            "class id must be the 32-character VST3 CID hex string shown by scan",
        ));
    }
    Ok(trimmed.to_ascii_lowercase())
}

fn validate_scan_dir(dir: &Path) -> CliResult<PathBuf> {
    if !dir.is_absolute() {
        return Err(CliError::bad_args(format!(
            "scan folder must be absolute: {}",
            dir.display()
        )));
    }
    if dir.components().any(|part| matches!(part, Component::ParentDir)) {
        return Err(CliError::bad_args(format!(
            "scan folder may not contain '..': {}",
            dir.display()
        )));
    }
    Ok(dir.to_path_buf())
}

fn probe_into(
    bundle: &Path,
    timeout_ms: u64,
    plugins: &mut Vec<ScannedPlugin>,
    failed: &mut Vec<ScanFailure>,
    seen_classes: &mut HashSet<(String, String)>,
) {
    match probe_bundle(bundle, timeout_ms) {
        Ok(classes) if classes.is_empty() => failed.push(ScanFailure {
            path: bundle.to_path_buf(),
            reason: "no effect or instrument class found".to_string(),
        }),
        Ok(classes) => {
            for class in classes {
                let key = (path_key(&class.path), class.class_id.to_ascii_lowercase());
                if seen_classes.insert(key) {
                    plugins.push(ScannedPlugin::from_probe(class));
                }
            }
        }
        Err(reason) => failed.push(ScanFailure {
            path: bundle.to_path_buf(),
            reason,
        }),
    }
}

fn sort_plugins(plugins: &mut [ScannedPlugin]) {
    plugins.sort_by(|a, b| {
        a.name
            .to_ascii_lowercase()
            .cmp(&b.name.to_ascii_lowercase())
            .then_with(|| a.class_id.cmp(&b.class_id))
    });
}

/// Standard folders first, then custom ones, without duplicates. A custom
/// folder never drops a standard folder from the scan.
fn merge_scan_dirs(defaults: Vec<PathBuf>, custom: &[PathBuf]) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for dir in defaults.into_iter().chain(custom.iter().cloned()) {
        if seen.insert(path_key(&dir)) {
            out.push(dir);
        }
    }
    out
}

/// Every `.vst3` entry at or below `root`, up to `max_depth` directories deep.
/// `.VST3` and `.vst3` are both matched; the extension test is
/// case-insensitive because Windows installers are inconsistent about it.
fn discover_bundles(root: &Path, max_depth: usize) -> Vec<PathBuf> {
    let mut out = Vec::new();
    visit_bundles(root, 0, max_depth, &mut out);
    out.sort_by(|a, b| path_key(a).cmp(&path_key(b)));
    out
}

fn visit_bundles(dir: &Path, depth: usize, max_depth: usize, out: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path
            .file_name()
            .and_then(|name| name.to_str())
            .map(|name| name.to_ascii_lowercase().ends_with(".vst3"))
            .unwrap_or(false)
        {
            out.push(path);
            continue;
        }
        if depth >= max_depth {
            continue;
        }
        if entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false) {
            visit_bundles(&path, depth + 1, max_depth, out);
        }
    }
}

/// Probe one bundle in a child process of this same executable.
///
/// A plugin that crashes or hangs while its module loads takes the child down
/// with it; the parent only ever sees an exit code or a timeout. The child
/// writes the classes to a temp file so plugin stdout can never corrupt the
/// result.
fn probe_bundle(bundle: &Path, timeout_ms: u64) -> Result<Vec<ProbeClass>, String> {
    static PROBE_SEQ: AtomicU64 = AtomicU64::new(0);
    let exe = std::env::current_exe()
        .map_err(|error| format!("could not locate the host executable: {error}"))?;
    let out_path = std::env::temp_dir().join(format!(
        "blahblah-vst-probe-{}-{}.json",
        std::process::id(),
        PROBE_SEQ.fetch_add(1, Ordering::Relaxed)
    ));

    let mut command = Command::new(exe);
    command
        .arg("scan-one")
        .arg("--path")
        .arg(bundle)
        .arg("--out")
        .arg(&out_path)
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        // CREATE_NO_WINDOW: one probe per bundle must not flash a console.
        command.creation_flags(0x0800_0000);
    }

    let mut child = command
        .spawn()
        .map_err(|error| format!("could not start a probe process: {error}"))?;
    let deadline = Instant::now() + Duration::from_millis(timeout_ms.max(1));
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                if !status.success() {
                    let _ = std::fs::remove_file(&out_path);
                    return Err(match status.code() {
                        Some(code) => {
                            format!("crashed or failed while scanning (exit code {code})")
                        }
                        None => "crashed while scanning (no exit code)".to_string(),
                    });
                }
                break;
            }
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    let _ = std::fs::remove_file(&out_path);
                    return Err(format!("timed out after {timeout_ms} ms"));
                }
                std::thread::sleep(Duration::from_millis(25));
            }
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = std::fs::remove_file(&out_path);
                return Err(format!("probe process failed: {error}"));
            }
        }
    }

    let text = std::fs::read_to_string(&out_path)
        .map_err(|error| format!("probe wrote no result: {error}"))?;
    let _ = std::fs::remove_file(&out_path);
    serde_json::from_str(&text).map_err(|error| {
        // A truncated result means the probe died after it started writing;
        // report it the same way as any other crash so it is marked unstable.
        format!("probe crashed while writing its result ({error})")
    })
}

fn path_key(path: &Path) -> String {
    path.to_string_lossy().to_ascii_lowercase()
}

fn load_error(stage: &str, plugin: &ScannedPlugin, error: RackError) -> CliError {
    let code = match &error {
        RackError::PluginNotFound(_) => ErrorCode::PluginMissing,
        RackError::Io(_) => ErrorCode::Io,
        RackError::Panic { .. } => ErrorCode::PluginCrash,
        _ => ErrorCode::LoadFailed,
    };
    CliError::new(
        code,
        format!("{stage} {}: {error}", plugin.path.display()),
    )
    .with_plugin(plugin.class_id.clone())
}

fn process_error(error: RackError) -> CliError {
    let code = match &error {
        RackError::Panic { .. } => ErrorCode::PluginCrash,
        RackError::NotActivated => ErrorCode::LoadFailed,
        _ => ErrorCode::PluginCrash,
    };
    CliError::new(code, format!("processing failed: {error}"))
}

fn state_error(stage: &str, error: RackError) -> CliError {
    let code = match &error {
        RackError::Panic { .. } => ErrorCode::PluginCrash,
        RackError::Io(_) => ErrorCode::Io,
        _ => ErrorCode::LoadFailed,
    };
    CliError::new(code, format!("{stage}: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_root(label: &str) -> PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|value| value.as_nanos())
            .unwrap_or(0);
        let root = std::env::temp_dir().join(format!(
            "blahblah-scan-test-{label}-{}-{nanos}",
            std::process::id()
        ));
        std::fs::create_dir_all(&root).expect("create temp root");
        root
    }

    fn touch(path: &Path) {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).expect("create parent dir");
        }
        std::fs::write(path, b"bundle").expect("write bundle marker");
    }

    #[test]
    fn merge_scan_dirs_keeps_standard_folders_and_dedupes() {
        let defaults = vec![PathBuf::from(r"C:\Program Files\Common Files\VST3")];
        let custom = vec![
            PathBuf::from(r"D:\Plugins"),
            PathBuf::from(r"d:\plugins"),
            PathBuf::from(r"C:\Program Files\Common Files\VST3"),
        ];
        let merged = merge_scan_dirs(defaults, &custom);
        assert_eq!(
            merged,
            vec![
                PathBuf::from(r"C:\Program Files\Common Files\VST3"),
                PathBuf::from(r"D:\Plugins"),
            ]
        );
    }

    #[test]
    fn discover_bundles_matches_case_and_stops_at_four_levels() {
        let root = temp_root("depth");
        touch(&root.join("Top.VST3"));
        touch(&root.join("Vendor").join("Nested.vst3"));
        touch(&root.join("a/b/c/d/Deep.vst3"));
        touch(&root.join("a/b/c/d/e/TooDeep.vst3"));
        touch(&root.join("Unrelated.txt"));

        let found = discover_bundles(&root, MAX_SCAN_DEPTH);
        let names: Vec<String> = found
            .iter()
            .map(|path| {
                path.file_name()
                    .expect("file name")
                    .to_string_lossy()
                    .into_owned()
            })
            .collect();

        assert!(names.contains(&"Top.VST3".to_string()));
        assert!(names.contains(&"Nested.vst3".to_string()));
        assert!(names.contains(&"Deep.vst3".to_string()));
        assert!(!names.contains(&"TooDeep.vst3".to_string()));
        assert!(!names.contains(&"Unrelated.txt".to_string()));

        std::fs::remove_dir_all(&root).ok();
    }
}
