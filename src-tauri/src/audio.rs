//! System audio: WASAPI loopback capture (an input stream on the output device) and the same
//! analysis the Electron version got from Web Audio: 96 log bands, a waveform, low-end energy, RMS.
//! The page keeps the musical logic (auto-gain, smoothing, kick detection) as before.
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use rustfft::{num_complex::Complex, FftPlanner};
use serde::Serialize;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter};

const FFT: usize = 4096;
const BASS_FFT: usize = 1024;
const BANDS: usize = 96;
const WAVE: usize = 512;
const SMOOTHING: f32 = 0.55; // like AnalyserNode.smoothingTimeConstant
const MIN_DB: f32 = -90.0;
const MAX_DB: f32 = -20.0;

#[derive(Clone, Serialize)]
pub struct Frame {
    /// 0..1 per band, like getByteFrequencyData / 255
    pub bands: Vec<f32>,
    /// raw samples -1..1
    pub wave: Vec<f32>,
    /// 0..1, 40..150 Hz from an unsmoothed FFT (kicks get smeared by smoothing)
    pub bass: f32,
    pub rms: f32,
}

pub fn start_capture(buf: Arc<Mutex<Vec<f32>>>) -> Result<(cpal::Stream, u32), String> {
    let device = cpal::default_host().default_output_device().ok_or("no output device")?;
    let config = device.default_output_config().map_err(|e| e.to_string())?;
    let channels = config.channels() as usize;
    let rate = config.sample_rate().0;
    let push = move |data: &[f32]| {
        let mut b = buf.lock().unwrap();
        for frame in data.chunks(channels) {
            b.push(frame.iter().sum::<f32>() / channels as f32);
        }
        let len = b.len();
        if len > FFT * 3 {
            b.drain(..len - FFT * 2);
        }
    };
    let err = |e| eprintln!("capture error: {e}");
    let stream = match config.sample_format() {
        cpal::SampleFormat::F32 => device.build_input_stream(&config.into(), move |d: &[f32], _: &_| push(d), err, None),
        cpal::SampleFormat::I16 => device.build_input_stream(
            &config.into(),
            move |d: &[i16], _: &_| push(&d.iter().map(|s| *s as f32 / 32768.0).collect::<Vec<_>>()),
            err,
            None,
        ),
        f => return Err(format!("unsupported sample format {f:?}")),
    }
    .map_err(|e| e.to_string())?;
    stream.play().map_err(|e| e.to_string())?;
    Ok((stream, rate))
}

fn hann(n: usize) -> Vec<f32> {
    (0..n).map(|i| 0.5 - 0.5 * (2.0 * std::f32::consts::PI * i as f32 / n as f32).cos()).collect()
}

fn to_unit(mag: f32, n: usize) -> f32 {
    // magnitude -> dB with the same normalisation Chromium uses (1/N), then -90..-20 dB -> 0..1
    let db = 20.0 * (mag / n as f32).max(1e-12).log10();
    ((db - MIN_DB) / (MAX_DB - MIN_DB)).clamp(0.0, 1.0)
}

/// 30 Hz .. 16 kHz split logarithmically, each band gets at least one FFT bin
fn band_ranges(rate: u32) -> Vec<(usize, usize)> {
    let hz = rate as f32 / FFT as f32;
    (0..BANDS)
        .map(|b| {
            let f0 = 30.0 * (16000.0f32 / 30.0).powf(b as f32 / BANDS as f32);
            let f1 = 30.0 * (16000.0f32 / 30.0).powf((b + 1) as f32 / BANDS as f32);
            let i0 = (f0 / hz) as usize;
            (i0, ((f1 / hz).ceil() as usize).max(i0 + 1).min(FFT / 2))
        })
        .collect()
}

pub fn analysis_loop(app: AppHandle, buf: Arc<Mutex<Vec<f32>>>, rate: u32) {
    let mut planner = FftPlanner::<f32>::new();
    let (fft, bass_fft) = (planner.plan_fft_forward(FFT), planner.plan_fft_forward(BASS_FFT));
    let (win, bass_win) = (hann(FFT), hann(BASS_FFT));
    let ranges = band_ranges(rate);
    let bass_hz = rate as f32 / BASS_FFT as f32;
    let bass_bins = ((40.0 / bass_hz) as usize).max(1)..((150.0 / bass_hz).ceil() as usize).max(2);
    let mut smoothed = vec![0f32; FFT / 2];
    let mut spec = vec![Complex::new(0f32, 0f32); FFT];
    let mut bspec = vec![Complex::new(0f32, 0f32); BASS_FFT];
    let mut samples = vec![0f32; FFT];
    let tick = Duration::from_millis(16);
    let silence = (rate as f32 * tick.as_secs_f32()) as usize;
    loop {
        std::thread::sleep(tick);
        let fresh = std::mem::take(&mut *buf.lock().unwrap());
        // WASAPI loopback sends nothing while nothing plays: count that as silence, or the
        // picture would freeze on the last sound
        if fresh.is_empty() {
            samples.extend(std::iter::repeat(0.0).take(silence));
        } else {
            samples.extend(fresh);
        }
        let extra = samples.len() - FFT;
        samples.drain(..extra);
        let rms = (samples.iter().map(|s| s * s).sum::<f32>() / FFT as f32).sqrt();

        for i in 0..FFT {
            spec[i] = Complex::new(samples[i] * win[i], 0.0);
        }
        fft.process(&mut spec);
        for i in 0..FFT / 2 {
            smoothed[i] = SMOOTHING * smoothed[i] + (1.0 - SMOOTHING) * spec[i].norm();
        }
        let bands = ranges
            .iter()
            .map(|&(i0, i1)| (i0..i1).map(|i| to_unit(smoothed[i], FFT)).sum::<f32>() / (i1 - i0) as f32)
            .collect();

        let tail = &samples[FFT - BASS_FFT..];
        for i in 0..BASS_FFT {
            bspec[i] = Complex::new(tail[i] * bass_win[i], 0.0);
        }
        bass_fft.process(&mut bspec);
        let bass = bass_bins.clone().map(|i| to_unit(bspec[i].norm(), BASS_FFT)).sum::<f32>() / bass_bins.len() as f32;

        let step = FFT / WAVE;
        let wave = (0..WAVE).map(|i| samples[i * step]).collect();
        let _ = app.emit_to("widget", "audio", Frame { bands, wave, bass, rms });
    }
}
