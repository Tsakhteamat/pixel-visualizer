const test = require('node:test');
const assert = require('node:assert');
const { createKickDetector } = require('../renderer/beat.js');

// deterministic noise
function noise(seed) { return () => ((seed = (seed * 16807) % 2147483647) / 2147483647) - 0.5; }

// raw bass energy at 60 fps: base level + a sharp kick every `period` ms
function run({ base, kickAmp, period, secs = 10, noiseAmp = 0.02, fps = 60 }) {
  const detect = createKickDetector(), rnd = noise(7), dt = 1000 / fps;
  let hits = 0, kicks = 0;
  for (let f = 0; f < secs * fps; f++) {
    const now = f * dt, since = now % period;
    if (kickAmp && since < dt) kicks++;
    const bass = Math.min(1, base + kickAmp * Math.exp(-since / 40) + rnd() * noiseAmp);
    if (detect(bass, now)) hits++;
  }
  return { hits, kicks };
}

test('catches kicks over sustained bass (dense breakcore)', () => {
  const { hits, kicks } = run({ base: 0.75, kickAmp: 0.22, period: 172 });
  assert.ok(hits >= kicks * 0.9 && hits <= kicks * 1.1, `${hits} hits for ${kicks} kicks`);
});

test('catches sparse kicks on a quiet track', () => {
  const { hits, kicks } = run({ base: 0.2, kickAmp: 0.4, period: 500 });
  assert.ok(hits >= kicks * 0.9 && hits <= kicks * 1.1, `${hits} hits for ${kicks} kicks`);
});

test('stays quiet on steady bass without kicks', () => {
  const { hits } = run({ base: 0.7, kickAmp: 0, period: 1000 });
  assert.ok(hits <= 3, `${hits} false hits`);
});
