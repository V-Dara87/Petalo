//! Pitch-preserving time-stretch (WSOLA), a line-by-line port of
//! `src/utils/timeStretch.js`.
//!
//! WHY A PORT: export (JS, Web Audio) and the Wet Bounce (Rust) must sound
//! the same for clips whose speed is not 1. ffmpeg's `atempo` is a different
//! algorithm and would audibly differ, so both sides run this one. Keep the
//! two files in step: same constants, same search order, same tie rule.

use std::f64::consts::PI;

/// `rate` > 1 makes the audio faster/shorter: output length =
/// round(input length / rate). Channels must have equal length.
pub fn time_stretch(channels: &[Vec<f32>], sample_rate: u32, rate: f64) -> Vec<Vec<f32>> {
    let num_ch = channels.len();
    if num_ch == 0 {
        return Vec::new();
    }
    let in_len = channels[0].len();
    if !(rate > 0.0) || !rate.is_finite() || (rate - 1.0).abs() < 1e-4 || in_len < 2 {
        return channels.to_vec();
    }
    let out_len = ((in_len as f64 / rate).round() as usize).max(1);
    // ~30 ms grains, even length so the 50 % hop is an integer.
    let mut n = (f64::from(sample_rate) * 0.03).round() as usize;
    n += n % 2;
    let hs = n / 2;
    let ha = hs as f64 * rate;
    let tol = ((f64::from(sample_rate) * 0.012).round() as usize).max(1);
    const CAND_STEP: usize = 2;
    const CORR_STRIDE: usize = 4;

    // Periodic Hann: w[i] + w[i + N/2] == 1, so 50 % overlap-add is unity gain.
    let win: Vec<f32> = (0..n)
        .map(|i| (0.5 - 0.5 * ((2.0 * PI * i as f64) / n as f64).cos()) as f32)
        .collect();
    let mut win_first = win.clone();
    for value in win_first.iter_mut().take(hs) {
        *value = 1.0;
    }

    // Mono analysis signal, zero-padded so correlation reads never go out of
    // bounds. Accumulated in f32 like the JS Float32Array.
    let pad = ha.ceil() as usize + n * 3 + tol * 2 + 64;
    let mut mono = vec![0.0f32; in_len + pad];
    for channel in channels {
        for (index, sample) in channel.iter().enumerate() {
            mono[index] = (f64::from(mono[index]) + f64::from(*sample) / num_ch as f64) as f32;
        }
    }

    let mut outs: Vec<Vec<f32>> = (0..num_ch).map(|_| vec![0.0f32; out_len + n]).collect();
    let corr_len = hs;
    let mut prev_pos = 0usize;

    let mut k = 0usize;
    while k * hs < out_len {
        let out_pos = k * hs;
        let pos = if k == 0 {
            0
        } else {
            let nominal = ((k as f64 * ha).round().max(0.0)) as usize;
            let tmpl = prev_pos + hs;
            let score = |c: usize| -> f64 {
                let mut dot = 0.0f64;
                let mut energy = 0.0f64;
                let mut i = 0;
                while i < corr_len {
                    let b = f64::from(mono.get(c + i).copied().unwrap_or(0.0));
                    dot += f64::from(mono.get(tmpl + i).copied().unwrap_or(0.0)) * b;
                    energy += b * b;
                    i += CORR_STRIDE;
                }
                dot / (energy + 1e-9).sqrt()
            };
            // Nominal position first so ties (silence, DC) keep the grid.
            let mut pos = nominal;
            let mut best = score(nominal);
            let lo = nominal.saturating_sub(tol);
            let hi = nominal + tol;
            let mut c = lo;
            while c <= hi {
                if c != nominal {
                    let s = score(c);
                    if s > best + 1e-12 {
                        best = s;
                        pos = c;
                    }
                }
                c += CAND_STEP;
            }
            pos
        };

        let window = if k == 0 { &win_first } else { &win };
        for (channel, out) in channels.iter().zip(outs.iter_mut()) {
            let limit = n.min(in_len.saturating_sub(pos));
            for i in 0..limit {
                out[out_pos + i] = (f64::from(out[out_pos + i])
                    + f64::from(channel[pos + i]) * f64::from(window[i])) as f32;
            }
        }
        prev_pos = pos;
        k += 1;
    }

    outs.into_iter()
        .map(|mut out| {
            out.truncate(out_len);
            out
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rate_one_is_a_copy() {
        let input = vec![vec![0.1, 0.2, 0.3], vec![0.4, 0.5, 0.6]];
        assert_eq!(time_stretch(&input, 48_000, 1.0), input);
    }

    #[test]
    fn output_length_follows_the_rate() {
        let input = vec![vec![0.0f32; 48_000]; 2];
        let out = time_stretch(&input, 48_000, 1.5);
        assert_eq!(out[0].len(), 32_000);
        let out = time_stretch(&input, 48_000, 0.5);
        assert_eq!(out[0].len(), 96_000);
    }

    #[test]
    fn a_tone_keeps_its_pitch_and_level() {
        let sr = 48_000u32;
        let tone: Vec<f32> = (0..sr as usize)
            .map(|i| (2.0 * PI * 220.0 * i as f64 / f64::from(sr)).sin() as f32 * 0.5)
            .collect();
        let out = time_stretch(&[tone.clone(), tone], sr, 1.25);
        let body = &out[0][4_800..out[0].len() - 4_800];
        let rms = (body.iter().map(|v| f64::from(*v).powi(2)).sum::<f64>() / body.len() as f64).sqrt();
        assert!((rms - 0.5 / 2f64.sqrt()).abs() < 0.03, "rms {rms}");
        // Zero crossings per second stay at ~2 x 220.
        let crossings = body.windows(2).filter(|w| (w[0] < 0.0) != (w[1] < 0.0)).count();
        let per_second = crossings as f64 / (body.len() as f64 / f64::from(sr));
        assert!((per_second - 440.0).abs() < 10.0, "{per_second} crossings/s");
    }
}
