//! Pixel Visualizer — Tauri backend: settings, windows, tray, click-through, skins, music library,
//! system audio and media keys. The pages talk to it through renderer/bridge.js.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod audio;
mod media;
mod music;
mod settings;
mod skins;

use serde_json::{json, Value};
use settings::Settings;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::menu::{CheckMenuItem, IsMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder, Wry};
use tauri_plugin_autostart::ManagerExt as _;
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Shortcut, ShortcutState};

struct Shared {
    settings: Mutex<Settings>,
    skin: Mutex<skins::Manifest>,
    file: PathBuf,
    data_dir: PathBuf,
    /// regions of the widget that take the mouse, in CSS px relative to the window (x, y, w, h)
    hit: Mutex<Vec<[f64; 4]>>,
    playing: AtomicBool,
    dirty: AtomicBool,
    /// why system audio could not be captured, shown on the widget
    audio_error: Mutex<Option<String>>,
    /// other players (SMTC): commands go to the media thread, which reports back what is open and playing
    media_tx: Mutex<std::sync::mpsc::Sender<media::Cmd>>,
    media_sessions: Mutex<Vec<media::SessionInfo>>,
    media_now: Mutex<Option<media::NowPlaying>>,
}

type St<'a> = State<'a, Arc<Shared>>;

/// Tauri's default WebView2 flags plus autoplay: media keys start the player without a click.
/// Every window must get the same flags, they share one WebView2 environment.
const BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --autoplay-policy=no-user-gesture-required";

// ---------- settings file ----------
fn load_settings(app: &AppHandle, file: &Path) -> Settings {
    let read = |p: &Path| std::fs::read_to_string(p).ok().and_then(|t| serde_json::from_str::<Value>(t.trim_start_matches('\u{feff}')).ok());
    let mut s = match read(file) {
        Some(v) => settings::normalize(&v),
        None => {
            // first run after the Electron version: take its settings, positions were per layout
            let old = std::env::var("APPDATA").map(|a| PathBuf::from(a).join("pixel-visualizer").join("settings.json"));
            match old.ok().and_then(|p| read(&p)) {
                Some(mut v) => {
                    if let Some(Value::Object(pos)) = v.get("positions").cloned() {
                        v["positions"] = Value::Object(pos.into_iter().map(|(k, p)| (format!("pixel/{k}"), p)).collect());
                    }
                    settings::normalize(&v)
                }
                None => Settings::default(),
            }
        }
    };
    if !s.music_root.as_deref().is_some_and(|r| Path::new(r).is_dir()) {
        let desktop_music = app.path().desktop_dir().map(|d| d.join("музика")).ok().filter(|d| d.is_dir());
        s.music_root = desktop_music.map(|d| d.to_string_lossy().into());
        s.browse_dir = None;
    }
    if let (Some(root), Some(b)) = (&s.music_root, &s.browse_dir) {
        if !music::is_inside(Path::new(root), Path::new(b)) || !Path::new(b).is_dir() {
            s.browse_dir = None;
        }
    }
    s
}

fn save_now(sh: &Shared) {
    let text = serde_json::to_string_pretty(&*sh.settings.lock().unwrap()).unwrap();
    let tmp = sh.file.with_extension("json.tmp");
    // write + rename, so a crash mid-write never leaves a broken settings file
    if let Err(e) = std::fs::create_dir_all(&sh.data_dir).and_then(|_| std::fs::write(&tmp, text)).and_then(|_| std::fs::rename(&tmp, &sh.file)) {
        eprintln!("settings write failed: {e}");
    }
}

// ---------- widget geometry (logical px; layout sizes are at 100 % and get the scale) ----------
fn layout<'a>(skin: &'a skins::Manifest, s: &Settings) -> (&'a str, &'a skins::Layout) {
    let ls = &skin.formats.widget.layouts;
    ls.get_key_value(s.layout.as_str()).or_else(|| ls.iter().next()).map(|(k, v)| (k.as_str(), v)).unwrap()
}

fn work_area(app: &AppHandle) -> (f64, f64, f64, f64) {
    app.primary_monitor()
        .ok()
        .flatten()
        .map(|m| {
            let (a, k) = (m.work_area(), m.scale_factor());
            (a.position.x as f64 / k, a.position.y as f64 / k, a.size.width as f64 / k, a.size.height as f64 / k)
        })
        .unwrap_or((0.0, 0.0, 1920.0, 1040.0))
}

struct Bounds {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    /// offset of the widget itself inside the window (the playlist can grow it up)
    dy: f64,
}

fn bounds(app: &AppHandle, s: &Settings, skin: &skins::Manifest) -> Bounds {
    let (name, l) = layout(skin, s);
    let (ax, ay, aw, ah) = work_area(app);
    let w = l.screen_width.map(|f| (aw * f).round()).unwrap_or((l.width as f64 * s.scale).round());
    let h = (l.height as f64 * s.scale).round();
    let key = format!("{}/{}", skin.id, name);
    let fallback = match name {
        "orb" => (ax + 10.0, ay + (ah * 0.27).round()),
        "card" => (ax + 20.0, ay + 80.0),
        "strip" => (ax, ay + ah - h),
        _ => (ax + 26.0, ay + ah - h - 6.0),
    };
    // a saved position is only reused if the widget would still land on the screen
    let (bx, by) = s
        .positions
        .get(&key)
        .map(|p| (p.x as f64, p.y as f64))
        .filter(|(x, y)| x + w / 2.0 >= ax && x + w / 2.0 <= ax + aw && y + h / 2.0 >= ay && y + h / 2.0 <= ay + ah)
        .unwrap_or(fallback);
    let (mut out, grow) = (Bounds { x: bx, y: by, w, h, dy: 0.0 }, l.playlist.as_ref().filter(|_| s.playlist_open));
    if let Some(p) = grow {
        let size = (p.size as f64 * s.scale).round();
        if p.grow == "up" {
            out.y -= size;
            out.h += size;
            out.dy = size;
        } else {
            out.w += size;
        }
    }
    out
}

fn widget(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window("widget")
}

fn apply_layout(app: &AppHandle) {
    let sh = app.state::<Arc<Shared>>();
    let (s, skin) = (sh.settings.lock().unwrap().clone(), sh.skin.lock().unwrap().clone());
    let Some(w) = widget(app) else { return };
    let b = bounds(app, &s, &skin);
    let _ = w.set_zoom(s.scale);
    let _ = w.set_size(LogicalSize::new(b.w, b.h));
    let _ = w.set_position(LogicalPosition::new(b.x, b.y));
}

fn remember_position(app: &AppHandle) {
    let sh = app.state::<Arc<Shared>>();
    let Some(w) = widget(app) else { return };
    let (Ok(p), Ok(k)) = (w.outer_position(), w.scale_factor()) else { return };
    let mut s = sh.settings.lock().unwrap();
    let skin = sh.skin.lock().unwrap();
    let b = bounds(app, &s, &skin);
    let (name, _) = layout(&skin, &s);
    let key = format!("{}/{}", skin.id, name);
    let pos = settings::Pos { x: (p.x as f64 / k).round() as i32, y: (p.y as f64 / k + b.dy).round() as i32 };
    if s.positions.get(&key) != Some(&pos) {
        s.positions.insert(key, pos);
        sh.dirty.store(true, Ordering::Relaxed);
    }
}

fn apply_flags(app: &AppHandle) {
    let top = app.state::<Arc<Shared>>().settings.lock().unwrap().always_on_top;
    if let Some(w) = widget(app) {
        let _ = w.set_always_on_top(top);
    }
}

// ---------- settings updates ----------
fn view(app: &AppHandle) -> Value {
    let sh = app.state::<Arc<Shared>>();
    let mut v = serde_json::to_value(&*sh.settings.lock().unwrap()).unwrap();
    v["openAtLogin"] = json!(app.autolaunch().is_enabled().unwrap_or(false));
    v["defaults"] = serde_json::to_value(Settings::default()).unwrap();
    v["ranges"] = settings::ranges_json();
    v["skinInfo"] = serde_json::to_value(&*sh.skin.lock().unwrap()).unwrap();
    v["audioError"] = json!(*sh.audio_error.lock().unwrap());
    v["skins"] = json!(skins::all(&sh.data_dir).iter().map(|m| json!({ "id": m.id, "name": m.name, "author": m.author })).collect::<Vec<_>>());
    v
}

fn broadcast(app: &AppHandle) {
    let _ = app.emit("settings", view(app));
    rebuild_tray(app);
}

fn update(app: &AppHandle, clean: serde_json::Map<String, Value>) {
    if clean.is_empty() {
        return;
    }
    let sh = app.state::<Arc<Shared>>();
    let geometry;
    {
        let mut s = sh.settings.lock().unwrap();
        let before = s.clone();
        *s = settings::apply(&s, &clean);
        if s.skin != before.skin {
            *sh.skin.lock().unwrap() = skins::find(&sh.data_dir, &s.skin);
            s.skin = sh.skin.lock().unwrap().id.clone();
        }
        // a layout name only means something inside the current skin
        let skin = sh.skin.lock().unwrap();
        let (name, _) = layout(&skin, &s);
        s.layout = name.to_string();
        geometry = s.layout != before.layout || s.playlist_open != before.playlist_open || s.scale != before.scale || s.skin != before.skin;
    }
    if geometry {
        apply_layout(app);
    }
    if clean.contains_key("alwaysOnTop") {
        apply_flags(app);
    }
    sh.dirty.store(true, Ordering::Relaxed);
    broadcast(app);
}

fn set_music_root(app: &AppHandle, root: PathBuf) {
    let _ = app.asset_protocol_scope().allow_directory(&root, true);
    let sh = app.state::<Arc<Shared>>();
    {
        let mut s = sh.settings.lock().unwrap();
        s.music_root = Some(root.to_string_lossy().into());
        s.browse_dir = None;
    }
    sh.dirty.store(true, Ordering::Relaxed);
    broadcast(app);
}

fn player_cmd(app: &AppHandle, action: &str) {
    let _ = app.emit_to("widget", "player-cmd", action);
}

fn set_media_keys(app: &AppHandle, on: bool) {
    for code in [Code::MediaPlayPause, Code::MediaTrackNext, Code::MediaTrackPrevious] {
        let sc = Shortcut::new(None, code);
        let gs = app.global_shortcut();
        if on && !gs.is_registered(sc) {
            if let Err(e) = gs.register(sc) {
                eprintln!("media key busy: {e}");
            }
        } else if !on && gs.is_registered(sc) {
            let _ = gs.unregister(sc);
        }
    }
}

fn open_settings(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("settings") {
        let _ = w.show();
        let _ = w.set_focus();
        return;
    }
    // Building a webview from the main thread (sync commands, menu handlers) hangs on Windows and
    // leaves the window blank white (wry#583), so build it from the async runtime instead.
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let built = WebviewWindowBuilder::new(&app, "settings", WebviewUrl::App("settings.html".into()))
            .title("Налаштування — Pixel Visualizer")
            .additional_browser_args(BROWSER_ARGS)
            .inner_size(680.0, 500.0)
            // can be stretched from the edges, but not made smaller than the layout needs
            .min_inner_size(680.0, 500.0)
            .decorations(false)
            .resizable(true)
            .maximizable(false)
            .center()
            .build();
        if let Err(e) = built {
            eprintln!("settings window failed: {e}");
        }
    });
}

fn reset_position(app: &AppHandle) {
    let sh = app.state::<Arc<Shared>>();
    {
        let mut s = sh.settings.lock().unwrap();
        let skin = sh.skin.lock().unwrap();
        let key = format!("{}/{}", skin.id, layout(&skin, &s).0);
        s.positions.remove(&key);
    }
    apply_layout(app);
    sh.dirty.store(true, Ordering::Relaxed);
}

fn set_login(app: &AppHandle, on: bool) {
    let al = app.autolaunch();
    let r = if on { al.enable() } else { al.disable() };
    if let Err(e) = r {
        eprintln!("autostart: {e}");
    }
    broadcast(app);
}

fn choose_root(app: &AppHandle) {
    let start = app.state::<Arc<Shared>>().settings.lock().unwrap().music_root.clone();
    let mut d = app.dialog().file().set_title("Папка з музикою");
    if let Some(s) = start {
        d = d.set_directory(s);
    }
    let handle = app.clone();
    d.pick_folder(move |p| {
        if let Some(p) = p.and_then(|p| p.into_path().ok()) {
            set_music_root(&handle, p);
        }
    });
}

// ---------- menu (tray and right click share it) ----------
const MODE_NAMES: [(&str, &str); 4] = [("bars", "Бари"), ("ring", "Коло"), ("wave", "Хвиля"), ("particles", "Частинки")];
const THEME_NAMES: [(&str, &str); 5] = [("wallpaper", "Обої"), ("neon", "Neon"), ("mono", "Mono"), ("acid", "Acid"), ("custom", "Своя")];
const REPEAT_NAMES: [(&str, &str); 3] = [("off", "Без повтору"), ("all", "Повтор папки"), ("one", "Повтор треку")];

fn build_menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let sh = app.state::<Arc<Shared>>();
    let s = sh.settings.lock().unwrap().clone();
    let skin = sh.skin.lock().unwrap().clone();
    let playing = sh.playing.load(Ordering::Relaxed);
    let item = |id: &str, text: &str| MenuItem::with_id(app, id, text, true, None::<&str>);
    let check = |id: &str, text: &str, on: bool| CheckMenuItem::with_id(app, id, text, true, on, None::<&str>);
    let radio = |prefix: &str, list: &[(String, String)], cur: &str| -> tauri::Result<Vec<CheckMenuItem<Wry>>> {
        list.iter().map(|(id, t)| check(&format!("{prefix}:{id}"), t, id == cur)).collect()
    };
    let owned = |l: &[(&str, &str)]| l.iter().map(|(a, b)| (a.to_string(), b.to_string())).collect::<Vec<_>>();
    let sub = |text: &str, items: &[CheckMenuItem<Wry>]| {
        let refs: Vec<&dyn IsMenuItem<Wry>> = items.iter().map(|i| i as &dyn IsMenuItem<Wry>).collect();
        Submenu::with_items(app, text, true, &refs)
    };
    let sep = || PredefinedMenuItem::separator(app);

    let repeat = radio("repeat", &owned(&REPEAT_NAMES), &s.repeat)?;
    let player = Submenu::with_items(
        app,
        "Плеєр",
        true,
        &[
            &item("p:toggle", if playing { "Пауза" } else { "Грати" })?,
            &item("p:next", "Наступний")?,
            &item("p:prev", "Попередній")?,
            &sep()?,
            &check("p:shuffle", "Перемішувати", s.shuffle)?,
            &sub("Повтор", &repeat)?,
            &sep()?,
            &check("p:playlist", "Плейлист", s.playlist_open)?,
            &item("p:folder", "Папка з музикою…")?,
        ],
    )?;
    let themes: Vec<_> = THEME_NAMES.iter().filter(|(id, _)| *id != "custom" || s.custom_theme.is_some()).copied().collect();
    let layouts: Vec<(String, String)> = skin.formats.widget.layouts.keys().map(|k| (k.clone(), k.to_uppercase())).collect();
    let skin_list: Vec<(String, String)> = skins::all(&sh.data_dir).into_iter().map(|m| (m.id, m.name)).collect();
    // other players: "auto" follows whichever plays; a pinned app stays listed while it is closed
    let mut sources = vec![("auto".to_string(), "Авто (те, що грає)".to_string())];
    sources.extend(sh.media_sessions.lock().unwrap().iter().map(|x| (x.id.clone(), x.name.clone())));
    if !s.media_source.is_empty() && !sources.iter().any(|(id, _)| *id == s.media_source) {
        sources.push((s.media_source.clone(), format!("{} (закрито)", media::friendly_name(&s.media_source))));
    }
    let source_cur = if s.media_source.is_empty() { "auto" } else { s.media_source.as_str() };
    let visible = widget(app).and_then(|w| w.is_visible().ok()).unwrap_or(true);
    Menu::with_items(
        app,
        &[
            &MenuItem::new(app, "Pixel Visualizer", false, None::<&str>)?,
            &item("settings", "Налаштування…")?,
            &sep()?,
            &player,
            &sub("Джерело", &radio("src", &sources, source_cur)?)?,
            &sub("Режим", &radio("mode", &owned(&MODE_NAMES), &s.mode)?)?,
            &sub("Вигляд", &radio("layout", &layouts, &s.layout)?)?,
            &sub("Тема", &radio("theme", &owned(&themes), &s.theme)?)?,
            &sub("Скін", &radio("skin", &skin_list, &s.skin)?)?,
            &sep()?,
            &check("top", "Поверх усіх вікон", s.always_on_top)?,
            &check("through", "Пропускати кліки (не чіпається мишкою)", s.click_through)?,
            &check("login", "Запуск з Windows", app.autolaunch().is_enabled().unwrap_or(false))?,
            &item("reset", "Скинути позицію")?,
            &sep()?,
            &item("show", if visible { "Сховати" } else { "Показати" })?,
            &item("quit", "Вийти")?,
        ],
    )
}

fn rebuild_tray(app: &AppHandle) {
    if let (Some(tray), Ok(menu)) = (app.tray_by_id("main"), build_menu(app)) {
        let _ = tray.set_menu(Some(menu));
    }
}

fn toggle_visible(app: &AppHandle) {
    if let Some(w) = widget(app) {
        if w.is_visible().unwrap_or(true) {
            let _ = w.hide();
        } else {
            let _ = w.show();
        }
    }
    rebuild_tray(app);
}

fn on_menu(app: &AppHandle, id: &str) {
    let s = app.state::<Arc<Shared>>().settings.lock().unwrap().clone();
    let patch = |v: Value| update(app, settings::clean_patch(&v));
    match id.split_once(':') {
        Some(("p", "shuffle")) => patch(json!({ "shuffle": !s.shuffle })),
        Some(("p", "playlist")) => patch(json!({ "playlistOpen": !s.playlist_open })),
        Some(("p", "folder")) => choose_root(app),
        Some(("p", action)) => player_cmd(app, action),
        Some(("repeat", v)) => patch(json!({ "repeat": v })),
        Some(("src", v)) => patch(json!({ "mediaSource": if v == "auto" { "" } else { v } })),
        Some((key @ ("mode" | "layout" | "theme" | "skin"), v)) => patch(json!({ key: v })),
        _ => match id {
            "settings" => open_settings(app),
            "top" => patch(json!({ "alwaysOnTop": !s.always_on_top })),
            "through" => patch(json!({ "clickThrough": !s.click_through })),
            "login" => set_login(app, !app.autolaunch().is_enabled().unwrap_or(false)),
            "reset" => reset_position(app),
            "show" => toggle_visible(app),
            "quit" => app.exit(0),
            _ => {}
        },
    }
}

// ---------- click-through: the window ignores the mouse except over the widget's own parts ----------
fn hover_loop(app: AppHandle) {
    let mut hovering: Option<bool> = None;
    loop {
        std::thread::sleep(Duration::from_millis(33));
        let Some(w) = widget(&app) else { continue };
        let sh = app.state::<Arc<Shared>>();
        let (through, zoom) = {
            let s = sh.settings.lock().unwrap();
            (s.click_through, s.scale)
        };
        let (Ok(pos), Ok(k), Ok(cur)) = (w.outer_position(), w.scale_factor(), app.cursor_position()) else { continue };
        let (x, y) = ((cur.x - pos.x as f64) / (k * zoom), (cur.y - pos.y as f64) / (k * zoom));
        let over = !through && sh.hit.lock().unwrap().iter().any(|r| x >= r[0] && x <= r[0] + r[2] && y >= r[1] && y <= r[1] + r[3]);
        if hovering != Some(over) {
            let _ = w.set_ignore_cursor_events(!over);
            let _ = app.emit_to("widget", "hover", over);
            hovering = Some(over);
        }
    }
}

/// settings are written at most twice a second, so dragging does not hammer the disk
fn saver_loop(app: AppHandle) {
    loop {
        std::thread::sleep(Duration::from_millis(500));
        let sh = app.state::<Arc<Shared>>();
        if sh.dirty.swap(false, Ordering::Relaxed) {
            save_now(&sh);
        }
    }
}

// ---------- commands for the pages ----------
fn guard(sh: &Shared, p: &str) -> Result<PathBuf, String> {
    let root = sh.settings.lock().unwrap().music_root.clone().ok_or("папку з музикою не вибрано")?;
    if music::is_inside(Path::new(&root), Path::new(p)) {
        Ok(PathBuf::from(p))
    } else {
        Err("шлях поза папкою з музикою".into())
    }
}

#[tauri::command]
fn get_view(app: AppHandle) -> Value {
    view(&app)
}

#[tauri::command]
fn update_settings(app: AppHandle, sh: St, patch: Value) {
    let mut clean = settings::clean_patch(&patch);
    // browseDir is a path: only accepted inside the music root
    match patch.get("browseDir") {
        Some(Value::Null) => {
            clean.insert("browseDir".into(), Value::Null);
        }
        Some(Value::String(d)) if guard(&sh, d).is_ok() => {
            clean.insert("browseDir".into(), Value::from(d.as_str()));
        }
        _ => {}
    }
    update(&app, clean);
}

#[tauri::command]
fn ready(app: AppHandle) {
    // zoom again: WebView2 may drop it when the page loads
    apply_layout(&app);
    if let Some(w) = widget(&app) {
        let _ = w.show();
    }
}

#[tauri::command]
fn set_hit_rects(sh: St, rects: Vec<[f64; 4]>) {
    *sh.hit.lock().unwrap() = rects.into_iter().take(32).collect();
}

#[tauri::command]
fn player_playing(app: AppHandle, sh: St, playing: bool) {
    sh.playing.store(playing, Ordering::Relaxed);
    set_media_keys(&app, playing);
    rebuild_tray(&app);
}

#[tauri::command]
fn show_menu(app: AppHandle) {
    if let (Some(w), Ok(menu)) = (widget(&app), build_menu(&app)) {
        let _ = w.popup_menu(&menu);
    }
}

#[tauri::command]
fn open_settings_cmd(app: AppHandle) {
    open_settings(&app);
}

#[tauri::command]
fn close_settings(app: AppHandle) {
    if let Some(w) = app.get_webview_window("settings") {
        let _ = w.close();
    }
}

#[tauri::command]
fn reset_position_cmd(app: AppHandle) {
    reset_position(&app);
}

#[tauri::command]
fn set_login_cmd(app: AppHandle, on: bool) {
    set_login(&app, on);
}

#[tauri::command]
fn choose_root_cmd(app: AppHandle) {
    choose_root(&app);
}

/// what another player plays right now (the page asks once at start, then follows "media" events)
#[tauri::command]
fn media_now(sh: St) -> Option<media::NowPlaying> {
    sh.media_now.lock().unwrap().clone()
}

#[tauri::command]
fn media_cmd(sh: St, action: String, value: Option<f64>) -> Result<(), String> {
    let num = || value.filter(|v| v.is_finite()).ok_or("value needed");
    let cmd = match action.as_str() {
        "toggle" => media::Cmd::Toggle,
        "next" => media::Cmd::Next,
        "prev" => media::Cmd::Prev,
        "seek" => media::Cmd::Seek(num()?),
        "volume" => media::Cmd::Volume(num()?),
        _ => return Err("unknown action".into()),
    };
    sh.media_tx.lock().unwrap().send(cmd).map_err(|_| "media controls unavailable".into())
}

#[tauri::command]
async fn music_list(sh: St<'_>, dir: Option<String>) -> Result<Value, String> {
    let Some(root) = sh.settings.lock().unwrap().music_root.clone() else { return Ok(json!({ "root": null })) };
    let dir = guard(&sh, dir.as_deref().unwrap_or(&root))?;
    Ok(serde_json::to_value(music::list(Path::new(&root), &dir)).unwrap())
}

#[tauri::command]
async fn music_collect(sh: St<'_>, dir: String) -> Result<Vec<music::Track>, String> {
    Ok(music::collect(&guard(&sh, &dir)?))
}

#[tauri::command]
async fn music_meta(sh: St<'_>, file: String) -> Result<music::Meta, String> {
    music::meta(&guard(&sh, &file)?)
}

#[tauri::command]
async fn music_durations(sh: St<'_>, files: Vec<String>) -> Result<Vec<Option<f64>>, String> {
    files.iter().take(500).map(|f| guard(&sh, f).map(|p| music::duration(&p))).collect()
}

// ---------- skin:// — files of user skins only ----------
fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let Some(v) = s.get(i + 1..i + 3).and_then(|h| u8::from_str_radix(h, 16).ok()) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into()
}

fn skin_response(app: &AppHandle, path: &str) -> tauri::http::Response<Vec<u8>> {
    let data_dir = app.state::<Arc<Shared>>().data_dir.clone();
    let found = skins::resolve(&data_dir, &percent_decode(path)).and_then(|p| Some((skins::content_type(&p)?, std::fs::read(&p).ok()?)));
    let builder = tauri::http::Response::builder().header("X-Content-Type-Options", "nosniff");
    match found {
        Some((ct, bytes)) => builder.header("Content-Type", ct).body(bytes),
        None => builder.status(404).body(Vec::new()),
    }
    .unwrap()
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(w) = widget(app) {
                let _ = w.show();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, None))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, sc, ev| {
                    if ev.state() != ShortcutState::Pressed {
                        return;
                    }
                    let action = match sc.key {
                        Code::MediaPlayPause => "toggle",
                        Code::MediaTrackNext => "next",
                        Code::MediaTrackPrevious => "prev",
                        _ => return,
                    };
                    player_cmd(app, action);
                })
                .build(),
        )
        .register_uri_scheme_protocol("skin", |ctx, req| skin_response(ctx.app_handle(), req.uri().path()))
        .invoke_handler(tauri::generate_handler![
            get_view, update_settings, ready, set_hit_rects, player_playing, show_menu, open_settings_cmd, close_settings,
            reset_position_cmd, set_login_cmd, choose_root_cmd, music_list, music_collect, music_meta, music_durations,
            media_now, media_cmd
        ])
        .on_menu_event(|app, ev| on_menu(app, ev.id().as_ref()))
        .setup(|app| {
            let handle = app.handle().clone();
            let data_dir = app.path().app_data_dir()?;
            let file = data_dir.join("settings.json");
            let s = load_settings(&handle, &file);
            let skin = skins::find(&data_dir, &s.skin);
            if let Some(root) = &s.music_root {
                let _ = app.asset_protocol_scope().allow_directory(root, true);
            }
            let (media_tx, media_rx) = std::sync::mpsc::channel();
            app.manage(Arc::new(Shared {
                settings: Mutex::new(Settings { skin: skin.id.clone(), ..s }),
                skin: Mutex::new(skin),
                file,
                data_dir,
                hit: Mutex::new(vec![]),
                playing: AtomicBool::new(false),
                dirty: AtomicBool::new(true),
                audio_error: Mutex::new(None),
                media_tx: Mutex::new(media_tx),
                media_sessions: Mutex::new(vec![]),
                media_now: Mutex::new(None),
            }));

            let win = WebviewWindowBuilder::new(app, "widget", WebviewUrl::App("index.html".into()))
                .title("Pixel Visualizer")
                .additional_browser_args(BROWSER_ARGS)
                .transparent(true)
                .decorations(false)
                .shadow(false)
                .resizable(false)
                .skip_taskbar(true)
                .always_on_top(true)
                .visible(false)
                .build()?;
            apply_layout(&handle);
            apply_flags(&handle);
            let h = handle.clone();
            win.on_window_event(move |e| {
                if let tauri::WindowEvent::Moved(_) = e {
                    remember_position(&h);
                }
            });

            TrayIconBuilder::with_id("main")
                .icon(app.default_window_icon().cloned().ok_or("no icon")?)
                .tooltip("Pixel Visualizer")
                .menu(&build_menu(&handle)?)
                .show_menu_on_left_click(false)
                .on_tray_icon_event(|tray, ev| {
                    if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = ev {
                        toggle_visible(tray.app_handle());
                    }
                })
                .build(app)?;

            // system audio: the stream is not Send, so it lives (leaked) for the whole app lifetime
            let buf = Arc::new(Mutex::new(Vec::with_capacity(8192)));
            match audio::start_capture(buf.clone()) {
                Ok((stream, rate)) => {
                    Box::leak(Box::new(stream));
                    let h = handle.clone();
                    std::thread::spawn(move || audio::analysis_loop(h, buf, rate));
                }
                Err(e) => {
                    eprintln!("loopback failed: {e}");
                    *handle.state::<Arc<Shared>>().audio_error.lock().unwrap() = Some(e);
                }
            }
            let h = handle.clone();
            std::thread::spawn(move || {
                let state = || h.state::<Arc<Shared>>();
                media::run(
                    media_rx,
                    || state().settings.lock().unwrap().media_source.clone(),
                    |list| {
                        *state().media_sessions.lock().unwrap() = list;
                        rebuild_tray(&h);
                    },
                    |now| {
                        *state().media_now.lock().unwrap() = now.clone();
                        let _ = h.emit_to("widget", "media", now);
                    },
                )
            });
            let h = handle.clone();
            std::thread::spawn(move || hover_loop(h));
            std::thread::spawn(move || saver_loop(handle));
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running the app");
}
