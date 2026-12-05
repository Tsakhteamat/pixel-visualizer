//! Other players (Spotify, browsers, ...) through the Windows media controls (SMTC): what they play,
//! play/pause/next/prev/seek, and their volume through the Windows mixer.
//! One thread owns all the COM objects; the app talks to it through a channel.
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use serde::Serialize;
use std::path::Path;
use std::sync::mpsc::{Receiver, RecvTimeoutError};
use std::time::Duration;
use windows::core::{Interface, PWSTR};
use windows::Media::Control::{
    GlobalSystemMediaTransportControlsSession as Session, GlobalSystemMediaTransportControlsSessionManager as Manager,
    GlobalSystemMediaTransportControlsSessionMediaProperties as Props,
    GlobalSystemMediaTransportControlsSessionPlaybackStatus as Status,
};
use windows::Storage::Streams::DataReader;
use windows::Win32::Foundation::CloseHandle;
use windows::Win32::Media::Audio::{
    eMultimedia, eRender, IAudioSessionControl2, IAudioSessionManager2, IMMDeviceEnumerator, ISimpleAudioVolume, MMDeviceEnumerator,
};
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_MULTITHREADED};
use windows::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION};

pub enum Cmd {
    Toggle,
    Next,
    Prev,
    /// seconds from the start of the track
    Seek(f64),
    /// 0..1, the player app's own volume in the Windows mixer
    Volume(f64),
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NowPlaying {
    /// the player's app id in Windows (AUMID or exe path)
    pub id: String,
    /// short name for the widget, e.g. SPOTIFY
    pub app: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub playing: bool,
    /// seconds, as of `updated_at`; the page moves it on by itself while playing
    pub position: f64,
    pub duration: f64,
    /// unix ms
    pub updated_at: f64,
    pub can_prev: bool,
    pub can_next: bool,
    pub can_seek: bool,
    /// None when the app has no audio session in the mixer (nothing to turn up or down)
    pub volume: Option<f64>,
    /// data: URL
    pub cover: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct SessionInfo {
    pub id: String,
    pub name: String,
}

const FIREFOX_ID: &str = "308046b0af4a39cb";

/// our own WebView2 audio can show up in SMTC too; the widget must never show or steer itself
fn is_own(id: &str) -> bool {
    let id = id.to_lowercase();
    id.contains("pixel-visualizer") || id.contains("pixelvisualizer")
}

/// short display name from the app id: "SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify" -> SPOTIFY
pub fn friendly_name(id: &str) -> String {
    const KNOWN: [(&str, &str); 15] = [
        ("spotify", "SPOTIFY"),
        (FIREFOX_ID, "FIREFOX"),
        ("firefox", "FIREFOX"),
        ("msedge", "EDGE"),
        ("chrome", "CHROME"),
        ("opera", "OPERA"),
        ("brave", "BRAVE"),
        ("vivaldi", "VIVALDI"),
        ("yandex", "YANDEX"),
        ("deezer", "DEEZER"),
        ("vlc", "VLC"),
        ("zunemusic", "MEDIA PLAYER"),
        ("telegram", "TELEGRAM"),
        ("discord", "DISCORD"),
        ("foobar", "FOOBAR2000"),
    ];
    let low = id.to_lowercase();
    if let Some((_, name)) = KNOWN.iter().find(|(k, _)| low.contains(k)) {
        return name.to_string();
    }
    let tail = id.rsplit(['!', '\\', '/']).next().unwrap_or(id);
    let tail = tail.strip_suffix(".exe").or_else(|| tail.strip_suffix(".EXE")).unwrap_or(tail);
    tail.chars().take(16).collect::<String>().to_uppercase()
}

/// does a process (exe name without extension) belong to the app with this SMTC id?
pub fn matches_app(id: &str, exe: &str) -> bool {
    let (id, exe) = (id.to_lowercase(), exe.to_lowercase());
    if exe.len() < 3 {
        return false;
    }
    if id == FIREFOX_ID {
        return exe == "firefox";
    }
    let tail = id.rsplit(['!', '\\', '/']).next().unwrap_or(&id);
    tail.trim_end_matches(".exe") == exe || id.contains(&exe)
}

/// which session to show: the pinned one if it is open; otherwise one that plays (Windows' current first),
/// then Windows' current one, then any
pub fn pick(sessions: &[(String, bool)], current: Option<&str>, pinned: &str) -> Option<usize> {
    let is_cur = |i: usize| current == Some(sessions[i].0.as_str());
    let all = 0..sessions.len();
    if !pinned.is_empty() {
        if let Some(i) = sessions.iter().position(|(id, _)| id == pinned) {
            return Some(i);
        }
    }
    all.clone()
        .find(|&i| sessions[i].1 && is_cur(i))
        .or_else(|| all.clone().find(|&i| sessions[i].1))
        .or_else(|| all.clone().find(|&i| is_cur(i)))
        .or_else(|| all.clone().next())
}

/// 100 ns ticks since 1601 -> unix ms
fn unix_ms(ticks: i64) -> f64 {
    if ticks <= 0 {
        return 0.0;
    }
    (ticks - 116_444_736_000_000_000) as f64 / 10_000.0
}

/// the picture's real type from its first bytes; anything that is not a known image is dropped
fn image_type(b: &[u8]) -> Option<&'static str> {
    match b {
        [0xFF, 0xD8, ..] => Some("image/jpeg"),
        [0x89, b'P', b'N', b'G', ..] => Some("image/png"),
        [b'G', b'I', b'F', ..] => Some("image/gif"),
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => Some("image/webp"),
        [b'B', b'M', ..] => Some("image/bmp"),
        _ => None,
    }
}

fn read_cover(props: &Props) -> Option<String> {
    let stream = props.Thumbnail().ok()?.OpenReadAsync().ok()?.join().ok()?;
    let size = stream.Size().ok()?;
    if size == 0 || size > 4_000_000 {
        return None;
    }
    let reader = DataReader::CreateDataReader(&stream).ok()?;
    reader.LoadAsync(size as u32).ok()?.join().ok()?;
    let mut buf = vec![0u8; size as usize];
    reader.ReadBytes(&mut buf).ok()?;
    Some(format!("data:{};base64,{}", image_type(&buf)?, B64.encode(&buf)))
}

// ---------- the player app's volume in the Windows mixer ----------
fn process_stem(pid: u32) -> Option<String> {
    if pid == 0 {
        return None;
    }
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buf = [0u16; 1024];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut len);
        let _ = CloseHandle(h);
        ok.ok()?;
        let path = String::from_utf16_lossy(&buf[..len as usize]);
        Path::new(&path).file_stem().map(|s| s.to_string_lossy().to_lowercase())
    }
}

/// every mixer entry of the app (a browser has one per process that makes sound)
fn app_volumes(id: &str) -> Vec<ISimpleAudioVolume> {
    let me = std::process::id();
    let found = || -> windows::core::Result<Vec<ISimpleAudioVolume>> {
        unsafe {
            let en: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
            let dev = en.GetDefaultAudioEndpoint(eRender, eMultimedia)?;
            let mgr: IAudioSessionManager2 = dev.Activate(CLSCTX_ALL, None)?;
            let list = mgr.GetSessionEnumerator()?;
            let mut out = vec![];
            for i in 0..list.GetCount()? {
                let Ok(ctl) = list.GetSession(i) else { continue };
                let Ok(ctl2) = ctl.cast::<IAudioSessionControl2>() else { continue };
                let pid = ctl2.GetProcessId().unwrap_or(0);
                if pid == me || !process_stem(pid).is_some_and(|exe| matches_app(id, &exe)) {
                    continue;
                }
                if let Ok(v) = ctl.cast::<ISimpleAudioVolume>() {
                    out.push(v);
                }
            }
            Ok(out)
        }
    };
    found().unwrap_or_default()
}

fn get_volume(id: &str) -> Option<f64> {
    let v = app_volumes(id).into_iter().next()?;
    unsafe { v.GetMasterVolume().ok().map(|x| (x as f64 * 100.0).round() / 100.0) }
}

fn set_volume(id: &str, level: f64) {
    for v in app_volumes(id) {
        unsafe {
            let _ = v.SetMasterVolume(level.clamp(0.0, 1.0) as f32, std::ptr::null());
        }
    }
}

// ---------- reading a session ----------
fn read(s: &Session, id: &str, cover: &mut (String, Option<String>)) -> windows::core::Result<NowPlaying> {
    let props = s.TryGetMediaPropertiesAsync()?.join()?;
    let info = s.GetPlaybackInfo()?;
    let ctl = info.Controls()?;
    let tl = s.GetTimelineProperties()?;
    let (title, artist) = (props.Title()?.to_string(), props.Artist()?.to_string());
    // the thumbnail is only fetched again when the track changes
    let key = format!("{id}\n{title}\n{artist}");
    if cover.0 != key {
        *cover = (key, read_cover(&props));
    }
    let ticks = |t: windows::Foundation::TimeSpan| t.Duration as f64 / 1e7;
    let start = ticks(tl.StartTime()?);
    Ok(NowPlaying {
        id: id.to_string(),
        app: friendly_name(id),
        title,
        artist,
        album: props.AlbumTitle()?.to_string(),
        playing: info.PlaybackStatus()? == Status::Playing,
        position: (ticks(tl.Position()?) - start).max(0.0),
        duration: (ticks(tl.EndTime()?) - start).max(0.0),
        updated_at: unix_ms(tl.LastUpdatedTime()?.UniversalTime),
        can_prev: ctl.IsPreviousEnabled()?,
        can_next: ctl.IsNextEnabled()?,
        can_seek: ctl.IsPlaybackPositionEnabled()?,
        volume: get_volume(id),
        cover: cover.1.clone(),
    })
}

fn run_cmd(s: &Session, id: &str, cmd: Cmd) -> windows::core::Result<()> {
    match cmd {
        // the bool results only say whether the player accepted the request; nothing to do either way
        Cmd::Toggle => {
            s.TryTogglePlayPauseAsync()?.join()?;
        }
        Cmd::Next => {
            s.TrySkipNextAsync()?.join()?;
        }
        Cmd::Prev => {
            s.TrySkipPreviousAsync()?.join()?;
        }
        Cmd::Seek(sec) => {
            let start = s.GetTimelineProperties()?.StartTime()?.Duration;
            s.TryChangePlaybackPositionAsync(start + (sec.max(0.0) * 1e7) as i64)?.join()?;
        }
        Cmd::Volume(v) => set_volume(id, v),
    }
    Ok(())
}

/// The media thread. `pinned` says which app the user chose in the menu ("" = automatic),
/// `on_sessions` gets the list of open players when it changes, `emit` gets what to show when it changes.
pub fn run(
    rx: Receiver<Cmd>,
    pinned: impl Fn() -> String,
    on_sessions: impl Fn(Vec<SessionInfo>),
    emit: impl Fn(Option<NowPlaying>),
) {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
    }
    let mgr = match Manager::RequestAsync().and_then(|op| op.join()) {
        Ok(m) => m,
        Err(e) => {
            eprintln!("media controls unavailable: {e}");
            return;
        }
    };
    let mut chosen: Option<(Session, String)> = None;
    let mut last_list: Vec<SessionInfo> = vec![];
    let mut last_sent: Option<Option<NowPlaying>> = None;
    let mut cover = (String::new(), None);
    loop {
        match rx.recv_timeout(Duration::from_millis(500)) {
            Ok(cmd) => {
                if let Some((s, id)) = &chosen {
                    if let Err(e) = run_cmd(s, id, cmd) {
                        eprintln!("media command failed: {e}");
                    }
                }
            }
            Err(RecvTimeoutError::Disconnected) => return,
            Err(RecvTimeoutError::Timeout) => {}
        }

        let current = mgr.GetCurrentSession().ok().and_then(|s| s.SourceAppUserModelId().ok()).map(|h| h.to_string());
        let mut open: Vec<(Session, String, bool)> = vec![];
        if let Ok(list) = mgr.GetSessions() {
            for s in list {
                let Ok(id) = s.SourceAppUserModelId().map(|h| h.to_string()) else { continue };
                if id.is_empty() || is_own(&id) {
                    continue;
                }
                let playing = s.GetPlaybackInfo().and_then(|p| p.PlaybackStatus()).is_ok_and(|st| st == Status::Playing);
                open.push((s, id, playing));
            }
        }

        let mut list: Vec<SessionInfo> = vec![];
        for (_, id, _) in &open {
            if !list.iter().any(|x| &x.id == id) {
                list.push(SessionInfo { id: id.clone(), name: friendly_name(id) });
            }
        }
        if list != last_list {
            last_list = list.clone();
            on_sessions(list);
        }

        let brief: Vec<(String, bool)> = open.iter().map(|(_, id, p)| (id.clone(), *p)).collect();
        chosen = pick(&brief, current.as_deref(), &pinned()).map(|i| (open[i].0.clone(), open[i].1.clone()));
        let now = chosen.as_ref().and_then(|(s, id)| read(s, id, &mut cover).ok());
        if last_sent.as_ref() != Some(&now) {
            emit(now.clone());
            last_sent = Some(now);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_from_app_ids() {
        assert_eq!(friendly_name("SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify"), "SPOTIFY");
        assert_eq!(friendly_name("Spotify.exe"), "SPOTIFY");
        assert_eq!(friendly_name("308046B0AF4A39CB"), "FIREFOX");
        assert_eq!(friendly_name("MSEdge"), "EDGE");
        assert_eq!(friendly_name("C:\\Apps\\Tidal\\TIDAL.exe"), "TIDAL");
        assert_eq!(friendly_name("Some.Company_abc!AudioApp"), "AUDIOAPP");
    }

    #[test]
    fn matches_processes_to_apps() {
        assert!(matches_app("Spotify.exe", "spotify"));
        assert!(matches_app("SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify", "Spotify"));
        assert!(matches_app("Chrome", "chrome"));
        assert!(matches_app("308046B0AF4A39CB", "firefox"));
        assert!(!matches_app("308046B0AF4A39CB", "chrome"));
        assert!(!matches_app("Chrome", "msedge"));
        assert!(!matches_app("Spotify.exe", "ab")); // too short to mean anything
    }

    #[test]
    fn picks_pinned_then_playing_then_current() {
        let s = |v: &[(&str, bool)]| v.iter().map(|(a, b)| (a.to_string(), *b)).collect::<Vec<_>>();
        let open = s(&[("chrome", false), ("spotify", true), ("vlc", true)]);
        assert_eq!(pick(&open, Some("chrome"), "chrome"), Some(0), "pinned wins even when paused");
        assert_eq!(pick(&open, Some("chrome"), "gone"), Some(1), "pinned but closed: automatic");
        assert_eq!(pick(&open, Some("vlc"), ""), Some(2), "current and playing beats other playing");
        assert_eq!(pick(&open, Some("chrome"), ""), Some(1), "playing beats current but paused");
        let paused = s(&[("chrome", false), ("spotify", false)]);
        assert_eq!(pick(&paused, Some("spotify"), ""), Some(1));
        assert_eq!(pick(&paused, None, ""), Some(0));
        assert_eq!(pick(&[], None, ""), None);
    }

    #[test]
    fn own_sessions_are_skipped() {
        assert!(is_own("C:\\x\\pixel-visualizer.exe"));
        assert!(is_own("dev.tsakhteamat.pixelvisualizer"));
        assert!(!is_own("Spotify.exe"));
    }

    #[test]
    fn cover_type_comes_from_bytes() {
        assert_eq!(image_type(&[0xFF, 0xD8, 0xFF]), Some("image/jpeg"));
        assert_eq!(image_type(b"\x89PNG\r\n"), Some("image/png"));
        assert_eq!(image_type(b"<svg>"), None);
    }
}
