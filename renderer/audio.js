// Analysis of one active source — the built-in player or system audio (WASAPI loopback
// via getDisplayMedia) — into log-spaced bands, a waveform, a kick pulse and a dB level.
const BANDS = 96;
const audio = {
  bands: new Float32Array(BANDS),  // 0..1, smoothed
  wave: new Float32Array(512),     // -1..1, auto-gained
  kick: 0,                         // 0..1 pulse on bass hits
  bass: 0,                         // 0..1 continuous low-end energy, fast envelope
  level: 0,                        // 0..1 overall loudness
  db: -Infinity,
  ready: false,                    // the active source is connected
  source: 'system',                // 'system' | 'player'
  error: null,                     // system capture problem, shown only while system is the source
  // user settings: band gain, kick pulse height, 0..1 how slowly bars fall back
  config: { gain: 1, kick: 1, smoothing: 0.5 },
};

(() => {
  const ctx = new AudioContext();
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 4096;
  analyser.smoothingTimeConstant = 0.55;
  analyser.minDecibels = -90;
  analyser.maxDecibels = -20;
  // separate unsmoothed analyser for the low end: smoothing smears kicks into each other
  const bassAnalyser = ctx.createAnalyser();
  bassAnalyser.fftSize = 1024;
  bassAnalyser.smoothingTimeConstant = 0;
  bassAnalyser.minDecibels = -90;
  bassAnalyser.maxDecibels = -20;

  const freq = new Uint8Array(analyser.frequencyBinCount);
  const time = new Float32Array(analyser.fftSize);
  const bassFreq = new Uint8Array(bassAnalyser.frequencyBinCount);
  const hz = ctx.sampleRate / bassAnalyser.fftSize; // ~47 Hz per bin
  const bassBins = [Math.max(1, Math.floor(40 / hz)), Math.max(2, Math.ceil(150 / hz))];
  const binRanges = makeBinRanges(ctx.sampleRate, analyser.fftSize);

  let bandPeak = 0.4, wavePeak = 0.1, bassPeak = 0.3, lastTick = 0;
  const detectKick = createKickDetector();
  const nodes = { system: null, player: null };

  function connectActive() {
    for (const [name, node] of Object.entries(nodes)) {
      if (!node) continue;
      try { node.disconnect(analyser); node.disconnect(bassAnalyser); } catch { /* was not connected */ }
      if (name === audio.source) { node.connect(analyser); node.connect(bassAnalyser); }
    }
    audio.ready = !!nodes[audio.source];
  }

  async function startSystem() {
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({ audio: true, video: true });
      // video is only requested because Chromium requires it; we need the audio track alone
      stream.getVideoTracks().forEach(t => { t.stop(); stream.removeTrack(t); });
      if (!stream.getAudioTracks().length) throw new Error('немає аудіодоріжки loopback');
      nodes.system = ctx.createMediaStreamSource(stream);
      stream.getAudioTracks()[0].addEventListener('ended', () => {
        nodes.system = null; audio.error = 'захоплення звуку зупинилось'; connectActive();
      });
      connectActive();
    } catch (e) {
      audio.error = 'звук не захопився: ' + (e.message || e.name);
      console.error(e);
    }
  }

  // the player element is analysed directly and also routed to the speakers
  function attachPlayer(el) {
    nodes.player = ctx.createMediaElementSource(el);
    nodes.player.connect(ctx.destination);
    connectActive();
  }

  function setSource(name) {
    if (name === audio.source) return;
    audio.source = name;
    if (ctx.state === 'suspended') ctx.resume();
    connectActive();
  }

  // 30 Hz .. 16 kHz split logarithmically, each band gets at least one FFT bin
  function makeBinRanges(sampleRate, fftSize) {
    const hzPerBin = sampleRate / fftSize, lo = 30, hi = 16000, out = [];
    for (let b = 0; b < BANDS; b++) {
      const f0 = lo * Math.pow(hi / lo, b / BANDS), f1 = lo * Math.pow(hi / lo, (b + 1) / BANDS);
      const i0 = Math.floor(f0 / hzPerBin), i1 = Math.max(i0 + 1, Math.ceil(f1 / hzPerBin));
      out.push([i0, i1]);
    }
    return out;
  }

  function tick(now) {
    const dt = Math.min(100, now - lastTick || 16);
    lastTick = now;
    // time-based decay so the pulse looks the same at any frame rate
    audio.kick *= Math.exp(-dt / 110);
    if (!audio.ready) {
      // decay to rest when there is no input
      for (let i = 0; i < BANDS; i++) audio.bands[i] *= 0.9;
      audio.wave.fill(0); audio.level *= 0.9; audio.bass *= 0.9;
      return;
    }
    analyser.getByteFrequencyData(freq);
    analyser.getFloatTimeDomainData(time);

    // bands + slow auto-gain so quiet and loud tracks both fill the widget
    let frameMax = 0;
    const raw = new Float32Array(BANDS);
    for (let b = 0; b < BANDS; b++) {
      const [i0, i1] = binRanges[b];
      let sum = 0;
      for (let i = i0; i < i1; i++) sum += freq[i];
      raw[b] = sum / (i1 - i0) / 255;
      frameMax = Math.max(frameMax, raw[b]);
    }
    bandPeak = Math.max(frameMax, bandPeak * 0.997, 0.35);
    const release = 0.06 + 0.24 * (1 - audio.config.smoothing); // 0.5 -> 0.18, the old fixed value
    for (let b = 0; b < BANDS; b++) {
      const v = Math.min(1, raw[b] / bandPeak * audio.config.gain);
      const cur = audio.bands[b];
      audio.bands[b] = cur + (v - cur) * (v > cur ? 0.6 : release); // fast attack, slow release
    }

    // waveform: downsample + auto-gain
    let rms = 0, wMax = 0;
    for (let i = 0; i < time.length; i++) { rms += time[i] * time[i]; wMax = Math.max(wMax, Math.abs(time[i])); }
    rms = Math.sqrt(rms / time.length);
    wavePeak = Math.max(wMax, wavePeak * 0.995, 0.02);
    const step = time.length / audio.wave.length;
    for (let i = 0; i < audio.wave.length; i++) audio.wave[i] = time[Math.floor(i * step)] / wavePeak;

    audio.db = rms > 0 ? 20 * Math.log10(rms) : -Infinity;
    audio.level += (Math.min(1, rms / Math.max(wavePeak * 0.5, 0.01)) - audio.level) * 0.3;

    // kick + bass envelope from the raw low end (40..150 Hz)
    bassAnalyser.getByteFrequencyData(bassFreq);
    let bassRaw = 0;
    for (let i = bassBins[0]; i < bassBins[1]; i++) bassRaw += bassFreq[i];
    bassRaw /= (bassBins[1] - bassBins[0]) * 255;
    if (detectKick(bassRaw, now)) audio.kick = audio.config.kick;
    bassPeak = Math.max(bassRaw, bassPeak * Math.exp(-dt / 4000), 0.3);
    const b = Math.min(1, bassRaw / bassPeak);
    audio.bass += (b - audio.bass) * (b > audio.bass ? 0.7 : 0.25);
  }

  audio.startSystem = startSystem;
  audio.attachPlayer = attachPlayer;
  audio.setSource = setSource;
  audio.resume = () => ctx.state === 'suspended' && ctx.resume();
  audio.tick = tick;
})();
