// Kick (onset) detector. Works on RAW bass energy (0..1, no smoothing) and fires on a
// sharp rise (positive flux) above an adaptive threshold: mean + k*stddev of recent flux.
// Comparing smoothed level to its running average (the old approach) misses most kicks
// in dense tracks with sustained bass, because the level never drops between hits.
function createKickDetector({ historyMs = 700, sensitivity = 1.6, minFlux = 0.02, refractoryMs = 80 } = {}) {
  const hist = []; // [time, flux]
  let prev = null, lastHit = -Infinity;

  return function step(bass, now) {
    const flux = prev === null ? 0 : Math.max(0, bass - prev);
    prev = bass;
    while (hist.length && now - hist[0][0] > historyMs) hist.shift();

    let mean = 0, sd = 0;
    if (hist.length) {
      for (const [, f] of hist) mean += f;
      mean /= hist.length;
      for (const [, f] of hist) sd += (f - mean) ** 2;
      sd = Math.sqrt(sd / hist.length);
    }
    const warm = hist.length >= 5;
    hist.push([now, flux]);

    const hit = warm && flux > Math.max(minFlux, mean + sensitivity * sd) && now - lastHit >= refractoryMs;
    if (hit) lastHit = now;
    return hit;
  };
}

if (typeof module !== 'undefined') module.exports = { createKickDetector };
