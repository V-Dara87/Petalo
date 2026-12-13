//! Petalo's audio engine, step 1 (ADR 0006): render a Render Plan.
//!
//! The webview decides WHAT is heard (`src/engine/audioRenderPlan.js`) and
//! sends a small JSON plan; this crate decodes the sources with ffmpeg, mixes
//! them and writes the result. Audio samples never pass through the webview.
//! No Tauri types: the app, the CLI and tests all use it.

pub mod decode;
pub mod plan;
pub mod render;
pub mod stretch;

pub use decode::{Decoded, Decoder, FfmpegDecoder};
pub use plan::{PlanItem, RenderPlan};
pub use render::{mix_plan, render_plan, write_wav_f32, RenderError, RenderReport};
pub use stretch::time_stretch;
