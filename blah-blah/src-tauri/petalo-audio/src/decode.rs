//! Reading a window of a media file as planar stereo f32.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

/// Planar stereo audio at the plan's sample rate.
#[derive(Debug, Clone, Default)]
pub struct Decoded {
    pub left: Vec<f32>,
    pub right: Vec<f32>,
}

impl Decoded {
    pub fn frames(&self) -> usize {
        self.left.len().min(self.right.len())
    }
}

/// Something that can decode `[start, start + duration)` seconds of a file.
/// The app uses [`FfmpegDecoder`]; tests use generated audio.
pub trait Decoder: Sync {
    fn decode(&self, path: &str, start: f64, duration: f64, sample_rate: u32) -> Result<Decoded, String>;
}

/// Decodes through the bundled ffmpeg, with the same arguments as the JS
/// export decode (`decodeAudioWindowWithFfmpeg` in exportRunner.js): accurate
/// input seek, stereo, the plan's sample rate, raw f32. Same arguments, same
/// samples, so export and Wet Bounce hear the same audio.
pub struct FfmpegDecoder {
    ffmpeg: PathBuf,
}

impl FfmpegDecoder {
    pub fn new(ffmpeg: impl Into<PathBuf>) -> Self {
        Self { ffmpeg: ffmpeg.into() }
    }

    pub fn path(&self) -> &Path {
        &self.ffmpeg
    }
}

/// JS `String(number)` and Rust `{}` agree for the millisecond-rounded
/// values the plan carries (shortest round-trip form, no exponent).
fn seconds_arg(value: f64) -> String {
    let text = format!("{value}");
    if text.contains('e') || text.contains('E') {
        format!("{value:.6}")
    } else {
        text
    }
}

impl Decoder for FfmpegDecoder {
    fn decode(&self, path: &str, start: f64, duration: f64, sample_rate: u32) -> Result<Decoded, String> {
        if !(duration > 0.0) {
            return Err(format!("empty audio window for {path}"));
        }
        let mut command = Command::new(&self.ffmpeg);
        command
            .args(["-nostats", "-hide_banner", "-loglevel", "error"])
            .args(["-ss", &seconds_arg(start), "-t", &seconds_arg(duration)])
            .arg("-i")
            .arg(path)
            .args(["-vn", "-ac", "2", "-ar", &sample_rate.to_string()])
            .args(["-f", "f32le", "-acodec", "pcm_f32le", "pipe:1"])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            command.creation_flags(CREATE_NO_WINDOW);
        }
        let mut child = command
            .spawn()
            .map_err(|error| format!("could not start ffmpeg ({}): {error}", self.ffmpeg.display()))?;

        // Drain stderr on its own thread so a chatty decoder cannot block on
        // a full pipe while we read stdout.
        let mut stderr = child.stderr.take().expect("stderr is piped");
        let stderr_thread = std::thread::spawn(move || {
            let mut text = String::new();
            let _ = stderr.read_to_string(&mut text);
            text
        });

        let expected = (duration * f64::from(sample_rate)).ceil() as usize + 16;
        let mut left = Vec::with_capacity(expected);
        let mut right = Vec::with_capacity(expected);
        let mut stdout = child.stdout.take().expect("stdout is piped");
        let mut buffer = vec![0u8; 1 << 16];
        let mut carry: Vec<u8> = Vec::with_capacity(8);
        loop {
            let read = stdout
                .read(&mut buffer)
                .map_err(|error| format!("reading ffmpeg output for {path}: {error}"))?;
            if read == 0 {
                break;
            }
            carry.extend_from_slice(&buffer[..read]);
            let whole = carry.len() / 8 * 8;
            for frame in carry[..whole].chunks_exact(8) {
                left.push(f32::from_le_bytes([frame[0], frame[1], frame[2], frame[3]]));
                right.push(f32::from_le_bytes([frame[4], frame[5], frame[6], frame[7]]));
            }
            carry.drain(..whole);
        }

        let status = child.wait().map_err(|error| format!("waiting for ffmpeg: {error}"))?;
        let errors = stderr_thread.join().unwrap_or_default();
        if !status.success() {
            return Err(format!(
                "ffmpeg could not decode {path} at {start}s: {}",
                errors.trim().lines().last().unwrap_or("unknown error")
            ));
        }
        if left.is_empty() {
            return Err(format!("ffmpeg produced no audio for {path} at {start}s"));
        }
        Ok(Decoded { left, right })
    }
}
