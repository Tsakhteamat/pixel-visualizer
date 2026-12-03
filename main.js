const { app, BrowserWindow, Tray, Menu, session, desktopCapturer, screen, ipcMain, nativeImage, dialog, globalShortcut } = require('electron');
const path = require('path');
const fs = require('fs');
const music = require('./music');

const schema = require('./settings-schema');
const { MODES, LAYOUTS, THEMES, REPEATS } = schema;

const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');

function loadSettings() {
  let saved = null;
  try { saved = JSON.parse(fs.readFileSync(settingsFile(), 'utf8')); }
  catch (e) { if (e.code !== 'ENOENT') console.error('settings read failed, using defaults:', e.message); }
  // drops unknown values from a hand-edited or older file
  const s = schema.normalize(saved);
  if (!s.musicRoot || !fs.existsSync(s.musicRoot)) {
    const desktopMusic = path.join(app.getPath('desktop'), 'музика');
    s.musicRoot = fs.existsSync(desktopMusic) ? desktopMusic : null;
    s.browseDir = null;
  }
  if (s.browseDir && (!music.isInside(s.musicRoot, s.browseDir) || !fs.existsSync(s.browseDir))) s.browseDir = null;
  return s;
}
let settings, win, settingsWin = null, tray, dragTimer = null, playerPlaying = false;

function saveSettings() {
  try { fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2)); }
  catch (e) { console.error('settings write failed:', e.message); }
}

// ---------- window geometry ----------
// "base" = the widget itself; an open playlist grows the window up (pill/strip) or right (card/orb)
const PL_UP = 440, PL_SIDE = 350;

// sizes are in CSS pixels at 100%; the "scale" setting zooms the page and the window together
function layoutSize(layout) {
  const wa = screen.getPrimaryDisplay().workArea, k = settings.scale;
  switch (layout) {
    case 'orb': return { width: Math.round(380 * k), height: Math.round(380 * k) };
    case 'card': return { width: Math.round(330 * k), height: Math.round(490 * k) };
    // the strip keeps its share of the screen; only its height follows the scale
    case 'strip': return { width: Math.round(wa.width * 0.68), height: Math.round(160 * k) };
    default: return { width: Math.round(580 * k), height: Math.round(160 * k) };
  }
}

function playlistExtra(layout) {
  if (!settings.playlistOpen) return { dx: 0, dy: 0, w: 0, h: 0 };
  const up = Math.round(PL_UP * settings.scale), side = Math.round(PL_SIDE * settings.scale);
  return layout === 'pill' || layout === 'strip' ? { dx: 0, dy: -up, w: 0, h: up } : { dx: 0, dy: 0, w: side, h: 0 };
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
  win.webContents.setZoomFactor(settings.scale);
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
const loginArgs = () => ({ path: process.execPath, args: [app.getAppPath()] });
const openAtLogin = () => app.getLoginItemSettings(loginArgs()).openAtLogin;

// both windows get the same view; openAtLogin lives in Windows, not in the file
function broadcast() {
  const view = { ...settings, openAtLogin: openAtLogin(), defaults: schema.DEFAULTS, ranges: schema.RANGES };
  for (const w of [win, settingsWin]) if (w && !w.isDestroyed()) w.webContents.send('settings', view);
  buildTrayMenu();
}

function update(patch) {
  const geometryChanged = ['layout', 'playlistOpen', 'scale'].some(k => k in patch && patch[k] !== settings[k]);
  settings = { ...settings, ...patch };
  // the custom theme can be removed while it is selected
  if (settings.theme === 'custom' && !settings.customTheme) settings.theme = schema.DEFAULTS.theme;
  if (geometryChanged) applyLayout();
  if ('alwaysOnTop' in patch || 'clickThrough' in patch) applyWindowFlags();
  saveSettings();
  broadcast();
}

function resetPosition() {
  delete settings.positions[settings.layout];
  applyLayout(); saveSettings();
}

// only accept known keys/values from the renderers; paths go through the music root check
function cleanPatch(patch) {
  const clean = schema.cleanPatch(patch);
  if (patch && 'browseDir' in patch && (patch.browseDir === null || music.isInside(settings.musicRoot, patch.browseDir))) clean.browseDir = patch.browseDir;
  if (clean.theme === 'custom' && !(clean.customTheme || settings.customTheme)) delete clean.theme;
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
  const themes = Object.fromEntries(Object.entries(THEMES).filter(([id]) => id !== 'custom' || settings.customTheme));
  return Menu.buildFromTemplate([
    { label: 'Pixel Visualizer', enabled: false },
    { label: 'Налаштування…', click: openSettings },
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
    { label: 'Тема', submenu: radioMenu(themes, 'theme') },
    { type: 'separator' },
    { label: 'Поверх усіх вікон', type: 'checkbox', checked: settings.alwaysOnTop, click: m => update({ alwaysOnTop: m.checked }) },
    { label: 'Пропускати кліки (не чіпається мишкою)', type: 'checkbox', checked: settings.clickThrough, click: m => update({ clickThrough: m.checked }) },
    { label: 'Запуск з Windows', type: 'checkbox', checked: openAtLogin(), click: m => setOpenAtLogin(m.checked) },
    { label: 'Скинути позицію', click: resetPosition },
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
  win.webContents.on('did-finish-load', () => { win.webContents.setZoomFactor(settings.scale); broadcast(); });
  win.on('moved', rememberPosition);
}

function setOpenAtLogin(on) {
  app.setLoginItemSettings({ openAtLogin: on, ...loginArgs() });
  broadcast();
}

// one settings window; opening it again just brings it forward
function openSettings() {
  if (settingsWin && !settingsWin.isDestroyed()) { settingsWin.show(); settingsWin.focus(); return; }
  settingsWin = new BrowserWindow({
    width: 680, height: 500, frame: false, resizable: false, maximizable: false, fullscreenable: false,
    show: false, backgroundColor: '#100709', title: 'Налаштування — Pixel Visualizer',
    icon: path.join(__dirname, 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  // the widget floats on top, so the settings window has to as well or it can end up underneath
  settingsWin.setAlwaysOnTop(true, 'floating');
  settingsWin.loadFile(path.join(__dirname, 'renderer', 'settings.html'));
  settingsWin.webContents.on('did-finish-load', broadcast);
  settingsWin.once('ready-to-show', () => settingsWin.show());
  settingsWin.on('closed', () => { settingsWin = null; });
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
  ipcMain.on('open-settings', openSettings);
  ipcMain.on('close-settings', () => settingsWin?.close());
  ipcMain.on('reset-position', resetPosition);
  ipcMain.on('set-login', (_, on) => setOpenAtLogin(!!on));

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
