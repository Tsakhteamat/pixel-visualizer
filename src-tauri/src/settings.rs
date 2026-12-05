//! What the settings file and the pages may contain. Unknown keys and invalid values are dropped,
//! never "fixed", so a hand-edited or hostile patch cannot put the app in a strange state.
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::BTreeMap;

pub const MODES: [&str; 4] = ["bars", "ring", "wave", "particles"];
pub const THEMES: [&str; 5] = ["wallpaper", "neon", "mono", "acid", "custom"];
pub const REPEATS: [&str; 3] = ["off", "all", "one"];
pub const BAR_WIDTHS: [&str; 3] = ["thin", "normal", "wide"];
pub const FPS: [u64; 3] = [30, 60, 0]; // 0 = as fast as the display refreshes
pub const COLOR_KEYS: [&str; 8] = ["void", "accent", "accent2", "text", "sub", "chip", "peak", "dim"];

/// numeric settings: (name, min, max, default)
pub const RANGES: [(&str, f64, f64, f64); 6] = [
    ("scale", 0.6, 1.5, 1.0),
    ("opacity", 0.3, 1.0, 0.8),
    ("pixel", -1.0, 1.0, 0.0),
    ("sensitivity", 0.5, 2.0, 1.0),
    ("kick", 0.0, 1.5, 1.0),
    ("smoothing", 0.0, 1.0, 0.5),
];

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Pos {
    pub x: i32,
    pub y: i32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub skin: String,
    pub mode: String,
    pub layout: String,
    pub theme: String,
    pub always_on_top: bool,
    pub click_through: bool,
    /// widget position per layout, keyed "skin/layout"
    pub positions: BTreeMap<String, Pos>,
    pub music_root: Option<String>,
    pub browse_dir: Option<String>,
    pub playlist_open: bool,
    pub volume: f64,
    pub shuffle: bool,
    pub repeat: String,
    pub bar_width: String,
    pub fps: u64,
    pub custom_theme: Option<Value>,
    pub scale: f64,
    pub opacity: f64,
    pub pixel: f64,
    pub sensitivity: f64,
    pub kick: f64,
    pub smoothing: f64,
    /// which other player (SMTC app id) the widget follows; empty = whichever plays
    pub media_source: String,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            skin: "pixel".into(),
            mode: "bars".into(),
            layout: "pill".into(),
            theme: "wallpaper".into(),
            always_on_top: true,
            click_through: false,
            positions: BTreeMap::new(),
            music_root: None,
            browse_dir: None,
            playlist_open: false,
            volume: 0.8,
            shuffle: false,
            repeat: "all".into(),
            bar_width: "normal".into(),
            fps: 60,
            custom_theme: None,
            scale: 1.0,
            opacity: 0.8,
            pixel: 0.0,
            sensitivity: 1.0,
            kick: 1.0,
            smoothing: 0.5,
            media_source: String::new(),
        }
    }
}

fn is_hex(v: &Value) -> bool {
    v.as_str().is_some_and(|s| s.len() == 7 && s.starts_with('#') && s[1..].chars().all(|c| c.is_ascii_hexdigit()))
}

/// a full palette of #rrggbb colors and a 5-step ramp; anything extra is dropped
pub fn clean_theme(t: &Value) -> Option<Value> {
    let o = t.as_object()?;
    let mut out = Map::new();
    for k in COLOR_KEYS {
        let c = o.get(k).filter(|v| is_hex(v))?;
        out.insert(k.into(), c.clone());
    }
    let ramp = o.get("ramp")?.as_array()?;
    if ramp.len() != 5 || !ramp.iter().all(is_hex) {
        return None;
    }
    out.insert("ramp".into(), Value::Array(ramp.clone()));
    Some(Value::Object(out))
}

fn is_id(s: &str) -> bool {
    !s.is_empty() && s.len() <= 64 && s.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

/// keeps only known keys with valid values (camelCase, as the pages send them).
/// Paths (musicRoot, browseDir) are not accepted here: they need the music-root check in main.
pub fn clean_patch(patch: &Value) -> Map<String, Value> {
    let mut clean = Map::new();
    let Some(p) = patch.as_object() else { return clean };
    let pick = |key: &str, allowed: &[&str], clean: &mut Map<String, Value>| {
        if let Some(v) = p.get(key).and_then(Value::as_str).filter(|v| allowed.contains(v)) {
            clean.insert(key.into(), Value::from(v));
        }
    };
    pick("mode", &MODES, &mut clean);
    pick("theme", &THEMES, &mut clean);
    pick("repeat", &REPEATS, &mut clean);
    pick("barWidth", &BAR_WIDTHS, &mut clean);
    // skin and layout names come from skin folders; only their shape is checked here
    for key in ["skin", "layout"] {
        if let Some(v) = p.get(key).and_then(Value::as_str).filter(|v| is_id(v)) {
            clean.insert(key.into(), Value::from(v));
        }
    }
    if let Some(v) = p.get("fps").and_then(Value::as_u64).filter(|v| FPS.contains(v)) {
        clean.insert("fps".into(), Value::from(v));
    }
    for key in ["shuffle", "playlistOpen", "alwaysOnTop", "clickThrough"] {
        if let Some(v) = p.get(key).and_then(Value::as_bool) {
            clean.insert(key.into(), Value::from(v));
        }
    }
    if let Some(v) = p.get("volume").and_then(Value::as_f64).filter(|v| (0.0..=1.0).contains(v)) {
        clean.insert("volume".into(), Value::from(v));
    }
    for (key, min, max, _) in RANGES {
        if let Some(v) = p.get(key).and_then(Value::as_f64).filter(|v| (min..=max).contains(v)) {
            clean.insert(key.into(), Value::from(v));
        }
    }
    // an app id from Windows (AUMID or exe path); only its shape can be checked
    if let Some(v) = p.get("mediaSource").and_then(Value::as_str).filter(|v| v.len() <= 260 && !v.chars().any(char::is_control)) {
        clean.insert("mediaSource".into(), Value::from(v));
    }
    match p.get("customTheme") {
        Some(Value::Null) => {
            clean.insert("customTheme".into(), Value::Null);
        }
        Some(t) => {
            if let Some(t) = clean_theme(t) {
                clean.insert("customTheme".into(), t);
            }
        }
        None => {}
    }
    clean
}

/// applies an already cleaned patch
pub fn apply(s: &Settings, clean: &Map<String, Value>) -> Settings {
    let mut v = serde_json::to_value(s).expect("settings serialize");
    let o = v.as_object_mut().unwrap();
    for (k, val) in clean {
        o.insert(k.clone(), val.clone());
    }
    let mut out: Settings = serde_json::from_value(v).unwrap_or_else(|_| s.clone());
    if out.theme == "custom" && out.custom_theme.is_none() {
        out.theme = Settings::default().theme;
    }
    out
}

/// a whole saved file: start from defaults and take what is valid
pub fn normalize(saved: &Value) -> Settings {
    let mut s = apply(&Settings::default(), &clean_patch(saved));
    if let Some(Value::Object(pos)) = saved.get("positions") {
        for (k, p) in pos {
            if let (Some(x), Some(y)) = (p.get("x").and_then(Value::as_i64), p.get("y").and_then(Value::as_i64)) {
                if k.len() <= 130 {
                    s.positions.insert(k.clone(), Pos { x: x as i32, y: y as i32 });
                }
            }
        }
    }
    s.music_root = saved.get("musicRoot").and_then(Value::as_str).map(String::from);
    s.browse_dir = saved.get("browseDir").and_then(Value::as_str).map(String::from);
    s
}

/// the limits the settings page needs to draw its sliders
pub fn ranges_json() -> Value {
    let mut m = Map::new();
    for (k, min, max, _) in RANGES {
        m.insert(k.into(), Value::from(vec![min, max]));
    }
    Value::Object(m)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn palette() -> Value {
        json!({ "void": "#100709", "accent": "#BB33DB", "accent2": "#4F24DF", "text": "#FFFFFF",
                "sub": "#A86394", "chip": "#F2A6FF", "peak": "#F2A6FF", "dim": "#701090",
                "ramp": ["#3029E0", "#4F24DF", "#BB33DB", "#F2A6FF", "#FFFFFF"] })
    }

    #[test]
    fn keeps_valid_settings() {
        let p = clean_patch(&json!({ "scale": 1.2, "opacity": 0.5, "pixel": -1, "fps": 0, "barWidth": "wide",
                                     "alwaysOnTop": false, "skin": "neon-grid", "layout": "orb" }));
        // numeric settings come back as floats, whatever the page sent
        assert_eq!(Value::Object(p), json!({ "scale": 1.2, "opacity": 0.5, "pixel": -1.0, "fps": 0, "barWidth": "wide",
                                             "alwaysOnTop": false, "skin": "neon-grid", "layout": "orb" }));
    }

    #[test]
    fn drops_invalid_and_unknown() {
        let p = clean_patch(&json!({ "scale": 5, "opacity": "0.5", "fps": 45, "barWidth": "huge", "theme": "nope",
                                     "musicRoot": "C:\\", "skin": "../evil", "layout": "Orb Big", "evil": 1 }));
        assert!(p.is_empty(), "{p:?}");
    }

    #[test]
    fn custom_theme_must_be_full_hex_palette() {
        assert_eq!(clean_patch(&json!({ "customTheme": palette() }))["customTheme"], palette());
        assert_eq!(clean_patch(&json!({ "customTheme": null }))["customTheme"], Value::Null);
        let mut bad = palette();
        bad["accent"] = json!("url(x)");
        assert!(clean_patch(&json!({ "customTheme": bad })).is_empty());
        let mut short = palette();
        short["ramp"] = json!(["#000000"]);
        assert!(clean_patch(&json!({ "customTheme": short })).is_empty());
        let mut extra = palette();
        extra["panel"] = json!("rgba(0,0,0,.5)");
        assert!(clean_patch(&json!({ "customTheme": extra }))["customTheme"].get("panel").is_none());
    }

    #[test]
    fn normalize_fills_defaults_and_keeps_positions() {
        let s = normalize(&json!({ "mode": "ring", "positions": { "pixel/orb": { "x": 1, "y": 2 }, "bad": { "x": "a" } },
                                    "musicRoot": "D:\\music" }));
        assert_eq!(s.mode, "ring");
        assert_eq!(s.scale, 1.0);
        assert_eq!(s.fps, 60);
        assert_eq!(s.positions.len(), 1);
        assert_eq!(s.positions["pixel/orb"], Pos { x: 1, y: 2 });
        assert_eq!(s.music_root.as_deref(), Some("D:\\music"));
    }

    #[test]
    fn media_source_is_an_app_id() {
        assert_eq!(clean_patch(&json!({ "mediaSource": "Spotify.exe" }))["mediaSource"], "Spotify.exe");
        assert_eq!(clean_patch(&json!({ "mediaSource": "" }))["mediaSource"], "");
        assert!(clean_patch(&json!({ "mediaSource": "a\nb" })).is_empty());
        assert!(clean_patch(&json!({ "mediaSource": "x".repeat(300) })).is_empty());
    }

    #[test]
    fn custom_theme_needs_a_palette() {
        assert_eq!(normalize(&json!({ "theme": "custom" })).theme, "wallpaper");
        assert_eq!(normalize(&json!({ "theme": "custom", "customTheme": palette() })).theme, "custom");
        assert_eq!(normalize(&Value::Null).theme, "wallpaper");
    }
}
