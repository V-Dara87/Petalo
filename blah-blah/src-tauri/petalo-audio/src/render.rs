//! Mixing a Render Plan into a stereo 32-bit float WAV.
//!
//! Scheduling mirrors what `mixdownAudio` (exportRunner.js) asks Web Audio to
//! do with the same plan, so the Wet Bounce and the export sound the same:
//!
//! - speed 1: `AudioBufferSourceNode.start(when, offset, duration)`. Output
//!   frame `n` reads source position `offset*sr + (n - when*sr)`, linearly
//!   interpolated when that is fractional (sub-sample accurate start).
//! - speed != 1: the source slice is time-stretched (WSOLA, `stretch.rs`) and
//!   the whole stretched buffer starts at `when`.
//! - gain: constant `volume`, or the item's gain points interpolated linearly
//!   (`linearRampToValueAtTime` between 10 ms points).

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Instant;

use crate::decode::{Decoded, Decoder};
use crate::plan::{PlanItem, RenderPlan};
use crate::stretch::time_stretch;

/// Sources decoded at the same time. Decoding is mostly ffmpeg process time,
/// so a few in parallel hide its start-up cost; more only adds memory.
const DECODE_PARALLELISM: usize = 4;

#[derive(Debug, Clone, PartialEq)]
pub struct RenderReport {
    pub frames: u64,
    pub items_mixed: usize,
    pub items_skipped: usize,
    pub peak: f32,
    pub decode_ms: u128,
    pub total_ms: u128,
}

#[derive(Debug, Clone, PartialEq)]
pub enum RenderError {
    Cancelled,
    Failed(String),
}

impl std::fmt::Display for RenderError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            RenderError::Cancelled => write!(f, "render cancelled"),
            RenderError::Failed(message) => write!(f, "{message}"),
        }
    }
}

impl From<String> for RenderError {
    fn from(message: String) -> Self {
        RenderError::Failed(message)
    }
}

/// The file and window an item decodes; equal keys decode to equal samples.
type DecodeKey<'a> = (&'a str, u64, u64);

fn decode_key(item: &PlanItem) -> DecodeKey<'_> {
    (item.source_path.as_deref().unwrap_or_default(), item.decode_start.to_bits(), item.decode_end.to_bits())
}

/// Longest repeated sound kept decoded between uses.
const KEEP_SECONDS: usize = 10;

/// Mix the plan into memory. `progress` receives 0..1 after each item.
pub fn mix_plan(
    plan: &RenderPlan,
    decoder: &dyn Decoder,
    cancel: &AtomicBool,
    progress: &mut dyn FnMut(f64),
) -> Result<(Decoded, RenderReport), RenderError> {
    plan.validate()?;
    let unresolved = plan.unresolved();
    if !unresolved.is_empty() {
        return Err(RenderError::Failed(format!(
            "these clips have no media file on disk: {}",
            unresolved.join(", ")
        )));
    }

    let started = Instant::now();
    let frames = usize::try_from(plan.frames).map_err(|_| "render plan is too long".to_string())?;
    let mut out = Decoded { left: vec![0.0; frames], right: vec![0.0; frames] };
    let sr = plan.sample_rate;
    let total = plan.items.len().max(1);
    let mut decode_ms = 0u128;
    let mut mixed = 0usize;
    let mut skipped = 0usize;

    let mut uses: HashMap<DecodeKey, usize> = HashMap::new();
    for item in &plan.items {
        *uses.entry(decode_key(item)).or_default() += 1;
    }
    let mut kept: HashMap<DecodeKey, Arc<Decoded>> = HashMap::new();

    for (batch_index, batch) in plan.items.chunks(DECODE_PARALLELISM).enumerate() {
        if cancel.load(Ordering::Relaxed) {
            return Err(RenderError::Cancelled);
        }
        let decode_started = Instant::now();
        // The same sound effect played many times is decoded once.
        let mut missing: Vec<&PlanItem> = Vec::new();
        for item in batch {
            let key = decode_key(item);
            if !kept.contains_key(&key) && !missing.iter().any(|other| decode_key(other) == key) {
                missing.push(item);
            }
        }
        let decoded: Vec<Result<Decoded, String>> = std::thread::scope(|scope| {
            let handles: Vec<_> = missing
                .iter()
                .map(|&item| {
                    scope.spawn(move || {
                        let path = item.source_path.as_deref().unwrap_or_default();
                        decoder
                            .decode(path, item.decode_start, item.decode_end - item.decode_start, sr)
                            .map_err(|error| format!("clip \"{}\": {error}", item.name))
                    })
                })
                .collect();
            handles
                .into_iter()
                .map(|handle| handle.join().unwrap_or_else(|_| Err("decoder thread panicked".to_string())))
                .collect()
        });
        decode_ms += decode_started.elapsed().as_millis();

        for (item, buffer) in missing.iter().zip(decoded) {
            kept.insert(decode_key(item), Arc::new(buffer?));
        }

        for item in batch {
            if schedule_item(item, &kept[&decode_key(item)], sr, &mut out) {
                mixed += 1;
            } else {
                skipped += 1;
            }
        }
        // Only short sounds that play again stay in memory.
        kept.retain(|key, buffer| uses[key] > 1 && buffer.frames() <= sr as usize * KEEP_SECONDS);
        let done = ((batch_index + 1) * DECODE_PARALLELISM).min(plan.items.len());
        progress(done as f64 / total as f64);
    }

    let peak = out
        .left
        .iter()
        .chain(out.right.iter())
        .fold(0.0f32, |peak, sample| peak.max(sample.abs()));
    let report = RenderReport {
        frames: plan.frames,
        items_mixed: mixed,
        items_skipped: skipped,
        peak,
        decode_ms,
        total_ms: started.elapsed().as_millis(),
    };
    Ok((out, report))
}

/// Mix the plan and write it to `out_path` as a stereo float WAV. The file
/// appears only when complete: it is written next to the target and renamed.
pub fn render_plan(
    plan: &RenderPlan,
    decoder: &dyn Decoder,
    out_path: &Path,
    cancel: &AtomicBool,
    progress: &mut dyn FnMut(f64),
) -> Result<RenderReport, RenderError> {
    let started = Instant::now();
    let (audio, mut report) = mix_plan(plan, decoder, cancel, progress)?;
    if cancel.load(Ordering::Relaxed) {
        return Err(RenderError::Cancelled);
    }
    let part = part_path(out_path);
    let written = write_wav_f32(&part, &audio, plan.sample_rate).and_then(|()| {
        fs::rename(&part, out_path)
            .map_err(|error| format!("could not move {} into place: {error}", part.display()))
    });
    if let Err(error) = written {
        let _ = fs::remove_file(&part);
        return Err(RenderError::Failed(error));
    }
    report.total_ms = started.elapsed().as_millis();
    Ok(report)
}

fn part_path(path: &Path) -> PathBuf {
    let mut name = path.file_name().map(|n| n.to_os_string()).unwrap_or_default();
    name.push(".part");
    path.with_file_name(name)
}

/// Returns false when nothing of the item falls inside the decoded window.
fn schedule_item(item: &PlanItem, buffer: &Decoded, sr: u32, out: &mut Decoded) -> bool {
    let srf = f64::from(sr);
    let buffer_frames = buffer.frames();
    let buffer_duration = buffer_frames as f64 / srf;
    let buffer_offset = item.source_offset - item.decode_start;
    if buffer_offset >= buffer_duration {
        return false;
    }
    let source_seconds = item.play_duration.min(buffer_duration - buffer_offset);
    if !(source_seconds > 0.0) {
        return false;
    }

    if (item.speed - 1.0).abs() < 1e-4 {
        // start(when, offset, duration)
        let read_start = buffer_offset.max(0.0) * srf;
        let read_end = (buffer_offset.max(0.0) + source_seconds) * srf;
        play(&buffer.left, &buffer.right, read_start, read_end, item, srf, out);
        true
    } else {
        let from = ((buffer_offset * srf).floor().max(0.0)) as usize;
        let to = (((buffer_offset + source_seconds) * srf).ceil() as usize).min(buffer_frames);
        if to < from + 2 {
            return false;
        }
        let stretched = time_stretch(
            &[buffer.left[from..to].to_vec(), buffer.right[from..to].to_vec()],
            sr,
            item.speed,
        );
        let length = stretched[0].len() as f64;
        play(&stretched[0], &stretched[1], 0.0, length, item, srf, out);
        true
    }
}

/// Add source frames [read_start, read_end) (fractional) to the output from
/// `item.when_in_mix`, with the item's gain.
fn play(
    left: &[f32],
    right: &[f32],
    read_start: f64,
    read_end: f64,
    item: &PlanItem,
    srf: f64,
    out: &mut Decoded,
) {
    let len = left.len().min(right.len());
    if len == 0 {
        return;
    }
    let start_frame = item.when_in_mix * srf;
    let first = start_frame.ceil().max(0.0) as usize;
    let out_len = out.left.len();
    let mut gain = GainCursor::new(item);
    let mut n = first;
    while n < out_len {
        let position = read_start + (n as f64 - start_frame);
        if position >= read_end || position >= len as f64 {
            break;
        }
        if position >= 0.0 {
            let base = position.floor() as usize;
            let fraction = (position - base as f64) as f32;
            let next = (base + 1).min(len - 1);
            let l = left[base] + (left[next] - left[base]) * fraction;
            let r = right[base] + (right[next] - right[base]) * fraction;
            let g = gain.at(n as f64 / srf - item.when_in_mix) as f32;
            out.left[n] += l * g;
            out.right[n] += r * g;
        }
        n += 1;
    }
}

/// Gain over item-relative time, walking forward through the points.
struct GainCursor<'a> {
    points: Option<&'a [[f64; 2]]>,
    constant: f64,
    index: usize,
}

impl<'a> GainCursor<'a> {
    fn new(item: &'a PlanItem) -> Self {
        Self {
            points: item.gain.as_deref().filter(|points| !points.is_empty()),
            constant: item.volume.max(0.0),
            index: 0,
        }
    }

    fn at(&mut self, t: f64) -> f64 {
        let Some(points) = self.points else {
            return self.constant;
        };
        if t <= points[0][0] {
            return points[0][1];
        }
        while self.index + 1 < points.len() && points[self.index + 1][0] < t {
            self.index += 1;
        }
        if self.index + 1 >= points.len() {
            return points[points.len() - 1][1];
        }
        let [t0, g0] = points[self.index];
        let [t1, g1] = points[self.index + 1];
        if t1 <= t0 {
            return g1;
        }
        g0 + (g1 - g0) * ((t - t0) / (t1 - t0))
    }
}

/// Stereo IEEE-float WAV (format 3), the same layout the webview encoder
/// wrote, so the VST Host reads it unchanged.
pub fn write_wav_f32(path: &Path, audio: &Decoded, sample_rate: u32) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| format!("create {}: {error}", parent.display()))?;
    }
    let frames = audio.frames();
    let data_bytes = u32::try_from(frames as u64 * 8).map_err(|_| "audio is too long for a WAV file".to_string())?;
    let file = File::create(path).map_err(|error| format!("create {}: {error}", path.display()))?;
    let mut writer = BufWriter::with_capacity(1 << 20, file);
    let mut header = Vec::with_capacity(44);
    header.extend_from_slice(b"RIFF");
    header.extend_from_slice(&(36 + data_bytes).to_le_bytes());
    header.extend_from_slice(b"WAVEfmt ");
    header.extend_from_slice(&16u32.to_le_bytes());
    header.extend_from_slice(&3u16.to_le_bytes()); // IEEE float
    header.extend_from_slice(&2u16.to_le_bytes()); // stereo
    header.extend_from_slice(&sample_rate.to_le_bytes());
    header.extend_from_slice(&(sample_rate * 8).to_le_bytes());
    header.extend_from_slice(&8u16.to_le_bytes());
    header.extend_from_slice(&32u16.to_le_bytes());
    header.extend_from_slice(b"data");
    header.extend_from_slice(&data_bytes.to_le_bytes());
    let io = |error: std::io::Error| format!("write {}: {error}", path.display());
    writer.write_all(&header).map_err(io)?;
    let mut chunk = Vec::with_capacity(8 * 8192);
    for start in (0..frames).step_by(8192) {
        chunk.clear();
        for index in start..(start + 8192).min(frames) {
            chunk.extend_from_slice(&audio.left[index].to_le_bytes());
            chunk.extend_from_slice(&audio.right[index].to_le_bytes());
        }
        writer.write_all(&chunk).map_err(io)?;
    }
    writer.flush().map_err(io)?;
    Ok(())
}
