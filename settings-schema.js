// What a settings file / renderer patch may contain. Pure, so it is unit-tested in plain node.
const MODES = { bars: 'Бари', ring: 'Коло', wave: 'Хвиля', particles: 'Частинки' };
const LAYOUTS = { pill: 'Pill', orb: 'Orb', card: 'Card', strip: 'Strip' };
const THEMES = { wallpaper: 'Обої', neon: 'Neon', mono: 'Mono', acid: 'Acid', custom: 'Своя' };
const REPEATS = { off: 'Без повтору', all: 'Повтор папки', one: 'Повтор треку' };
const BAR_WIDTHS = ['thin', 'normal', 'wide'];
const FPS = [30, 60, 0]; // 0 = as fast as the display refreshes

// numeric settings: [min, max, default]
const RANGES = {
  scale: [0.6, 1.5, 1],
  opacity: [0.3, 1, 0.8],
  pixel: [-1, 1, 0],
  sensitivity: [0.5, 2, 1],
  kick: [0, 1.5, 1],
  smoothing: [0, 1, 0.5],
};

const COLOR_KEYS = ['void', 'accent', 'accent2', 'text', 'sub', 'chip', 'peak', 'dim'];
const HEX = /^#[0-9a-f]{6}$/i;

const DEFAULTS = {
  mode: 'bars', layout: 'pill', theme: 'wallpaper',
  alwaysOnTop: true, clickThrough: false, positions: {},
  musicRoot: null, browseDir: null, playlistOpen: false,
  volume: 0.8, shuffle: false, repeat: 'all',
  barWidth: 'normal', fps: 60, customTheme: null,
  ...Object.fromEntries(Object.entries(RANGES).map(([k, [, , d]]) => [k, d])),
};

function cleanTheme(t) {
  if (!t || typeof t !== 'object') return null;
  const out = {};
  for (const k of COLOR_KEYS) { if (!HEX.test(t[k])) return null; out[k] = t[k]; }
  if (!Array.isArray(t.ramp) || t.ramp.length !== 5 || !t.ramp.every(c => HEX.test(c))) return null;
  out.ramp = [...t.ramp];
  return out;
}

// keeps only known keys with valid values; anything else is dropped, never "fixed"
function cleanPatch(patch) {
  const clean = {};
  if (!patch || typeof patch !== 'object') return clean;
  if (MODES[patch.mode]) clean.mode = patch.mode;
  if (LAYOUTS[patch.layout]) clean.layout = patch.layout;
  if (THEMES[patch.theme]) clean.theme = patch.theme;
  if (REPEATS[patch.repeat]) clean.repeat = patch.repeat;
  if (BAR_WIDTHS.includes(patch.barWidth)) clean.barWidth = patch.barWidth;
  if (FPS.includes(patch.fps)) clean.fps = patch.fps;
  for (const k of ['shuffle', 'playlistOpen', 'alwaysOnTop', 'clickThrough']) {
    if (typeof patch[k] === 'boolean') clean[k] = patch[k];
  }
  if (typeof patch.volume === 'number' && patch.volume >= 0 && patch.volume <= 1) clean.volume = patch.volume;
  for (const [k, [min, max]] of Object.entries(RANGES)) {
    if (typeof patch[k] === 'number' && patch[k] >= min && patch[k] <= max) clean[k] = patch[k];
  }
  if ('customTheme' in patch) {
    const t = patch.customTheme === null ? null : cleanTheme(patch.customTheme);
    if (t || patch.customTheme === null) clean.customTheme = t;
  }
  return clean;
}

// a whole saved file: start from defaults, take what is valid
function normalize(saved) {
  const s = { ...DEFAULTS, positions: {} };
  if (!saved || typeof saved !== 'object') return s;
  Object.assign(s, cleanPatch(saved));
  if (saved.positions && typeof saved.positions === 'object') {
    for (const l of Object.keys(LAYOUTS)) {
      const p = saved.positions[l];
      if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) s.positions[l] = { x: p.x, y: p.y };
    }
  }
  if (typeof saved.musicRoot === 'string') s.musicRoot = saved.musicRoot;
  if (typeof saved.browseDir === 'string') s.browseDir = saved.browseDir;
  if (s.theme === 'custom' && !s.customTheme) s.theme = DEFAULTS.theme;
  return s;
}

module.exports = { MODES, LAYOUTS, THEMES, REPEATS, BAR_WIDTHS, FPS, RANGES, COLOR_KEYS, DEFAULTS, cleanPatch, normalize };
