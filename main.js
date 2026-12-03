const { app, BrowserWindow, Tray, Menu, session, desktopCapturer, screen, ipcMain, nativeImage, dialog, globalShortcut } = require('electron');
const path = require('path');
const fs = require('fs');
const music = require('./music');

const MODES = { bars: 'Бари', ring: 'Коло', wave: 'Хвиля', particles: 'Частинки' };
const LAYOUTS = { pill: 'Pill', orb: 'Orb', card: 'Card', strip: 'Strip' };
const THEMES = { wallpaper: 'Обої', neon: 'Neon', mono: 'Mono', acid: 'Acid' };
const REPEATS = { off: 'Без повтору', all: 'Повтор папки', one: 'Повтор треку' };

const DEFAULTS = {
  mode: 'bars', layout: 'pill', theme: 'wallpaper',
  alwaysOnTop: true, clickThrough: false, positions: {},
  musicRoot: null, browseDir: null, playlistOpen: false,
  volume: 0.8, shuffle: false, repeat: 'all',
};

const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');

function loadSettings() {
  let s;
  try {
    const saved = JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
    s = { ...DEFAULTS, ...saved, positions: { ...saved.positions } };
  } catch (e) {
    if (e.code !== 'ENOENT') console.error('settings read failed, using defaults:', e.message);
    s = { ...DEFAULTS, positions: {} };
  }
  // drop unknown values from a hand-edited or older file
  if (!MODES[s.mode]) s.mode = DEFAULTS.mode;
  if (!LAYOUTS[s.layout]) s.layout = DEFAULTS.layout;
  if (!THEMES[s.theme]) s.theme = DEFAULTS.theme;
  if (!REPEATS[s.repeat]) s.repeat = DEFAULTS.repeat;
  if (!(s.volume >= 0 && s.volume <= 1)) s.volume = DEFAULTS.volume;
  if (!s.musicRoot || !fs.existsSync(s.musicRoot)) {
    const desktopMusic = path.join(app.getPath('desktop'), 'музика');
    s.musicRoot = fs.existsSync(desktopMusic) ? desktopMusic : null;
    s.browseDir = null;
  }
  if (s.browseDir && (!music.isInside(s.musicRoot, s.browseDir) || !fs.existsSync(s.browseDir))) s.browseDir = null;
  return s;
}

let settings, win, tray, dragTimer = null, playerPlaying = false;

function saveSettings() {
  try { fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2)); }
  catch (e) { console.error('settings write failed:', e.message); }
}

// ---------- window geometry ----------
// "base" = the widget itself; an open playlist grows the window up (pill/strip) or right (card/orb)
const PL_UP = 440, PL_SIDE = 350;

function layoutSize(layout) {
  const wa = screen.getPrimaryDisplay().workArea;
  switch (layout) {
    case 'orb': return { width: 380, height: 380 };
    case 'card': return { width: 330, height: 490 };
    case 'strip': return { width: Math.round(wa.width * 0.68), height: 160 };
    default: return { width: 580, height: 160 };
  }
}

function playlistExtra(layout) {
  if (!settings.playlistOpen) return { dx: 0, dy: 0, w: 0, h: 0 };
  return layout === 'pill' || layout === 'strip' ? { dx: 0, dy: -PL_UP, w: 0, h: PL_UP } : { dx: 0, dy: 0, w: PL_SIDE, h: 0 };
}

function defaultPosition(layout, { width, height }) {
  const wa = screen.getPrimaryDisplay().workArea;
  switch (layout) {
    case 'orb': return { x: wa.x + 10, y: wa.y + Math.round(wa.height * 0.27) };
    case 'card': return { x: wa.x + 20, y: wa.y + 80 };
    case 'strip': return { x: wa.x, y: wa.y + wa.height - height };
    default: return { x: wa.x + 26, y: wa.y + wa.height - height - 6 };
  }
}

// a saved position is only reused if the widget would still land on some display
function isOnScreen({ x, y, width, height }) {
  return screen.getAllDisplays().some(({ workArea: w }) =>
    x + width / 2 >= w.x && x + width / 2 <= w.x + w.width && y + height / 2 >= w.y && y + height / 2 <= w.y + w.height);
}

function windowBounds() {
  const size = layoutSize(settings.layout);
  const saved = settings.positions[settings.layout];
  const base = saved && isOnScreen({ ...saved, ...size }) ? saved : defaultPosition(settings.layout, size);
  const e = playlistExtra(settings.layout);
  return { x: base.x + e.dx, y: base.y + e.dy, width: size.width + e.w, height: size.height + e.h };
}

function applyLayout() {
  win.setResizable(true);
  win.setBounds(windowBounds());
  win.setResizable(false);
}

function rememberPosition() {
  const { x, y } = win.getBounds();
  const e = playlistExtra(settings.layout);
  settings.positions[settings.layout] = { x: x - e.dx, y: y - e.dy };
  saveSettings();
}

function applyWindowFlags() {
  win.setAlwaysOnTop(settings.alwaysOnTop, 'floating');
  win.setIgnoreMouseEvents(true, { forward: true }); // renderer turns it off while hovering the widget
}

// ---------- settings updates ----------
function broadcast() {
  if (win && !win.isDestroyed()) win.webContents.send('settings', settings);
  buildTrayMenu();
}

function update(patch) {
  const geometryChanged = ('layout' in patch && patch.layout !== settings.layout) ||
    ('playlistOpen' in patch && patch.playlistOpen !== settings.playlistOpen);
  settings = { ...settings, ...patch };
  if (geometryChanged) applyLayout();
  if ('alwaysOnTop' in patch || 'clickThrough' in patch) applyWindowFlags();
  saveSettings();
  broadcast();
}

// only accept known keys/values from the renderer
function cleanPatch(patch) {
  const clean = {};
  if (!patch || typeof patch !== 'object') return clean;
  if (MODES[patch.mode]) clean.mode = patch.mode;
  if (LAYOUTS[patch.layout]) clean.layout = patch.layout;
  if (THEMES[patch.theme]) clean.theme = patch.theme;
  if (REPEATS[patch.repeat]) clean.repeat = patch.repeat;
  if (typeof patch.shuffle === 'boolean') clean.shuffle = patch.shuffle;
  if (typeof patch.playlistOpen === 'boolean') clean.playlistOpen = patch.playlistOpen;
  if (typeof patch.volume === 'number' && patch.volume >= 0 && patch.volume <= 1) clean.volume = patch.volume;
  if (patch.browseDir === null || music.isInside(settings.musicRoot, patch.browseDir)) clean.browseDir = patch.browseDir;
  return clean;
}

// ---------- media keys: only while our player is actually playing, so Spotify keeps them otherwise ----------
const MEDIA_KEYS = { MediaPlayPause: 'toggle', MediaNextTrack: 'next', MediaPreviousTrack: 'prev' };
function setMediaKeys(on) {
  for (const [key, action] of Object.entries(MEDIA_KEYS)) {
    if (on && !globalShortcut.isRegistered(key)) {
      if (!globalShortcut.register(key, () => win.webContents.send('player-cmd', action))) console.warn('media key busy:', key);
    } else if (!on && globalShortcut.isRegistered(key)) globalShortcut.unregister(key);
  }
}

// ---------- menu ----------
function radioMenu(map, key) {
  return Object.entries(map).map(([id, label]) => ({
    label, type: 'radio', checked: settings[key] === id, click: () => update({ [key]: id }),
  }));
}

const playerCmd = action => () => win.webContents.send('player-cmd', action);

async function chooseMusicRoot() {
  const r = await dialog.showOpenDialog(win, {
    title: 'Папка з музикою', properties: ['openDirectory'], defaultPath: settings.musicRoot || app.getPath('music'),
  });
  if (r.canceled || !r.filePaths[0]) return;
  update({ musicRoot: r.filePaths[0], browseDir: null });
}

function buildMenu() {
  const login = app.getLoginItemSettings({ path: process.execPath, args: [app.getAppPath()] });
  return Menu.buildFromTemplate([
    { label: 'Pixel Visualizer', enabled: false },
    { type: 'separator' },
    {
      label: 'Плеєр', submenu: [
        { label: playerPlaying ? 'Пауза' : 'Грати', click: playerCmd('toggle') },
        { label: 'Наступний', click: playerCmd('next') },
        { label: 'Попередній', click: playerCmd('prev') },
        { type: 'separator' },
        { label: 'Перемішувати', type: 'checkbox', checked: settings.shuffle, click: m => update({ shuffle: m.checked }) },
        { label: 'Повтор', submenu: radioMenu(REPEATS, 'repeat') },
        { type: 'separator' },
        { label: 'Плейлист', type: 'checkbox', checked: settings.playlistOpen, click: m => update({ playlistOpen: m.checked }) },
        { label: 'Папка з музикою…', click: chooseMusicRoot },
      ],
    },
    { label: 'Режим', submenu: radioMenu(MODES, 'mode') },
    { label: 'Вигляд', submenu: radioMenu(LAYOUTS, 'layout') },
    { label: 'Тема', submenu: radioMenu(THEMES, 'theme') },
    { type: 'separator' },
    { label: 'Поверх усіх вікон', type: 'checkbox', checked: settings.alwaysOnTop, click: m => update({ alwaysOnTop: m.checked }) },
    { label: 'Пропускати кліки (не чіпається мишкою)', type: 'checkbox', checked: settings.clickThrough, click: m => update({ clickThrough: m.checked }) },
    {
      label: 'Запуск з Windows', type: 'checkbox', checked: login.openAtLogin,
      click: m => { app.setLoginItemSettings({ openAtLogin: m.checked, path: process.execPath, args: [app.getAppPath()] }); buildTrayMenu(); },
    },
    {
      label: 'Скинути позицію', click: () => {
        delete settings.positions[settings.layout];
        applyLayout(); saveSettings();
      },
    },
    { type: 'separator' },
    { label: win.isVisible() ? 'Сховати' : 'Показати', click: () => { win.isVisible() ? win.hide() : win.showInactive(); buildTrayMenu(); } },
    { label: 'Вийти', click: () => app.quit() },
  ]);
}

function buildTrayMenu() {
  if (tray && !tray.isDestroyed()) tray.setContextMenu(buildMenu());
}

// ---------- window ----------
function createWindow() {
  win = new BrowserWindow({
    ...layoutSize(settings.layout),
    transparent: true, frame: false, resizable: false, skipTaskbar: true,
    hasShadow: false, show: false, backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: true,
      backgroundThrottling: false, // keep animating when the widget is not focused
      autoplayPolicy: 'no-user-gesture-required',
    },
  });
  applyLayout();
  applyWindowFlags();
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.once('ready-to-show', () => win.showInactive());
  win.webContents.on('did-finish-load', () => win.webContents.send('settings', settings));
  win.on('moved', rememberPosition);
}

function setupIpc() {
  ipcMain.on('update', (_, patch) => {
    const clean = cleanPatch(patch);
    if (Object.keys(clean).length) update(clean);
  });
  ipcMain.on('set-ignore', (_, ignore) => {
    if (settings.clickThrough) return;
    win.setIgnoreMouseEvents(!!ignore, { forward: true });
  });
  // drag by polling the cursor: works with DPI scaling and does not depend on renderer coordinates.
  // setBounds with the fixed size, because setPosition on scaled displays (125%)
  // accumulates rounding and makes the window creep and grow while dragging
  ipcMain.on('drag-start', () => {
    clearInterval(dragTimer);
    const start = screen.getCursorScreenPoint();
    const { x: wx, y: wy, width, height } = windowBounds();
    dragTimer = setInterval(() => {
      const p = screen.getCursorScreenPoint();
      win.setBounds({ x: wx + p.x - start.x, y: wy + p.y - start.y, width, height });
    }, 8);
  });
  ipcMain.on('drag-end', () => {
    if (!dragTimer) return;
    clearInterval(dragTimer); dragTimer = null;
    rememberPosition();
  });
  ipcMain.on('menu', () => buildMenu().popup({ window: win }));

  ipcMain.on('player-playing', (_, playing) => {
    playerPlaying = !!playing;
    setMediaKeys(playerPlaying);
    buildTrayMenu();
  });

  // music library; every path must stay inside the chosen root
  const guard = p => { if (!music.isInside(settings.musicRoot, p)) throw new Error('шлях поза папкою з музикою'); return p; };
  ipcMain.handle('music:list', (_, dir) => {
    if (!settings.musicRoot) return { root: null };
    return music.list(settings.musicRoot, guard(dir || settings.musicRoot));
  });
  ipcMain.handle('music:collect', (_, dir) => music.collect(guard(dir)));
  ipcMain.handle('music:meta', (_, file) => music.meta(guard(file)));
  ipcMain.handle('music:durations', (_, files) => music.durations((Array.isArray(files) ? files : []).slice(0, 500).map(guard)));
  ipcMain.handle('music:choose-root', chooseMusicRoot);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => { if (win) win.showInactive(); });

  app.whenReady().then(() => {
    settings = loadSettings();

    // getDisplayMedia in the renderer -> grab the primary screen with WASAPI loopback audio, no picker
    session.defaultSession.setDisplayMediaRequestHandler((_req, callback) => {
      desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } })
        .then(sources => callback({ video: sources[0], audio: 'loopback' }))
        .catch(err => { console.error('capture source failed:', err); callback({}); });
    });

    setupIpc();
    createWindow();

    tray = new Tray(nativeImage.createFromPath(path.join(__dirname, 'icon.png')));
    tray.setToolTip('Pixel Visualizer');
    tray.on('click', () => { win.isVisible() ? win.hide() : win.showInactive(); buildTrayMenu(); });
    buildTrayMenu();

    screen.on('display-metrics-changed', () => applyLayout());
  });

  app.on('will-quit', () => globalShortcut.unregisterAll());
  app.on('window-all-closed', () => app.quit());
}
