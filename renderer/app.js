const MODE_ORDER = ['bars', 'ring', 'wave', 'particles'];
const LAYOUT_ORDER = ['pill', 'orb', 'card', 'strip'];
const LAYOUT_CLASSES = LAYOUT_ORDER.map(l => 'layout-' + l);
const themeOrder = () => Object.keys(THEMES).concat(settings.customTheme ? ['custom'] : []);
const BAR_GEOMETRY = { thin: { stride: 2, w: 1 }, normal: { stride: 3, w: 2 }, wide: { stride: 5, w: 4 } };
const REPEAT_ORDER = ['all', 'one', 'off'];
const PIXEL_SCALE = { pill: 3, orb: 2, card: 3, strip: 3 };
const COVER_PIXELS = { pill: 28, orb: 16, card: 22, strip: 24 };
const MODE_TAG = { bars: 'BARS', ring: 'RING', wave: 'WAVE', particles: 'PART' };
const VOL_STEPS = 8;

const $ = id => document.getElementById(id);
const body = document.body;
const vizCanvas = $('viz'), vctx = vizCanvas.getContext('2d');
const coverCanvas = $('cover');

let settings = { mode: 'bars', layout: 'pill', theme: 'wallpaper', volume: 0.8, shuffle: false, repeat: 'all' };
let theme = THEMES.wallpaper;
const Settings = { get: () => settings }; // read by playlist.js

const fmt = s => (s > 0 && isFinite(s) ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}` : '0:00');
const cycle = (list, cur) => list[(list.indexOf(cur) + 1) % list.length];

// ---------- settings -> UI ----------
function applySettings(s) {
  const prev = settings;
  settings = s;
  theme = resolveTheme(s);
  for (const [k, v] of Object.entries(theme)) if (typeof v === 'string') document.documentElement.style.setProperty('--' + k, v);
  audio.config.gain = s.sensitivity;
  audio.config.kick = s.kick;
  audio.config.smoothing = s.smoothing;
  Draw.config.bar = BAR_GEOMETRY[s.barWidth] || BAR_GEOMETRY.normal;
  body.classList.remove(...LAYOUT_CLASSES);
  body.classList.add('layout-' + s.layout);
  body.classList.toggle('pl-open', !!s.playlistOpen);
  document.querySelectorAll('#toolbar [data-mode]').forEach(b => b.classList.toggle('on', b.dataset.mode === s.mode));
  $('tag-mode').textContent = MODE_TAG[s.mode];

  coverCanvas.width = coverCanvas.height = COVER_PIXELS[s.layout];
  Player.setVolume(s.volume);
  Player.setShuffle(!!s.shuffle);
  Player.setRepeat(s.repeat);
  document.querySelectorAll('[data-act="shuffle"]').forEach(b => b.classList.toggle('off', !s.shuffle));
  document.querySelectorAll('[data-act="repeat"]').forEach(b => {
    b.dataset.i = s.repeat === 'one' ? 'repeat1' : 'repeat';
    b.classList.toggle('off', s.repeat === 'off');
  });
  renderVolume();
  Icons.paintAll(theme);

  // (re)load the browser when it is first opened or the music root changed
  if (s.playlistOpen && (!Playlist.loaded || prev.musicRoot !== s.musicRoot)) Playlist.open(s.browseDir || s.musicRoot);
  // wait a frame so the new layout CSS has sized the canvas
  requestAnimationFrame(sizeCanvas);
}

// panel transparency is a setting, so the panel color is the theme background at that opacity
function resolveTheme(s) {
  const base = s.theme === 'custom' && s.customTheme ? s.customTheme : THEMES[s.theme] || THEMES.wallpaper;
  const n = parseInt(base.void.slice(1), 16);
  return { ...base, panel: `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${s.opacity ?? 0.8})` };
}

function sizeCanvas() {
  const scale = Math.max(1, (PIXEL_SCALE[settings.layout] || 3) + (settings.pixel || 0));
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
  [...box.children].forEach((s, i) => s.classList.toggle('off', (i + 1) / VOL_STEPS > settings.volume + 0.001));
}

// ---------- player -> UI ----------
function renderTrack() {
  const t = Player.track, m = Player.meta, fromPlayer = audio.source === 'player';
  body.classList.toggle('no-track', !t);
  const src = $('src');
  src.textContent = fromPlayer ? '▶ PLAYER' : t ? 'II PAUSE' : 'SYS';
  src.classList.toggle('sys', !fromPlayer);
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
  Icons.paintAll(theme);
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
let hover = false, hoverOffTimer = null;
function setHover(on) {
  if (on) { clearTimeout(hoverOffTimer); hoverOffTimer = null; }
  if (on === hover) return;
  if (!on) {
    // small delay so moving between the panel and the toolbar does not flicker
    if (!hoverOffTimer) hoverOffTimer = setTimeout(() => { hoverOffTimer = null; hover = false; body.classList.remove('hover'); window.viz.setIgnore(true); }, 350);
    return;
  }
  hover = true;
  body.classList.add('hover');
  window.viz.setIgnore(false);
}
document.addEventListener('mousemove', e => setHover(!!e.target.closest('.hit')));
document.addEventListener('mouseleave', () => setHover(false));

const panel = $('panel');
panel.addEventListener('pointerdown', e => {
  // controls, the progress bar and the volume are clicks, not drags
  if (e.button !== 0 || e.target.closest('button, #progress, #vol')) return;
  panel.setPointerCapture(e.pointerId);
  window.viz.dragStart();
});
const endDrag = () => window.viz.dragEnd();
panel.addEventListener('pointerup', endDrag);
panel.addEventListener('pointercancel', endDrag);
document.addEventListener('contextmenu', e => { e.preventDefault(); window.viz.menu(); });

$('toolbar').addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.mode) window.viz.update({ mode: b.dataset.mode });
  else if (b.id === 'btn-theme') window.viz.update({ theme: cycle(themeOrder(), settings.theme) });
  else if (b.id === 'btn-layout') window.viz.update({ layout: cycle(LAYOUT_ORDER, settings.layout) });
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
  else if (e.code === 'KeyL') window.viz.update({ layout: cycle(LAYOUT_ORDER, settings.layout) });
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
  Playlist.drawEq(theme);

  if (audio.source !== lastSource) { lastSource = audio.source; renderTrack(); }

  if (t - lastText > 120) {
    lastText = t;
    const silent = !audio.ready || audio.db < -60;
    body.classList.toggle('silent', silent);
    $('db').textContent = audio.ready ? (silent ? 'тиша' : audio.db.toFixed(1) + ' dB') : '—';
    if (Player.track) {
      const d = Player.duration, c = Player.time, f = d ? c / d : 0;
      $('prog-fill').style.width = f * 100 + '%';
      $('prog-knob').style.left = `calc(${f * 100}% - 4px)`;
      $('t-cur').textContent = fmt(c);
      $('t-end').textContent = settings.layout === 'card' ? '-' + fmt(d - c) : fmt(d);
    }
    // a system-capture error only matters while system audio is what we show
    const err = audio.source === 'system' ? audio.error : null;
    if (err !== shownError) {
      shownError = err;
      let el = $('error');
      if (!el && shownError) { el = document.createElement('div'); el.id = 'error'; body.appendChild(el); }
      if (el) { el.textContent = shownError || ''; el.style.display = shownError ? 'block' : 'none'; }
    }
  }
}

window.viz.onSettings(applySettings);
addEventListener('resize', sizeCanvas);
sizeCanvas();
renderTrack();
audio.startSystem();
requestAnimationFrame(frame);
