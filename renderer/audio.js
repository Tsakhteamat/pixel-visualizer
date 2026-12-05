// Turns the analysis frames from the backend (system audio, WASAPI loopback, see src-tauri/src/audio.rs)
// into what the renderers use: smoothed auto-gained bands, a waveform, a kick pulse and a dB level.
// The built-in player is heard through the speakers, so loopback covers it too; `source` only says
// which one the widget should present.
const BANDS = 96;
const audio = {
  bands: new Float32Array(BANDS),  // 0..1, smoothed
  wave: new Float32Array(512),     // -1..1, auto-gained
  kick: 0,                         // 0..1 pulse on bass hits
  bass: 0,                         // 0..1 continuous low-end energy, fast envelope
  level: 0,                        // 0..1 overall loudness
  db: -Infinity,
  ready: false,                    // frames are arriving
  source: 'system',                // 'system' | 'player'
  error: null,                     // system capture problem
  // user settings: band gain, kick pulse height, 0..1 how slowly bars fall back
  config: { gain: 1, kick: 1, smoothing: 0.5 },
};

(() => {
  let frame = null, frameAt = 0, used = null;
  let bandPeak = 0.4, wavePeak = 0.1, bassPeak = 0.3, lastTick = 0;
  const detectKick = createKickDetector();

  window.viz.onAudio(f => { frame = f; frameAt = performance.now(); });

  function tick(now) {
    const dt = Math.min(100, now - lastTick || 16);
    lastTick = now;
    // time-based decay so the pulse looks the same at any frame rate
    audio.kick *= Math.exp(-dt / 110);
    audio.ready = !!frame && now - frameAt < 1000;
    if (!audio.ready) {
      // decay to rest when there is no input
      for (let i = 0; i < BANDS; i++) audio.bands[i] *= 0.9;
      audio.wave.fill(0); audio.level *= 0.9; audio.bass *= 0.9; audio.db = -Infinity;
      return;
    }
    const fresh = frame !== used; // the display can refresh faster than frames arrive
    used = frame;

    // bands + slow auto-gain so quiet and loud tracks both fill the widget
    const raw = frame.bands;
    let frameMax = 0;
    for (let b = 0; b < BANDS; b++) frameMax = Math.max(frameMax, raw[b]);
    bandPeak = Math.max(frameMax, bandPeak * 0.997, 0.35);
    const release = 0.06 + 0.24 * (1 - audio.config.smoothing); // 0.5 -> 0.18, the old fixed value
    for (let b = 0; b < BANDS; b++) {
      const v = Math.min(1, raw[b] / bandPeak * audio.config.gain);
      const cur = audio.bands[b];
      audio.bands[b] = cur + (v - cur) * (v > cur ? 0.6 : release); // fast attack, slow release
    }

    // waveform auto-gain
    const W = frame.wave;
    let wMax = 0;
    for (let i = 0; i < W.length; i++) wMax = Math.max(wMax, Math.abs(W[i]));
    wavePeak = Math.max(wMax, wavePeak * 0.995, 0.02);
    for (let i = 0; i < audio.wave.length; i++) audio.wave[i] = (W[i] || 0) / wavePeak;

    audio.db = frame.rms > 0 ? 20 * Math.log10(frame.rms) : -Infinity;
    audio.level += (Math.min(1, frame.rms / Math.max(wavePeak * 0.5, 0.01)) - audio.level) * 0.3;

    // kick + bass envelope from the raw low end (40..150 Hz); a repeated frame is not a new hit
    const bassRaw = frame.bass;
    if (fresh && detectKick(bassRaw, now)) audio.kick = audio.config.kick;
    bassPeak = Math.max(bassRaw, bassPeak * Math.exp(-dt / 4000), 0.3);
    const b = Math.min(1, bassRaw / bassPeak);
    audio.bass += (b - audio.bass) * (b > audio.bass ? 0.7 : 0.25);
  }

  audio.setSource = name => { audio.source = name; };
  audio.tick = tick;
})();
