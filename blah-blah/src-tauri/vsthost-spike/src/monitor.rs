// WHY THIS EXISTS
//
// A plugin editor opened with no audio flowing is half a plugin: analyzers
// and "learn" plugins (iZotope VEA's voice detection, meters, OTT's level
// display) see silence, and the author cannot hear what a knob does. While the
// editor is open, the editor command loops the track's dry audio through the
// plugin in real time and plays the result on the default output device.
//
// The plugin is only ever called from the editor's own (UI) thread, the same
// thread that owns the window, so no plugin object crosses threads. That
// thread fills a small queue; the audio device's callback only drains it.
// Without an output device the audio is still fed at real-time pace, so the
// plugin's analysis keeps working.

use std::collections::VecDeque;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Instant;

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};

use crate::wav::WavSource;

/// How far ahead of the device the queue is kept, in seconds. Large enough to
/// cover the editor loop's 10 ms idle sleep and a slow plugin UI frame.
const QUEUE_AHEAD_SECONDS: f64 = 0.12;
const BLOCK_FRAMES: usize = 512;

/// Stereo audio that is played in a loop.
pub struct LoopSource {
    left: Vec<f32>,
    right: Vec<f32>,
    position: usize,
}

impl LoopSource {
    /// Reads the whole WAV and converts it to `target_rate` (linear; this is a
    /// monitor, not the bounce, which never resamples).
    pub fn load(path: &Path, target_rate: u32) -> Result<Self, String> {
        let mut wav = WavSource::open(path)?;
        let source_rate = wav.sample_rate();
        let total = usize::try_from(wav.frames()).unwrap_or(0);
        let mut left = vec![0.0f32; total];
        let mut right = vec![0.0f32; total];
        let mut read = 0;
        while read < total {
            let count = wav.read_block(total - read, &mut left[read..], &mut right[read..])?;
            if count == 0 {
                break;
            }
            read += count;
        }
        left.truncate(read);
        right.truncate(read);
        if left.is_empty() {
            return Err("monitor audio is empty".to_string());
        }
        if source_rate != target_rate && target_rate > 0 {
            left = resample_linear(&left, source_rate, target_rate);
            right = resample_linear(&right, source_rate, target_rate);
        }
        Ok(Self { left, right, position: 0 })
    }

    pub fn frames(&self) -> usize {
        self.left.len()
    }

    /// Copies the next `frames` frames, wrapping at the end.
    fn next_block(&mut self, out_l: &mut [f32], out_r: &mut [f32]) {
        let len = self.left.len();
        for index in 0..out_l.len().min(out_r.len()) {
            out_l[index] = self.left[self.position];
            out_r[index] = self.right[self.position];
            self.position += 1;
            if self.position >= len {
                self.position = 0;
            }
        }
    }
}

fn resample_linear(input: &[f32], from: u32, to: u32) -> Vec<f32> {
    let ratio = f64::from(from) / f64::from(to);
    let frames = ((input.len() as f64) / ratio).floor() as usize;
    let last = input.len().saturating_sub(1);
    (0..frames)
        .map(|index| {
            let position = index as f64 * ratio;
            let base = (position.floor() as usize).min(last);
            let next = (base + 1).min(last);
            let fraction = (position - base as f64) as f32;
            input[base] + (input[next] - input[base]) * fraction
        })
        .collect()
}

type Queue = Arc<Mutex<VecDeque<[f32; 2]>>>;

/// The default output device, playing whatever the queue holds.
pub struct Output {
    _stream: cpal::Stream,
    queue: Queue,
    sample_rate: u32,
}

impl Output {
    pub fn open() -> Result<Self, String> {
        let host = cpal::default_host();
        let device = host
            .default_output_device()
            .ok_or_else(|| "no default audio output device".to_string())?;
        let supported = device
            .default_output_config()
            .map_err(|error| format!("output config: {error}"))?;
        let sample_format = supported.sample_format();
        let config: cpal::StreamConfig = supported.into();
        let channels = usize::from(config.channels.max(1));
        let queue: Queue = Arc::new(Mutex::new(VecDeque::new()));
        let on_error = |error| eprintln!("editor monitor: audio device error: {error}");

        let stream = match sample_format {
            cpal::SampleFormat::F32 => {
                let queue = Arc::clone(&queue);
                device.build_output_stream(
                    &config,
                    move |data: &mut [f32], _| fill(data, channels, &queue, |v| v),
                    on_error,
                    None,
                )
            }
            cpal::SampleFormat::I16 => {
                let queue = Arc::clone(&queue);
                device.build_output_stream(
                    &config,
                    move |data: &mut [i16], _| {
                        fill(data, channels, &queue, |v| (v.clamp(-1.0, 1.0) * 32767.0) as i16)
                    },
                    on_error,
                    None,
                )
            }
            cpal::SampleFormat::I32 => {
                let queue = Arc::clone(&queue);
                device.build_output_stream(
                    &config,
                    move |data: &mut [i32], _| {
                        fill(data, channels, &queue, |v| {
                            (f64::from(v.clamp(-1.0, 1.0)) * 2_147_483_647.0) as i32
                        })
                    },
                    on_error,
                    None,
                )
            }
            other => return Err(format!("unsupported output sample format {other:?}")),
        }
        .map_err(|error| format!("open output stream: {error}"))?;
        stream.play().map_err(|error| format!("start output stream: {error}"))?;
        Ok(Self { _stream: stream, queue, sample_rate: config.sample_rate.0 })
    }

    pub fn sample_rate(&self) -> u32 {
        self.sample_rate
    }
}

fn fill<T: Copy + Default>(data: &mut [T], channels: usize, queue: &Queue, convert: impl Fn(f32) -> T) {
    let mut queue = match queue.lock() {
        Ok(queue) => queue,
        Err(poisoned) => poisoned.into_inner(),
    };
    for frame in data.chunks_mut(channels) {
        let [left, right] = queue.pop_front().unwrap_or([0.0, 0.0]);
        for (channel, sample) in frame.iter_mut().enumerate() {
            *sample = match channel {
                0 => convert(left),
                1 => convert(right),
                _ => T::default(),
            };
        }
    }
}

/// Feeds a `LoopSource` through one plugin at real-time pace.
pub struct Monitor {
    source: LoopSource,
    output: Option<Output>,
    sample_rate: u32,
    started: Instant,
    produced: u64,
    in_l: Vec<f32>,
    in_r: Vec<f32>,
    out_l: Vec<f32>,
    out_r: Vec<f32>,
}

impl Monitor {
    pub fn new(source: LoopSource, output: Option<Output>, sample_rate: u32) -> Self {
        Self {
            source,
            output,
            sample_rate,
            started: Instant::now(),
            produced: 0,
            in_l: vec![0.0; BLOCK_FRAMES],
            in_r: vec![0.0; BLOCK_FRAMES],
            out_l: vec![0.0; BLOCK_FRAMES],
            out_r: vec![0.0; BLOCK_FRAMES],
        }
    }

    pub fn is_audible(&self) -> bool {
        self.output.is_some()
    }

    /// Process as many blocks as are due. `process` runs one block through
    /// the plugin; an error stops the monitor (the editor stays open).
    pub fn pump(
        &mut self,
        mut process: impl FnMut(&[f32], &[f32], &mut [f32], &mut [f32]) -> Result<(), String>,
    ) -> Result<(), String> {
        let ahead = (f64::from(self.sample_rate) * QUEUE_AHEAD_SECONDS) as usize;
        // Bound the work per call so a stalled device never starves the UI.
        for _ in 0..32 {
            let due = match &self.output {
                Some(output) => {
                    let queued = output.queue.lock().map(|q| q.len()).unwrap_or(usize::MAX);
                    queued < ahead
                }
                None => {
                    let elapsed = self.started.elapsed().as_secs_f64();
                    let target = (elapsed * f64::from(self.sample_rate)) as u64 + ahead as u64;
                    self.produced < target
                }
            };
            if !due {
                return Ok(());
            }
            self.source.next_block(&mut self.in_l, &mut self.in_r);
            self.out_l.fill(0.0);
            self.out_r.fill(0.0);
            process(&self.in_l, &self.in_r, &mut self.out_l, &mut self.out_r)?;
            self.produced += BLOCK_FRAMES as u64;
            if let Some(output) = &self.output {
                if let Ok(mut queue) = output.queue.lock() {
                    queue.extend(self.out_l.iter().zip(&self.out_r).map(|(l, r)| [*l, *r]));
                }
            }
        }
        Ok(())
    }

    /// Stop playback at once (the stream is dropped with the monitor).
    pub fn silence(&mut self) {
        if let Some(output) = &self.output {
            if let Ok(mut queue) = output.queue.lock() {
                queue.clear();
            }
        }
    }
}
