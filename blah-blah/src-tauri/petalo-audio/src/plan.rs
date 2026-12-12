//! The Render Plan as the webview sends it (see `src/engine/audioRenderPlan.js`,
//! `serializeRenderPlan`). Field meanings are defined there; this is the
//! same shape, read with serde.

use serde::Deserialize;

pub const PLAN_VERSION: u32 = 1;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderPlan {
    pub version: u32,
    pub sample_rate: u32,
    /// Output length in frames (stereo).
    pub frames: u64,
    pub items: Vec<PlanItem>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanItem {
    pub name: String,
    /// Absolute path of the media file; `None` when the media library did not
    /// know it. Such a plan is refused rather than rendered without that audio.
    pub source_path: Option<String>,
    /// Seconds of the source to decode, already rounded to the millisecond.
    pub decode_start: f64,
    pub decode_end: f64,
    /// Absolute source time (s) where playback of this item begins.
    pub source_offset: f64,
    /// Source seconds this item plays (before time-stretching).
    pub play_duration: f64,
    /// Output time (s) where this item starts.
    pub when_in_mix: f64,
    pub speed: f64,
    pub volume: f64,
    /// `[seconds from when_in_mix, gain]` points, linearly interpolated, when a
    /// transition crossfade automates this item. Replaces `volume` then.
    #[serde(default)]
    pub gain: Option<Vec<[f64; 2]>>,
}

impl RenderPlan {
    pub fn from_json(text: &str) -> Result<Self, String> {
        let plan: RenderPlan =
            serde_json::from_str(text).map_err(|error| format!("invalid render plan: {error}"))?;
        plan.validate()?;
        Ok(plan)
    }

    pub fn validate(&self) -> Result<(), String> {
        if self.version != PLAN_VERSION {
            return Err(format!(
                "render plan version {} is not supported (expected {PLAN_VERSION})",
                self.version
            ));
        }
        if self.sample_rate < 1_000 || self.sample_rate > 384_000 {
            return Err(format!("unsupported sample rate {}", self.sample_rate));
        }
        // 6 hours of stereo float is ~8 GB; anything longer is a bug upstream.
        if self.frames == 0 || self.frames > u64::from(self.sample_rate) * 6 * 3600 {
            return Err(format!("render plan length {} frames is out of range", self.frames));
        }
        for item in &self.items {
            let finite = [
                item.decode_start,
                item.decode_end,
                item.source_offset,
                item.play_duration,
                item.when_in_mix,
                item.speed,
                item.volume,
            ]
            .iter()
            .all(|value| value.is_finite());
            if !finite || item.speed <= 0.0 || item.decode_end < item.decode_start {
                return Err(format!("render plan item \"{}\" has invalid timing", item.name));
            }
        }
        Ok(())
    }

    /// Items whose source file is unknown, by name.
    pub fn unresolved(&self) -> Vec<&str> {
        self.items
            .iter()
            .filter(|item| item.source_path.as_deref().map_or(true, str::is_empty))
            .map(|item| item.name.as_str())
            .collect()
    }
}
