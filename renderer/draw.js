// Pixel renderers. Everything is drawn into a low-res canvas that CSS scales up
// with image-rendering: pixelated, so every "pixel" here is a chunky square on screen.
const Draw = (() => {
  const config = { bar: { stride: 3, w: 2 } }; // bar spacing / width in canvas pixels, set from settings
  const peaks = new Float32Array(2048); // one per bar; strip on a wide screen has ~700 bars
  const particles = Array.from({ length: 150 }, () => ({
    a: Math.random() * Math.PI * 2, r: 0.15 + Math.random() * 0.85,
    s: 0.002 + Math.random() * 0.01, z: Math.random(), band: Math.floor(Math.random() * 40),
  }));

  const rampColor = (T, v) => T.ramp[Math.max(0, Math.min(T.ramp.length - 1, Math.floor(v * T.ramp.length)))];
  // bass at index 0 -> map a position 0..1 to a band, skipping the very top where little happens
  const bandAt = f => audio.bands[Math.min(BANDS - 1, Math.floor(f * BANDS * 0.82))];

  function px(x, X, Y, c, s = 1) { x.fillStyle = c; x.fillRect(Math.round(X), Math.round(Y), s, s); }

  function line(x, x0, y0, x1, y1, c) {
    x0 = Math.round(x0); y0 = Math.round(y0); x1 = Math.round(x1); y1 = Math.round(y1);
    const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0), sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
    let err = dx + dy;
    x.fillStyle = c;
    for (;;) {
      x.fillRect(x0, y0, 1, 1);
      if (x0 === x1 && y0 === y1) break;
      const e2 = 2 * err;
      if (e2 >= dy) { err += dy; x0 += sx; }
      if (e2 <= dx) { err += dx; y0 += sy; }
    }
  }

  // where the "middle" of the visual sits for each layout
  function geometry(layout, w, h) {
    switch (layout) {
      case 'orb': return { cx: w / 2, cy: h / 2, R: w * 0.3 };
      case 'card': return { cx: w / 2, cy: h / 2, R: Math.min(w, h) * 0.26 };
      default: return { cx: w / 2, cy: h / 2, R: Math.min(w, h) * 0.25 };
    }
  }

  // ---------- BARS ----------
  function bars(x, w, h, layout, T) {
    if (layout === 'orb') return radial(x, w, h, layout, T, { n: 72, thick: 2, maxLen: w * 0.17 });
    const { stride: S, w: BW } = config.bar, n = Math.floor(w / S);
    if (layout === 'strip') {
      // mirrored left/right, rising from the bottom, block segments
      for (let i = 0; i < n; i++) {
        const k = i < n / 2 ? i : n - 1 - i;
        const v = bandAt(k / (n / 2));
        const bh = Math.round(v * h * 0.92);
        for (let y = 0; y < bh; y += 2) { x.fillStyle = rampColor(T, y / (h * 0.92)); x.fillRect(i * S, h - 1 - y, BW, 1); }
        peaks[i] = Math.max(peaks[i] - 0.35, bh);
        x.fillStyle = T.peak; x.fillRect(i * S, Math.round(h - 2 - peaks[i]), BW, 1);
      }
      return;
    }
    // pill / card: mirrored up/down around a center line
    const mid = Math.round(h / 2), maxH = mid * 0.95;
    for (let i = 0; i < n; i++) {
      const v = bandAt(i / n);
      const bh = Math.max(1, Math.round(v * maxH));
      for (let y = 0; y < bh; y++) {
        x.fillStyle = rampColor(T, y / maxH);
        x.fillRect(i * S, mid - 1 - y, BW, 1);
        x.fillRect(i * S, mid + y, BW, 1);
      }
      peaks[i] = Math.max(peaks[i] - 0.25, bh);
      x.fillStyle = T.peak;
      x.fillRect(i * S, Math.round(mid - 2 - peaks[i]), BW, 1);
      x.fillRect(i * S, Math.round(mid + 1 + peaks[i]), BW, 1);
    }
  }

  // ticks around a circle (orb) or ellipse (wide layouts)
  function radial(x, w, h, layout, T, { n, thick, maxLen, dotsOnly = false, spin = 0 }) {
    const g = geometry(layout, w, h);
    let rx, ry;
    if (layout === 'orb' || layout === 'card') { rx = ry = g.R + audio.kick * 3; }
    else { rx = w * 0.36; ry = h * 0.18; maxLen = Math.min(maxLen, h * 0.3); }
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 - Math.PI / 2 + spin;
      const v = bandAt((i < n / 2 ? i : n - i) / (n / 2));
      const len = 1 + v * maxLen;
      const c = Math.cos(a), s = Math.sin(a);
      if (dotsOnly) {
        px(x, g.cx + c * (rx + len), g.cy + s * (ry + len), rampColor(T, v), thick);
        px(x, g.cx + c * (rx - 3), g.cy + s * (ry - 3), T.dim, 1);
        continue;
      }
      for (let r = 0; r < len; r++) px(x, g.cx + c * (rx + r), g.cy + s * (ry + r), rampColor(T, r / maxLen), thick);
    }
  }

  // ---------- RING ----------
  function ring(x, w, h, layout, T, t) {
    const g = geometry(layout, w, h);
    if (layout === 'orb' || layout === 'card') {
      radial(x, w, h, layout, T, { n: 96, thick: 2, maxLen: (layout === 'orb' ? w : h) * 0.16, dotsOnly: true, spin: t / 6000 });
      // outer pulse ring on kicks
      const pr = g.R + 6 + audio.kick * g.R * 0.5;
      if (audio.kick > 0.15) for (let i = 0; i < 120; i++) {
        const a = i / 120 * Math.PI * 2;
        px(x, g.cx + Math.cos(a) * pr, g.cy + Math.sin(a) * pr, T.accent, 1);
      }
      return;
    }
    radial(x, w, h, layout, T, { n: Math.round(w / 2.2), thick: 1, maxLen: h * 0.3, spin: t / 9000 });
  }

  // ---------- WAVE ----------
  function wave(x, w, h, layout, T) {
    const W = audio.wave, g = geometry(layout, w, h);
    if (layout === 'orb') {
      let prev = null;
      for (let i = 0; i <= 180; i++) {
        const k = i % 180, a = k / 180 * Math.PI * 2 - Math.PI / 2;
        const r = g.R + W[Math.floor(k / 180 * W.length)] * w * 0.1;
        const p = [g.cx + Math.cos(a) * r, g.cy + Math.sin(a) * r];
        if (prev) line(x, prev[0], prev[1], p[0], p[1], rampColor(T, Math.abs(r - g.R) / (w * 0.1)));
        prev = p;
      }
      return;
    }
    if (layout === 'strip') {
      // dim spectrum behind the line, like the concept
      const n = Math.floor(w / 3);
      for (let i = 0; i < n; i++) {
        const k = i < n / 2 ? i : n - 1 - i, bh = Math.round(bandAt(k / (n / 2)) * h * 0.85);
        x.fillStyle = T.dim;
        for (let y = 0; y < bh; y += 2) x.fillRect(i * 3, h - 1 - y, 2, 1);
      }
    }
    const mid = h / 2, amp = h * 0.42;
    let py = null;
    for (let X = 0; X < w; X++) {
      const v = Math.max(-1, Math.min(1, W[Math.floor(X / w * W.length)]));
      const Y = mid + v * amp;
      // glow copy offset by one pixel in the second accent
      if (py !== null) line(x, X - 1, py + 1, X, Y + 1, T.accent2);
      if (py !== null) line(x, X - 1, py, X, Y, rampColor(T, 0.55 + Math.abs(v) * 0.5));
      py = Y;
    }
  }

  // ---------- PARTICLES ----------
  function particlesMode(x, w, h, layout, T) {
    const g = geometry(layout, w, h);
    const round = layout === 'orb' || layout === 'card';
    const rx = round ? Math.min(w, h) * 0.42 : w * 0.48, ry = round ? rx * (layout === 'card' ? 0.85 : 1) : h * 0.45;
    // soft center glow pulsing with the kick
    // driven by the continuous bass energy plus a kick flash on top, so it keeps moving
    // with the music even if a hit is not detected
    const energy = Math.min(1, audio.bass * 0.7 + audio.kick * 0.5);
    const gr = x.createRadialGradient(g.cx, g.cy, 0, g.cx, g.cy, Math.max(4, (round ? rx : ry) * (0.5 + energy * 0.6)));
    gr.addColorStop(0, T.peak + 'cc'); gr.addColorStop(0.4, T.accent2 + '66'); gr.addColorStop(1, T.accent2 + '00');
    x.globalAlpha = Math.min(1, 0.25 + audio.level * 0.3 + energy * 0.45);
    x.fillStyle = gr; x.fillRect(0, 0, w, h);
    x.globalAlpha = 1;
    const speed = 0.4 + audio.level * 1.5 + audio.bass * 1.5 + audio.kick * 3;
    for (const p of particles) {
      p.a += p.s * speed;
      const push = 1 + (audio.bass * 0.12 + audio.kick * 0.22) * p.z;
      const X = g.cx + Math.cos(p.a) * p.r * rx * push, Y = g.cy + Math.sin(p.a) * p.r * ry * push;
      const size = 1 + Math.round(p.z * 1.5 * (0.4 + audio.bands[p.band]));
      const c = p.z > 0.75 ? '#FFFFFF' : p.z > 0.5 ? T.peak : p.z > 0.25 ? T.accent : T.ramp[0];
      px(x, X, Y, c, size);
    }
  }

  const MODES = { bars, ring, wave, particles: particlesMode };

  function draw(x, w, h, mode, layout, T, t) {
    x.clearRect(0, 0, w, h);
    (MODES[mode] || bars)(x, w, h, layout, T, t);
  }

  // track position as a dotted arc inside the orb (0..1)
  function progressArc(x, w, h, frac, T) {
    const g = geometry('orb', w, h), r = g.R - 8, n = 180;
    for (let i = 0; i < n; i++) {
      const f = i / n, a = f * Math.PI * 2 - Math.PI / 2, done = f <= frac;
      px(x, g.cx + Math.cos(a) * r, g.cy + Math.sin(a) * r, done ? T.peak : T.dim, done ? 2 : 1);
    }
  }

  // spinning pixel vinyl, used when there is no cover art
  function cover(x, T, spin, s) {
    const m = (s - 1) / 2, R = s / 2 - 0.1;
    x.clearRect(0, 0, s, s);
    const cols = [T.ramp[0], T.ramp[1], T.ramp[2], T.dim];
    for (let i = 0; i < s; i++) for (let j = 0; j < s; j++) {
      const dx = i - m, dy = j - m, d = Math.hypot(dx, dy);
      if (d > R) continue;
      let c;
      if (d < R * 0.26) c = T.void;
      else if (d > R - 1) c = T.peak;
      else {
        const a = (Math.atan2(dy, dx) + spin) / (Math.PI * 2);
        c = cols[((Math.floor(a * 8) % 4) + 4) % 4];
      }
      x.fillStyle = c; x.fillRect(i, j, 1, 1);
    }
  }

  return { draw, cover, progressArc, config };
})();
