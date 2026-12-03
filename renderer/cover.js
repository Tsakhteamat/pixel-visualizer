// Track cover turned into pixel art in the theme palette (4x4 ordered dithering by brightness).
// Without a cover it falls back to the spinning pixel vinyl.
const Cover = (() => {
  const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map(v => v / 16 - 0.5);
  let img = null, imgKey = null, imgId = 0, cache = { key: null, data: null };

  function setImage(dataUrl) {
    if (dataUrl === imgKey) return;
    imgKey = dataUrl; img = null; cache.key = null; imgId++;
    if (!dataUrl) return;
    const i = new Image();
    i.onload = () => { if (imgKey === dataUrl) img = i; };
    i.src = dataUrl;
  }

  const hex = h => [1, 3, 5].map(k => parseInt(h.slice(k, k + 2), 16));
  const lum = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

  function quantize(size, T) {
    const tmp = document.createElement('canvas');
    tmp.width = tmp.height = size;
    const t = tmp.getContext('2d');
    t.imageSmoothingQuality = 'high';
    t.drawImage(img, 0, 0, size, size); // downscale averages colors into big pixels
    const data = t.getImageData(0, 0, size, size);
    const px = data.data;

    // palette from dark to light
    const pal = [T.void, T.dim, ...T.ramp].map(hex).sort((a, b) => lum(a) - lum(b));
    // stretch contrast to the cover's own range so dark covers still use the whole palette
    let lo = 255, hi = 0;
    for (let i = 0; i < px.length; i += 4) { const l = lum([px[i], px[i + 1], px[i + 2]]); lo = Math.min(lo, l); hi = Math.max(hi, l); }
    const span = Math.max(1, hi - lo);
    for (let i = 0, p = 0; i < px.length; i += 4, p++) {
      const x = p % size, y = Math.floor(p / size);
      const l = (lum([px[i], px[i + 1], px[i + 2]]) - lo) / span;
      const k = Math.max(0, Math.min(pal.length - 1, Math.round(l * (pal.length - 1) + BAYER[(y % 4) * 4 + (x % 4)])));
      [px[i], px[i + 1], px[i + 2]] = pal[k];
      px[i + 3] = 255;
    }
    return data;
  }

  function render(canvas, T, spin) {
    const size = canvas.width;
    const x = canvas.getContext('2d');
    if (!img) { Draw.cover(x, T, spin, size); return; }
    const key = `${imgId}|${size}|${T.ramp.join()}`;
    if (cache.key !== key) cache = { key, data: quantize(size, T) };
    x.putImageData(cache.data, 0, 0);
  }

  return { setImage, render, has: () => !!img };
})();
