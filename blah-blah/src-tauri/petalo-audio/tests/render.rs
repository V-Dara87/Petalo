use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

use petalo_audio::{mix_plan, render_plan, Decoded, Decoder, FfmpegDecoder, PlanItem, RenderError, RenderPlan};

const SR: u32 = 1_000; // small rate keeps frame arithmetic readable

/// Source "files": `ramp` holds value = source frame index / 1000 on the left
/// and the negative on the right; `ones` is constant 1.
struct FakeDecoder;

impl Decoder for FakeDecoder {
    fn decode(&self, path: &str, start: f64, duration: f64, sample_rate: u32) -> Result<Decoded, String> {
        let first = (start * f64::from(sample_rate)).round() as usize;
        let frames = (duration * f64::from(sample_rate)).round() as usize;
        let value = |index: usize| -> f32 {
            match path {
                "ramp" => (first + index) as f32 / 1000.0,
                "ones" => 1.0,
                other => panic!("unknown fake source {other}"),
            }
        };
        if path == "missing" {
            return Err("no such file".into());
        }
        let left: Vec<f32> = (0..frames).map(value).collect();
        let right = left.iter().map(|v| -v).collect();
        Ok(Decoded { left, right })
    }
}

fn item(name: &str, path: &str, when: f64, offset: f64, duration: f64) -> PlanItem {
    PlanItem {
        name: name.into(),
        source_path: Some(path.into()),
        decode_start: offset,
        decode_end: offset + duration,
        source_offset: offset,
        play_duration: duration,
        when_in_mix: when,
        speed: 1.0,
        volume: 1.0,
        gain: None,
    }
}

fn plan(seconds: f64, items: Vec<PlanItem>) -> RenderPlan {
    RenderPlan { version: 1, sample_rate: SR, frames: (seconds * f64::from(SR)) as u64, items }
}

fn mix(plan: &RenderPlan) -> Decoded {
    mix_plan(plan, &FakeDecoder, &AtomicBool::new(false), &mut |_| {}).expect("mix").0
}

#[test]
fn an_item_lands_on_the_exact_frame_with_its_source_offset() {
    let out = mix(&plan(3.0, vec![item("a", "ramp", 1.0, 0.5, 1.0)]));
    assert_eq!(out.left[999], 0.0, "silent before the item");
    assert_eq!(out.left[1000], 0.5, "first frame is source frame 500");
    assert_eq!(out.left[1999], 1.499);
    assert_eq!(out.right[1000], -0.5, "channels stay separate");
    assert_eq!(out.left[2000], 0.0, "silent after the item");
}

#[test]
fn a_sound_played_many_times_is_decoded_once() {
    struct Counting(AtomicUsize);
    impl Decoder for Counting {
        fn decode(&self, path: &str, start: f64, duration: f64, sample_rate: u32) -> Result<Decoded, String> {
            self.0.fetch_add(1, Ordering::Relaxed);
            FakeDecoder.decode(path, start, duration, sample_rate)
        }
    }
    let mut items: Vec<PlanItem> = (0..12).map(|i| item("pop", "ones", f64::from(i), 0.0, 0.5)).collect();
    items.push(item("other window", "ones", 12.0, 0.25, 0.5));
    let plan = plan(13.0, items);
    let decoder = Counting(AtomicUsize::new(0));
    let (out, report) = mix_plan(&plan, &decoder, &AtomicBool::new(false), &mut |_| {}).expect("mix");
    assert_eq!(decoder.0.load(Ordering::Relaxed), 2);
    assert_eq!(report.items_mixed, 13);
    for second in 0..13 {
        assert_eq!((out.left[second * 1000 + 100], out.left[second * 1000 + 700]), (1.0, 0.0));
    }
}

#[test]
fn volume_scales_and_overlaps_sum() {
    let mut a = item("a", "ones", 0.0, 0.0, 2.0);
    a.volume = 0.5;
    let mut b = item("b", "ones", 1.0, 0.0, 2.0);
    b.volume = 0.25;
    let out = mix(&plan(4.0, vec![a, b]));
    assert_eq!(out.left[500], 0.5);
    assert_eq!(out.left[1500], 0.75);
    assert_eq!(out.left[2500], 0.25);
    assert_eq!(out.left[3500], 0.0);
}

#[test]
fn gain_points_are_interpolated_linearly() {
    let mut a = item("a", "ones", 1.0, 0.0, 2.0);
    a.gain = Some(vec![[0.0, 1.0], [1.0, 0.0], [2.0, 0.0]]);
    let out = mix(&plan(3.0, vec![a]));
    assert_eq!(out.left[1000], 1.0);
    assert!((out.left[1500] - 0.5).abs() < 1e-6, "{}", out.left[1500]);
    assert_eq!(out.left[2000], 0.0);
}

#[test]
fn a_fractional_start_is_interpolated_between_source_frames() {
    // when = 1.0005 s = frame 1000.5: frame 1001 reads source position 0.5.
    let out = mix(&plan(3.0, vec![item("a", "ramp", 1.0005, 0.0, 1.0)]));
    assert_eq!(out.left[1000], 0.0);
    assert!((out.left[1001] - 0.0005).abs() < 1e-6, "{}", out.left[1001]);
}

#[test]
fn the_output_is_cut_at_the_plan_length() {
    let out = mix(&plan(1.0, vec![item("a", "ones", 0.5, 0.0, 5.0)]));
    assert_eq!(out.left.len(), 1000);
    assert_eq!(out.left[999], 1.0);
}

#[test]
fn speed_shortens_the_item_and_keeps_the_level() {
    let mut a = item("a", "ones", 0.0, 0.0, 2.0);
    a.speed = 2.0;
    a.play_duration = 2.0;
    let out = mix(&plan(3.0, vec![a]));
    let played = out.left.iter().filter(|v| **v > 0.5).count();
    assert!((played as i64 - 1000).abs() <= 20, "{played} frames played at speed 2");
}

#[test]
fn a_clip_without_a_file_is_refused_by_name() {
    let mut a = item("Narration 3", "ramp", 0.0, 0.0, 1.0);
    a.source_path = None;
    let error = mix_plan(&plan(1.0, vec![a]), &FakeDecoder, &AtomicBool::new(false), &mut |_| {}).unwrap_err();
    assert!(error.to_string().contains("Narration 3"), "{error}");
}

#[test]
fn a_decode_failure_names_the_clip_and_leaves_no_file() {
    let dir = std::env::temp_dir().join(format!("petalo-audio-test-{}", std::process::id()));
    let out = dir.join("fail.wav");
    let error = render_plan(&plan(1.0, vec![item("Broken", "missing", 0.0, 0.0, 1.0)]), &FakeDecoder, &out, &AtomicBool::new(false), &mut |_| {}).unwrap_err();
    assert!(error.to_string().contains("Broken"), "{error}");
    assert!(!out.exists());
    assert!(!dir.join("fail.wav.part").exists());
}

#[test]
fn a_cancelled_render_stops_and_leaves_no_file() {
    let dir = std::env::temp_dir().join(format!("petalo-audio-test-c-{}", std::process::id()));
    let out = dir.join("cancel.wav");
    let error = render_plan(&plan(1.0, vec![item("a", "ones", 0.0, 0.0, 1.0)]), &FakeDecoder, &out, &AtomicBool::new(true), &mut |_| {}).unwrap_err();
    assert_eq!(error, RenderError::Cancelled);
    assert!(!out.exists());
}

#[test]
fn the_written_wav_is_stereo_float_with_the_mixed_samples() {
    let dir = std::env::temp_dir().join(format!("petalo-audio-test-w-{}", std::process::id()));
    let out = dir.join("ok.wav");
    let report = render_plan(&plan(2.0, vec![item("a", "ramp", 0.0, 0.0, 2.0)]), &FakeDecoder, &out, &AtomicBool::new(false), &mut |_| {}).expect("render");
    assert_eq!(report.items_mixed, 1);
    let bytes = std::fs::read(&out).unwrap();
    assert_eq!(&bytes[0..4], b"RIFF");
    assert_eq!(u16::from_le_bytes([bytes[20], bytes[21]]), 3, "IEEE float");
    assert_eq!(u16::from_le_bytes([bytes[22], bytes[23]]), 2, "stereo");
    assert_eq!(bytes.len(), 44 + 2000 * 8);
    let left_1000 = f32::from_le_bytes(bytes[44 + 1000 * 8..44 + 1000 * 8 + 4].try_into().unwrap());
    assert_eq!(left_1000, 1.0);
    let _ = std::fs::remove_dir_all(&dir);
}

/// Real ffmpeg, when PETALO_FFMPEG points at it (the bundled sidecar).
#[test]
fn ffmpeg_decodes_a_window_of_a_real_file() {
    let Some(ffmpeg) = std::env::var_os("PETALO_FFMPEG").map(PathBuf::from) else {
        eprintln!("skipped: set PETALO_FFMPEG to the ffmpeg binary");
        return;
    };
    let dir = std::env::temp_dir().join(format!("petalo-audio-test-f-{}", std::process::id()));
    let source = dir.join("ramp.wav");
    let frames = 48_000usize * 3;
    let audio = Decoded {
        left: (0..frames).map(|i| (i as f32 / frames as f32) * 0.5).collect(),
        right: vec![0.25; frames],
    };
    petalo_audio::write_wav_f32(&source, &audio, 48_000).unwrap();
    let decoded = FfmpegDecoder::new(ffmpeg).decode(source.to_str().unwrap(), 1.0, 0.5, 48_000).expect("decode");
    assert_eq!(decoded.frames(), 24_000);
    assert!((decoded.left[0] - audio.left[48_000]).abs() < 1e-6, "accurate seek: {}", decoded.left[0]);
    assert!((decoded.right[100] - 0.25).abs() < 1e-6);
    let _ = std::fs::remove_dir_all(&dir);
}
