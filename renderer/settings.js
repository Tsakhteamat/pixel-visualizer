// Settings window. Every control writes straight to the shared settings (the widget updates live),
// except the color editor, which keeps a draft until "Save as custom".
const $ = id => document.getElementById(id);
const page = $('page');
const STEPS = 10;
const COLOR_NAMES = {
  void: 'фон', accent: 'акцент', accent2: 'акцент 2', text: 'текст',
  sub: 'підпис', chip: 'кнопки', peak: 'піки', dim: 'тінь',
};
const BASE_NAMES = { wallpaper: 'ОБОЇ', neon: 'NEON', mono: 'MONO', acid: 'ACID' };

let S = null;                  // last settings from main
let tab = 'visual';
let draft = null;              // color editor palette (no "panel": it is derived from the background)
let sel = 'accent';            // selected color: a key or 'ramp0'..'ramp4'

const set = patch => window.viz.update(patch);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const pct = v => Math.round(v * 100) + '%';

// ---------- controls ----------
function opt(label, control, hint) {
  const row = el('div', 'opt');
  const l = el('span', null, label);
  if (hint) l.appendChild(el('small', null, hint));
  row.append(l, control);
  return row;
}

// Cyrillic labels get the font that has Cyrillic, Latin ones keep Silkscreen
const isUa = text => /[а-яіїєґ]/i.test(text);

function seg(key, options) {
  const box = el('span', 'seg');
  for (const [value, label] of options) {
    const b = el('button', (isUa(label) ? 'ua ' : '') + (S[key] === value ? 'on' : ''), label);
    b.onclick = () => set({ [key]: value });
    box.appendChild(b);
  }
  return box;
}

function toggle(on, onClick) {
  const t = el('button', 'tog' + (on ? ' on' : ''));
  t.appendChild(el('i'));
  t.onclick = onClick;
  return t;
}

// 10 clickable steps across [min, max]; the wheel moves one step
function steps(key, fmt) {
  const [min, max] = S.ranges[key];
  const valueAt = i => Math.round((min + (i * (max - min)) / (STEPS - 1)) * 100) / 100;
  const index = Math.round(((S[key] - min) / (max - min)) * (STEPS - 1));
  const box = el('span', 'sl'), bar = el('span', 'steps');
  for (let i = 0; i < STEPS; i++) {
    const s = el('i', i <= index ? '' : 'off');
    s.onclick = () => set({ [key]: valueAt(i) });
    bar.appendChild(s);
  }
  bar.onwheel = e => {
    e.preventDefault();
    set({ [key]: valueAt(Math.max(0, Math.min(STEPS - 1, index + (e.deltaY < 0 ? 1 : -1)))) });
  };
  box.append(bar, el('b', null, fmt(S[key])));
  return box;
}

const button = (label, onClick, cls = 'b') => { const b = el('button', cls + (isUa(label) ? ' ua' : ''), label); b.onclick = onClick; return b; };
const heading = text => el('div', 'h', text);

// ---------- tabs ----------
const TABS = {
  general: {
    hint: 'працює одразу',
    render: () => [
      heading('ВІКНО'),
      opt('Поверх усіх вікон', toggle(S.alwaysOnTop, () => set({ alwaysOnTop: !S.alwaysOnTop }))),
      opt('Пропускати кліки', toggle(S.clickThrough, () => set({ clickThrough: !S.clickThrough })), 'віджет не чіпається мишкою; вимкнути — з трею'),
      opt('Позиція віджета', button('СКИНУТИ', () => window.viz.resetPosition())),
      heading('СИСТЕМА'),
      opt('Запуск з Windows', toggle(S.openAtLogin, () => window.viz.setLogin(!S.openAtLogin))),
    ],
    reset: { alwaysOnTop: true, clickThrough: false },
  },
  visual: {
    hint: 'зміни видно на віджеті одразу',
    render: () => [
      heading('РЕЖИМ І ВИГЛЯД'),
      opt('Режим', seg('mode', [['bars', 'BARS'], ['ring', 'RING'], ['wave', 'WAVE'], ['particles', 'PART']])),
      opt('Скін', seg('skin', S.skins.map(k => [k.id, k.name.toUpperCase()]))),
      // layouts belong to the skin, so the list comes from its skin.json
      opt('Вигляд', seg('layout', Object.keys(S.skinInfo.formats.widget.layouts).map(l => [l, l.toUpperCase()]))),
      opt('Тема', seg('theme', [...Object.entries(BASE_NAMES), ...(S.customTheme ? [['custom', 'СВОЯ']] : [])])),
      heading('ВІДЖЕТ'),
      opt('Масштаб', steps('scale', pct)),
      opt('Прозорість фону', steps('opacity', pct), 'менше — крізь панель видно обої'),
      opt('Розмір пікселя', seg('pixel', [[-1, 'ДРІБНІ'], [0, 'СЕРЕДНІ'], [1, 'ВЕЛИКІ']])),
      opt('FPS', seg('fps', [[30, '30'], [60, '60'], [0, 'MAX']]), 'менше — менше навантаження'),
    ],
    reset: { scale: 1, opacity: 0.8, pixel: 0, fps: 60 },
  },
  sound: {
    hint: 'зміни видно на віджеті одразу',
    render: () => [
      heading('РЕАКЦІЯ НА ЗВУК'),
      opt('Чутливість', steps('sensitivity', v => 'x' + v.toFixed(1)), 'наскільки високо стрибають бари на тихому'),
      opt('Сила біта', steps('kick', pct), 'як сильно коло й частинки б\'ють на бочку'),
      opt('Плавність', steps('smoothing', pct), 'менше — різкіше, більше — бари падають повільно'),
      heading('BARS'),
      opt('Ширина барів', seg('barWidth', [['thin', 'ТОНКІ'], ['normal', 'ЗВИЧАЙНІ'], ['wide', 'ШИРОКІ']])),
    ],
    reset: { sensitivity: 1, kick: 1, smoothing: 0.5, barWidth: 'normal' },
  },
  colors: { hint: 'клікни по кольору, щоб змінити', render: renderColors },
  player: {
    hint: 'плеєр грає музику з цієї папки',
    render: () => [
      heading('МУЗИКА'),
      opt('Папка', (() => {
        const box = el('span', 'seg');
        box.append(el('span', 'path', S.musicRoot || 'не вибрано'), button('ЗМІНИТИ', () => window.viz.chooseRoot()));
        return box;
      })()),
      opt('Перемішувати', toggle(S.shuffle, () => set({ shuffle: !S.shuffle }))),
      opt('Повтор', seg('repeat', [['all', 'ПАПКА'], ['one', 'ТРЕК'], ['off', 'ВИМК']])),
      opt('Гучність', steps('volume', pct)),
    ],
    reset: { shuffle: false, repeat: 'all', volume: 0.8 },
  },
  keys: {
    hint: 'клавіші працюють, коли віджет у фокусі (клікни по ньому)',
    render: () => {
      const g = el('div', 'keys');
      for (const [k, d] of [['1–4', 'режим: бари, коло, хвиля, частинки'], ['ПРОБІЛ', 'грати / пауза'], ['← →', 'перемотати на 5 с'],
        ['T', 'наступна тема'], ['L', 'наступний вигляд'], ['P', 'плейлист'], ['S', 'ці налаштування'],
        ['КОЛІЩАТКО', 'гучність (над віджетом)'], ['ПКМ', 'меню'], ['МЕДІАКЛАВІШІ', 'поки грає плеєр']]) {
        g.append(el('kbd', null, k), el('span', null, d));
      }
      return [heading('ГАРЯЧІ КЛАВІШІ'), g];
    },
  },
};
// volume is not a schema range (0..1 lives outside RANGES), give the steps control one
const withVolumeRange = s => ({ ...s, ranges: { ...s.ranges, volume: [0.1, 1] } });

// ---------- colors ----------
const paletteOf = name => { const { panel, ...rest } = THEMES[name]; return { ...rest, ramp: [...rest.ramp] }; };
const getColor = k => (k.startsWith('ramp') ? draft.ramp[+k.slice(4)] : draft[k]);
function setColor(k, c) { if (k.startsWith('ramp')) draft.ramp[+k.slice(4)] = c; else draft[k] = c; }

function renderColors() {
  draft ??= S.customTheme ? structuredClone(S.customTheme) : paletteOf(S.theme in THEMES ? S.theme : 'wallpaper');
  const base = el('span', 'seg');
  for (const [id, label] of Object.entries(BASE_NAMES)) base.appendChild(button(label, () => { draft = paletteOf(id); render(); }, 'b'));

  const sw = el('div', 'sw');
  for (const [k, name] of Object.entries(COLOR_NAMES)) {
    const b = el('button', sel === k ? 'sel' : '');
    const i = el('i'); i.style.background = draft[k];
    b.append(i, el('span', null, name), el('small', null, draft[k].toUpperCase()));
    b.onclick = e => openPicker(k, e.currentTarget);
    sw.appendChild(b);
  }
  const ramp = el('div', 'ramp');
  draft.ramp.forEach((c, n) => {
    const b = el('button', sel === 'ramp' + n ? 'sel' : '');
    b.style.background = c;
    b.title = c.toUpperCase();
    b.onclick = e => openPicker('ramp' + n, e.currentTarget);
    ramp.appendChild(b);
  });
  const preview = el('canvas'); preview.id = 'preview'; preview.width = 180; preview.height = 32;
  return [opt('Почати з теми', base), heading('ІНТЕРФЕЙС'), sw, heading('ГРАДІЄНТ ВІЗУАЛУ (тихо → гучно)'), ramp, preview];
}

const colorButtons = () => [
  button('СКИНУТИ', () => { draft = S.customTheme ? structuredClone(S.customTheme) : paletteOf('wallpaper'); closePicker(); render(); }),
  ...(S.customTheme ? [button('ВИДАЛИТИ', () => { draft = null; closePicker(); set({ customTheme: null }); })] : []),
  button('ЗБЕРЕГТИ «СВОЮ»', () => set({ customTheme: draft, theme: 'custom' }), 'b main'),
];

// fake spectrum in the draft colors, so a palette can be judged before saving
function drawPreview(t) {
  const c = $('preview');
  if (c && draft) {
    const x = c.getContext('2d'), w = c.width, h = c.height;
    x.fillStyle = draft.void; x.fillRect(0, 0, w, h);
    for (let i = 0; i < w / 3; i++) {
      const v = Math.abs(Math.sin(i * 0.31 + t / 700) * 0.6 + Math.sin(i * 1.7 - t / 400) * 0.4);
      const bh = Math.round(v * (h - 3));
      for (let y = 0; y < bh; y++) { x.fillStyle = draft.ramp[Math.min(4, Math.floor((y / (h - 3)) * 5))]; x.fillRect(i * 3, h - 1 - y, 2, 1); }
      x.fillStyle = draft.peak; x.fillRect(i * 3, h - 2 - bh, 2, 1);
    }
  }
  requestAnimationFrame(drawPreview);
}

// ---------- color picker (HSV) ----------
const picker = $('picker'), sv = $('sv'), hueC = $('hue'), hexIn = $('hex');
let hsv = [0, 1, 1];

function hexToHsv(hex) {
  const n = parseInt(hex.slice(1), 16), r = (n >> 16) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
  let h = 0;
  if (d) h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [((h * 60) + 360) % 360, max ? d / max : 0, max];
}
function hsvToHex([h, s, v]) {
  const f = n => { const k = (n + h / 60) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); };
  return '#' + [f(5), f(3), f(1)].map(c => Math.round(c * 255).toString(16).padStart(2, '0')).join('').toUpperCase();
}

function paintPicker() {
  const x = sv.getContext('2d'), w = sv.width, h = sv.height;
  x.fillStyle = hsvToHex([hsv[0], 1, 1]); x.fillRect(0, 0, w, h);
  let g = x.createLinearGradient(0, 0, w, 0); g.addColorStop(0, '#fff'); g.addColorStop(1, '#fff0'); x.fillStyle = g; x.fillRect(0, 0, w, h);
  g = x.createLinearGradient(0, 0, 0, h); g.addColorStop(0, '#0000'); g.addColorStop(1, '#000'); x.fillStyle = g; x.fillRect(0, 0, w, h);
  x.strokeStyle = hsv[2] > 0.5 ? '#000' : '#fff'; x.lineWidth = 2;
  x.strokeRect(hsv[1] * w - 4, (1 - hsv[2]) * h - 4, 8, 8);
  const y = hueC.getContext('2d');
  for (let i = 0; i < hueC.width; i++) { y.fillStyle = hsvToHex([(i / hueC.width) * 360, 1, 1]); y.fillRect(i, 0, 1, hueC.height); }
  y.fillStyle = '#fff'; y.fillRect(Math.round((hsv[0] / 360) * hueC.width) - 1, 0, 3, hueC.height);
}

function applyPicked(hex) {
  setColor(sel, hex);
  hexIn.value = hex;
  paintPicker();
  render(); // swatches show the new color; the picker lives outside #page and stays open
}

function openPicker(key, anchor) {
  sel = key;
  hsv = hexToHsv(getColor(key));
  hexIn.value = getColor(key).toUpperCase();
  const r = anchor.getBoundingClientRect(); // before render(): it replaces the anchor
  render();
  picker.hidden = false;
  picker.style.left = Math.min(innerWidth - 214, r.left) + 'px';
  picker.style.top = Math.min(innerHeight - 190, r.bottom + 6) + 'px';
  paintPicker();
}
const closePicker = () => { picker.hidden = true; };

function dragOn(canvas, onPoint) {
  canvas.onpointerdown = e => {
    canvas.setPointerCapture(e.pointerId);
    const move = ev => {
      const r = canvas.getBoundingClientRect();
      onPoint(Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width)), Math.max(0, Math.min(1, (ev.clientY - r.top) / r.height)));
      applyPicked(hsvToHex(hsv));
    };
    move(e);
    canvas.onpointermove = move;
    canvas.onpointerup = () => { canvas.onpointermove = null; };
  };
}
dragOn(sv, (fx, fy) => { hsv[1] = fx; hsv[2] = 1 - fy; });
dragOn(hueC, fx => { hsv[0] = Math.min(359.9, fx * 360); });
hexIn.oninput = () => {
  const v = hexIn.value.trim();
  if (/^#[0-9a-f]{6}$/i.test(v)) { hsv = hexToHsv(v); setColor(sel, v.toUpperCase()); paintPicker(); render(); picker.hidden = false; }
};
document.addEventListener('pointerdown', e => {
  if (!picker.hidden && !picker.contains(e.target) && !e.target.closest('.sw button, .ramp button')) closePicker();
});

// ---------- page ----------
function render() {
  if (!S) return;
  const view = withVolumeRange(S), real = S;
  S = view;
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
  const t = TABS[tab];
  const scroll = page.scrollTop;
  page.replaceChildren(...t.render());
  page.scrollTop = scroll;
  $('hint').textContent = t.hint;
  $('foot-btns').replaceChildren(...(tab === 'colors' ? colorButtons() : t.reset ? [button('СКИНУТИ ВКЛАДКУ', () => set(t.reset))] : []));
  S = real;
}

// the window wears the theme the widget uses
function applyTheme() {
  const base = S.theme === 'custom' && S.customTheme ? S.customTheme : THEMES[S.theme] || THEMES.wallpaper;
  for (const [k, v] of Object.entries(base)) if (typeof v === 'string') document.documentElement.style.setProperty('--' + k, v);
}

window.viz.onSettings(s => {
  // a saved custom theme replaces the draft; otherwise the draft survives other changes
  if (S && JSON.stringify(S.customTheme) !== JSON.stringify(s.customTheme)) draft = s.customTheme ? structuredClone(s.customTheme) : null;
  S = s;
  applyTheme();
  render();
});

document.querySelectorAll('#tabs button').forEach(b => { b.onclick = () => { tab = b.dataset.tab; closePicker(); render(); }; });
$('close').onclick = () => window.viz.closeSettings();
$('min').onclick = () => window.viz.minimizeSettings();
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') picker.hidden ? window.viz.closeSettings() : closePicker();
});
requestAnimationFrame(drawPreview);
