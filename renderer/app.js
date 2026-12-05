const MODE_ORDER = ['bars', 'ring', 'wave', 'particles'];
const themeOrder = () => Object.keys(THEMES).concat(settings.customTheme ? ['custom'] : []);
const layoutOrder = () => Object.keys(settings.skinInfo?.formats.widget.layouts || { pill: 1 });
// thin / wide override the skin's own bar size (that one is "normal")
const BAR_GEOMETRY = { thin: { stride: 2, w: 1 }, wide: { stride: 5, w: 4 } };
const REPEAT_ORDER = ['all', 'one', 'off'];
const COVER_PIXELS = { pill: 28, orb: 16, card: 22, strip: 24 };
const MODE_TAG = { bars: 'BARS', ring: 'RING', wave: 'WAVE', particles: 'PART' };
const VOL_STEPS = 8;
// theme palette key -> the CSS variable skins use (docs/skins.md)
const THEME_VARS = { void: 'c-bg', panel: 'c-panel', accent: 'c-accent', accent2: 'c-accent-2', text: 'c-text',
  sub: 'c-sub', chip: 'c-chip', peak: 'viz-peak', dim: 'viz-dim' };

const $ = id => document.getElementById(id);
const root = document.body; // data-part="root"
const vizCanvas = $('viz'), vctx = vizCanvas.getContext('2d');
const coverCanvas = $('cover');
const skinLink = $('skin-css');

let settings = { mode: 'bars', layout: 'pill', theme: 'wallpaper', volume: 0.8, shuffle: false, repeat: 'all' };
let theme = { ...THEMES.wallpaper };
let vizPixel = 3;
const Settings = { get: () => settings }; // read by playlist.js

const fmt = s => (s > 0 && isFinite(s) ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}` : '0:00');
const cycle = (list, cur) => list[(list.indexOf(cur) + 1) % list.length];
const flag = (el, name, on) => el.toggleAttribute(name, !!on);

// ---------- skin ----------
let skinReady = null;
function loadSkin(href) {
  if (skinLink.getAttribute('href') === href) return skinReady;
  skinReady = new Promise(done => {
    skinLink.onload = done;
    // a broken user skin must not keep the widget hidden forever
    skinLink.onerror = () => { console.warn('skin css failed:', href); done(); };
  });
  skinLink.setAttribute('href', href);
  return skinReady;
}

// any CSS color -> #rrggbb, because the renderers add alpha as a hex suffix
const colorProbe = document.createElement('canvas').getContext('2d');
function toHex(c, fallback) {
  colorProbe.fillStyle = '#000';
  colorProbe.fillStyle = c || fallback;
  const v = colorProbe.fillStyle;
  if (v.startsWith('#')) return v;
  const [r, g, b] = v.match(/[\d.]+/g).map(Number);
  return '#' + [r, g, b].map(n => Math.round(n).toString(16).padStart(2, '0')).join('');
}

// the colors and sizes the renderers use, as the skin (plus the theme on top) set them
function readSkinVars() {
  const cs = getComputedStyle(root), v = name => cs.getPropertyValue('--' + name).trim();
  const T = {};
  for (const [k, name] of Object.entries(THEME_VARS)) T[k] = k === 'panel' ? v(name) : toHex(v(name), THEMES.wallpaper[k]);
  T.ramp = [1, 2, 3, 4, 5].map(i => toHex(v('viz-ramp-' + i), THEMES.wallpaper.ramp[i - 1]));
  theme = T;
  const num = (name, def) => (Number.isFinite(parseFloat(v(name))) ? parseFloat(v(name)) : def);
  vizPixel = num('viz-pixel', 3);
  const w = Math.max(1, Math.round(num('viz-bar-width', 2))), gap = Math.max(0, Math.round(num('viz-bar-gap', 1)));
  Draw.config.bar = BAR_GEOMETRY[settings.barWidth] || { stride: w + gap, w };
}

// ---------- settings -> UI ----------
function applySettings(s) {
  const prev = settings;
  settings = s;
  const skinLoaded = loadSkin(s.skinInfo.css);
  // the theme's palette goes over the skin's own colors; the panel gets the opacity setting
  for (const [k, v] of Object.entries(resolveTheme(s))) {
    if (k === 'ramp') v.forEach((c, i) => root.style.setProperty('--viz-ramp-' + (i + 1), c));
    else if (THEME_VARS[k]) root.style.setProperty('--' + THEME_VARS[k], v);
  }
  audio.config.gain = s.sensitivity;
  audio.config.kick = s.kick;
  audio.config.smoothing = s.smoothing;
  root.dataset.layout = s.layout;
  flag(root, 'data-playlist', s.playlistOpen);
  document.querySelectorAll('[data-part="btn-mode"]').forEach(b => b.setAttribute('aria-pressed', b.dataset.mode === s.mode));
  $('tag-mode').textContent = MODE_TAG[s.mode];

  coverCanvas.width = coverCanvas.height = COVER_PIXELS[s.layout] || 24;
  Player.setVolume(s.volume);
  Player.setShuffle(!!s.shuffle);
  Player.setRepeat(s.repeat);
  document.querySelectorAll('[data-act="shuffle"]').forEach(b => flag(b, 'data-off', !s.shuffle));
  document.querySelectorAll('[data-act="repeat"]').forEach(b => {
    b.dataset.i = s.repeat === 'one' ? 'repeat1' : 'repeat';
    flag(b, 'data-off', s.repeat === 'off');
  });
  renderVolume();

  // (re)load the browser when it is first opened or the music root changed
  if (s.playlistOpen && (!Playlist.loaded || prev.musicRoot !== s.musicRoot)) Playlist.open(s.browseDir || s.musicRoot);
  skinLoaded.then(() => {
    readSkinVars();
    Icons.paintAll();
    // wait a frame so the layout CSS has sized everything
    requestAnimationFrame(() => { sizeCanvas(); reportHits(); });
    if (!shown) { shown = true; window.viz.ready(); }
  });
}
let shown = false;

// panel transparency is a setting, so the panel color is the theme background at that opacity
function resolveTheme(s) {
  const base = s.theme === 'custom' && s.customTheme ? s.customTheme : THEMES[s.theme] || THEMES.wallpaper;
  const n = parseInt(base.void.slice(1), 16);
  return { ...base, panel: `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${s.opacity ?? 0.8})` };
}

function sizeCanvas() {
  const scale = Math.max(1, vizPixel + (settings.pixel || 0));
  const w = Math.max(1, Math.round(vizCanvas.offsetWidth / scale)), h = Math.max(1, Math.round(vizCanvas.offsetHeight / scale));
  if (vizCanvas.width !== w || vizCanvas.height !== h) { vizCanvas.width = w; vizCanvas.height = h; }
}

function renderVolume() {
  const box = $('vol');
  if (box.children.length !== VOL_STEPS) {
    box.replaceChildren(...Array.from({ length: VOL_STEPS }, (_, i) => {
      const s = document.createElement('i');
      s.style.height = 4 + i * 2 + 'px';
      s.dataset.v = (i + 1) / VOL_STEPS;
      return s;
    }));
  }
  [...box.children].forEach((s, i) => flag(s, 'data-off', (i + 1) / VOL_STEPS > settings.volume + 0.001));
}

// ---------- player -> UI ----------
function renderTrack() {
  const t = Player.track, m = Player.meta, fromPlayer = audio.source === 'player';
  flag(root, 'data-has-track', t);
  flag(root, 'data-playing', Player.playing);
  root.dataset.source = fromPlayer ? 'player' : 'system';
  $('src').textContent = fromPlayer ? '▶ PLAYER' : t ? 'II PAUSE' : 'SYS';
  if (t) {
    $('title').textContent = m?.title || t.name.replace(/\.[^.]+$/, '');
    $('artist').textContent = [m?.artist, settings.layout === 'card' ? m?.year : null].filter(Boolean).join(' · ') || ' ';
    Cover.setImage(m?.cover || null);
  } else {
    $('title').textContent = 'SYSTEM AUDIO';
    $('artist').textContent = '';
    Cover.setImage(null);
  }
  document.querySelectorAll('[data-act="toggle"]').forEach(b => { b.dataset.i = Player.playing ? 'pause' : 'play'; });
  Icons.paintAll();
  Playlist.markCurrent();
}
Player.onChange(renderTrack);

// ---------- actions ----------
function act(name) {
  switch (name) {
    case 'toggle':
      // nothing queued yet: play the folder the browser shows (or the whole library)
      if (!Player.toggle()) Playlist.loaded ? Playlist.playAll() : Playlist.open(settings.browseDir || settings.musicRoot).then(Playlist.playAll);
      break;
    case 'next': Player.next(); break;
    case 'prev': Player.prev(); break;
    case 'shuffle': window.viz.update({ shuffle: !settings.shuffle }); break;
    case 'repeat': window.viz.update({ repeat: cycle(REPEAT_ORDER, settings.repeat) }); break;
    case 'list': window.viz.update({ playlistOpen: !settings.playlistOpen }); break;
    case 'folder': window.viz.chooseRoot(); break;
    case 'playall': Playlist.playAll(); break;
  }
}
window.viz.onPlayerCmd(act);

document.addEventListener('click', e => {
  const b = e.target.closest('[data-act]');
  if (b) act(b.dataset.act);
});
// buttons never take focus, otherwise Space would both "press" the focused button and toggle playback
document.addEventListener('mousedown', e => { if (e.target.closest('button')) e.preventDefault(); });

$('progress').addEventListener('pointerdown', e => {
  const r = e.currentTarget.getBoundingClientRect();
  Player.seek((e.clientX - r.left) / r.width);
});
$('vol').addEventListener('pointerdown', e => {
  const v = Number(e.target.dataset.v);
  if (v) window.viz.update({ volume: v });
});
// mouse wheel over the widget = volume, in every layout
$('panel').addEventListener('wheel', e => {
  e.preventDefault();
  const v = Math.round(Math.max(0, Math.min(1, settings.volume + (e.deltaY < 0 ? 0.05 : -0.05))) * 100) / 100;
  window.viz.update({ volume: v });
}, { passive: false });

// ---------- input: hover / click-through, drag, menu, toolbar, keys ----------
// The window ignores the mouse except over these rects; the backend watches the cursor and tells
// us when it is over one. The toolbar only counts while it is shown.
let hover = false, hoverOffTimer = null;
function reportHits() {
  const rects = [...document.querySelectorAll('.hit')]
    .filter(el => hover || el.id !== 'toolbar')
    .map(el => el.getBoundingClientRect())
    .filter(r => r.width > 0 && r.height > 0)
    .map(r => [r.left, r.top, r.width, r.height]);
  window.viz.setHitRects(rects);
}
function setHover(on) {
  if (on) { clearTimeout(hoverOffTimer); hoverOffTimer = null; }
  if (on === hover) return;
  if (!on) {
    // small delay so moving between the panel and the toolbar does not flicker
    if (!hoverOffTimer) hoverOffTimer = setTimeout(() => { hoverOffTimer = null; hover = false; flag(root, 'data-hover', false); reportHits(); }, 350);
    return;
  }
  hover = true;
  flag(root, 'data-hover', true);
  reportHits();
}
window.viz.onHover(setHover);
new ResizeObserver(() => { sizeCanvas(); reportHits(); }).observe(root);

$('panel').addEventListener('pointerdown', e => {
  // controls, the progress bar and the volume are clicks, not drags
  if (e.button !== 0 || e.target.closest('button, #progress, #vol')) return;
  window.viz.dragStart();
});
document.addEventListener('contextmenu', e => { e.preventDefault(); window.viz.menu(); });

$('toolbar').addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.mode) window.viz.update({ mode: b.dataset.mode });
  else if (b.id === 'btn-theme') window.viz.update({ theme: cycle(themeOrder(), settings.theme) });
  else if (b.id === 'btn-layout') window.viz.update({ layout: cycle(layoutOrder(), settings.layout) });
  else if (b.id === 'btn-settings') window.viz.openSettings();
});

document.addEventListener('keydown', e => {
  const n = Number(e.key);
  if (n >= 1 && n <= 4) window.viz.update({ mode: MODE_ORDER[n - 1] });
  else if (e.key === ' ') { e.preventDefault(); act('toggle'); }
  else if (e.key === 'ArrowRight') Player.seekBy(5);
  else if (e.key === 'ArrowLeft') Player.seekBy(-5);
  // e.code, not e.key: the shortcuts must also work with the Ukrainian layout on
  else if (e.code === 'KeyT') window.viz.update({ theme: cycle(themeOrder(), settings.theme) });
  else if (e.code === 'KeyL') window.viz.update({ layout: cycle(layoutOrder(), settings.layout) });
  else if (e.code === 'KeyP') act('list');
  else if (e.code === 'KeyS') window.viz.openSettings();
});

// ---------- main loop ----------
let lastText = 0, spin = 0, shownError = null, lastSource = audio.source, lastFrame = 0;
function frame(t) {
  requestAnimationFrame(frame);
  // FPS cap: skip display refreshes until a frame is due (2 ms slack for rAF jitter)
  if (settings.fps && t - lastFrame < 1000 / settings.fps - 2) return;
  lastFrame = t;
  audio.tick(t);
  const w = vizCanvas.width, h = vizCanvas.height;
  Draw.draw(vctx, w, h, settings.mode, settings.layout, theme, t);
  if (settings.layout === 'orb' && Player.track && Player.duration) Draw.progressArc(vctx, w, h, Player.time / Player.duration, theme);
  spin += 0.01 + audio.level * 0.06;
  Cover.render(coverCanvas, theme, spin);
  Playlist.drawEq();

  if (audio.source !== lastSource) { lastSource = audio.source; renderTrack(); }

  if (t - lastText > 120) {
    lastText = t;
    const silent = !audio.ready || audio.db < -60;
    flag(root, 'data-silent', silent);
    $('db').textContent = audio.ready ? (silent ? 'тиша' : audio.db.toFixed(1) + ' dB') : '—';
    if (Player.track) {
      const d = Player.duration, c = Player.time, f = d ? c / d : 0;
      $('prog-fill').style.width = f * 100 + '%';
      $('prog-knob').style.left = `calc(${f * 100}% - 4px)`;
      $('t-cur').textContent = fmt(c);
      $('t-end').textContent = settings.layout === 'card' ? '-' + fmt(d - c) : fmt(d);
    }
    // a system-capture error only matters while system audio is what we show
    const err = audio.source === 'system' ? audio.error || settings.audioError || null : null;
    if (err !== shownError) {
      shownError = err;
      $('error').textContent = err ? 'звук не захопився: ' + err : '';
      $('error').hidden = !err;
    }
  }
}

window.viz.onSettings(applySettings);
renderTrack();
requestAnimationFrame(frame);
