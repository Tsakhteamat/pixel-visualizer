//! Skins (docs/skins.md): the built-in one ships inside the app, user skins live in
//! <app data>/skins/<id>/. Only CSS, images and fonts from inside a skin folder are ever served.
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

pub const API_VERSION: u32 = 1;
pub const BUILTIN: &str = "pixel";
const BUILTIN_JSON: &str = include_str!("../../renderer/skins/pixel/skin.json");

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Playlist {
    /// "up" (window grows upwards) or "side" (grows to the right)
    pub grow: String,
    pub size: u32,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Layout {
    pub width: u32,
    pub height: u32,
    /// width as a share of the screen work area (0..1), overrides `width`; for edge-to-edge strips
    #[serde(default, rename = "screenWidth")]
    pub screen_width: Option<f64>,
    #[serde(default)]
    pub playlist: Option<Playlist>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Widget {
    pub layouts: BTreeMap<String, Layout>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Formats {
    pub widget: Widget,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    pub api_version: u32,
    pub id: String,
    pub name: String,
    pub author: String,
    pub version: String,
    pub license: String,
    pub formats: Formats,
    /// filled in by us, not read from the file
    #[serde(default)]
    pub builtin: bool,
    /// where the page loads skin.css from
    #[serde(default)]
    pub css: String,
}

pub fn is_id(s: &str) -> bool {
    !s.is_empty() && s.len() <= 64 && s.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

pub fn parse(json: &str) -> Result<Manifest, String> {
    let m: Manifest = serde_json::from_str(json).map_err(|e| e.to_string())?;
    if m.api_version > API_VERSION {
        return Err(format!("skin needs API v{}, this app knows v{API_VERSION}", m.api_version));
    }
    if !is_id(&m.id) {
        return Err("bad skin id".into());
    }
    if m.license.trim().is_empty() {
        return Err("skin has no license".into());
    }
    if m.formats.widget.layouts.is_empty() || !m.formats.widget.layouts.keys().all(|k| is_id(k)) {
        return Err("skin has no valid widget layouts".into());
    }
    for l in m.formats.widget.layouts.values() {
        if !(40..=4000).contains(&l.width) || !(40..=4000).contains(&l.height) {
            return Err("layout size out of range".into());
        }
    }
    Ok(m)
}

pub fn builtin() -> Manifest {
    let mut m = parse(BUILTIN_JSON).expect("built-in skin.json is valid");
    m.builtin = true;
    m.css = format!("skins/{BUILTIN}/skin.css");
    m
}

pub fn user_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("skins")
}

/// every usable skin: the built-in one first, then valid user skins (broken ones are skipped)
pub fn all(data_dir: &Path) -> Vec<Manifest> {
    let mut out = vec![builtin()];
    let Ok(rd) = std::fs::read_dir(user_dir(data_dir)) else { return out };
    for e in rd.flatten() {
        if !e.file_type().is_ok_and(|t| t.is_dir()) {
            continue;
        }
        let id = e.file_name().to_string_lossy().to_string();
        let Ok(json) = std::fs::read_to_string(e.path().join("skin.json")) else { continue };
        match parse(&json) {
            Ok(mut m) if m.id == id && id != BUILTIN && e.path().join("skin.css").is_file() => {
                m.css = format!("http://skin.localhost/{id}/skin.css");
                out.push(m);
            }
            Ok(_) => eprintln!("skin {id}: folder name must match id and contain skin.css"),
            Err(err) => eprintln!("skin {id}: {err}"),
        }
    }
    out
}

pub fn find(data_dir: &Path, id: &str) -> Manifest {
    all(data_dir).into_iter().find(|m| m.id == id).unwrap_or_else(builtin)
}

/// what the skin:// protocol may serve, and as what
pub fn content_type(path: &Path) -> Option<&'static str> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    Some(match ext.as_str() {
        "css" => "text/css",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        _ => return None,
    })
}

/// maps "/<id>/<file>" to a file inside that skin's folder, or None
pub fn resolve(data_dir: &Path, url_path: &str) -> Option<PathBuf> {
    let rel = url_path.trim_start_matches('/');
    let (id, file) = rel.split_once('/')?;
    if !is_id(id) || file.is_empty() || file.split('/').any(|s| s.is_empty() || s == "." || s == ".." || s.contains('\\') || s.contains(':')) {
        return None;
    }
    let root = user_dir(data_dir).join(id);
    let p = root.join(file.replace('/', "\\"));
    content_type(&p)?;
    // no symlink tricks: the real file must still be inside the skin folder
    let real = p.canonicalize().ok()?;
    let real_root = root.canonicalize().ok()?;
    real.starts_with(&real_root).then_some(real)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builtin_skin_is_valid() {
        let m = builtin();
        assert_eq!(m.id, BUILTIN);
        assert!(m.formats.widget.layouts.contains_key("pill"));
    }

    #[test]
    fn rejects_bad_manifests() {
        let ok = BUILTIN_JSON.to_string();
        assert!(parse(&ok.replace("\"apiVersion\": 1", "\"apiVersion\": 9")).is_err());
        assert!(parse(&ok.replace("\"id\": \"pixel\"", "\"id\": \"../x\"")).is_err());
        assert!(parse(&ok.replace("\"license\": \"MIT\"", "\"license\": \" \"")).is_err());
    }

    #[test]
    fn serves_only_skin_files() {
        let t = tempfile::tempdir().unwrap();
        let dir = user_dir(t.path()).join("neon");
        std::fs::create_dir_all(dir.join("images")).unwrap();
        for f in ["skin.css", "images/a.png", "evil.js", "page.html"] {
            std::fs::write(dir.join(f), b"x").unwrap();
        }
        std::fs::write(t.path().join("secret.css"), b"x").unwrap();
        assert!(resolve(t.path(), "/neon/skin.css").is_some());
        assert!(resolve(t.path(), "/neon/images/a.png").is_some());
        assert!(resolve(t.path(), "/neon/evil.js").is_none());
        assert!(resolve(t.path(), "/neon/page.html").is_none());
        assert!(resolve(t.path(), "/neon/../../secret.css").is_none());
        assert!(resolve(t.path(), "/neon/..\\..\\secret.css").is_none());
        assert!(resolve(t.path(), "/../secret.css").is_none());
        assert!(resolve(t.path(), "/neon/C:/Windows/win.ini").is_none());
    }
}
