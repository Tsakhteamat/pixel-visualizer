//! Music folder access: listing, recursive track collection, tags and covers.
//! Every path that comes from a page is checked to be inside the chosen music root.
use base64::Engine;
use serde::Serialize;
use std::cmp::Ordering;
use std::collections::HashMap;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;

// wav is left out on purpose: in this library it means FL Studio samples and renders, not tracks
const AUDIO_EXT: [&str; 6] = ["mp3", "flac", "ogg", "opus", "m4a", "aac"];

pub fn is_audio(p: &Path) -> bool {
    p.extension().and_then(|e| e.to_str()).is_some_and(|e| AUDIO_EXT.contains(&e.to_ascii_lowercase().as_str()))
}

/// lexical check (no filesystem access): `p` is `root` or below it, with `..` resolved
pub fn is_inside(root: &Path, p: &Path) -> bool {
    let norm = |x: &Path| -> Option<PathBuf> {
        let mut out = PathBuf::new();
        for c in x.components() {
            match c {
                Component::ParentDir => {
                    if !out.pop() {
                        return None;
                    }
                }
                Component::CurDir => {}
                other => out.push(other),
            }
        }
        Some(out)
    };
    let (Some(r), Some(p)) = (norm(root), norm(p)) else { return false };
    if !r.is_absolute() || !p.is_absolute() {
        return false;
    }
    // Windows paths are case-insensitive
    let lower = |x: &Path| x.to_string_lossy().to_lowercase();
    let (r, p) = (lower(&r), lower(&p));
    p == r || p.starts_with(&(r.trim_end_matches('\\').to_string() + "\\"))
}

/// natural order like the folder browser: "2 x" before "10 x", case-insensitive
pub fn natural_cmp(a: &str, b: &str) -> Ordering {
    let (mut a, mut b) = (a.chars().peekable(), b.chars().peekable());
    loop {
        match (a.peek(), b.peek()) {
            (None, None) => return Ordering::Equal,
            (None, _) => return Ordering::Less,
            (_, None) => return Ordering::Greater,
            (Some(x), Some(y)) if x.is_ascii_digit() && y.is_ascii_digit() => {
                let take = |it: &mut std::iter::Peekable<std::str::Chars>| {
                    let mut s = String::new();
                    while let Some(c) = it.peek().filter(|c| c.is_ascii_digit()) {
                        s.push(*c);
                        it.next();
                    }
                    s.trim_start_matches('0').to_string()
                };
                let (na, nb) = (take(&mut a), take(&mut b));
                let o = na.len().cmp(&nb.len()).then(na.cmp(&nb));
                if o != Ordering::Equal {
                    return o;
                }
            }
            (Some(x), Some(y)) => {
                let o = x.to_lowercase().cmp(y.to_lowercase());
                if o != Ordering::Equal {
                    return o;
                }
                a.next();
                b.next();
            }
        }
    }
}

#[derive(Serialize, Clone, Debug)]
pub struct Track {
    pub name: String,
    pub path: String,
}

#[derive(Serialize, Debug)]
pub struct Dir {
    pub name: String,
    pub path: String,
    pub count: usize,
}

#[derive(Serialize, Debug)]
pub struct Listing {
    pub root: String,
    pub dir: String,
    pub dirs: Vec<Dir>,
    pub files: Vec<Track>,
}

fn track(p: &Path) -> Track {
    Track { name: p.file_name().unwrap_or_default().to_string_lossy().into(), path: p.to_string_lossy().into() }
}

/// real folders only: symlinks/junctions are not followed, so nothing outside the root is listed;
/// service folders like .stfolder (Syncthing) are skipped
fn entries(dir: &Path) -> (Vec<PathBuf>, Vec<PathBuf>) {
    let (mut dirs, mut files) = (vec![], vec![]);
    let Ok(rd) = fs::read_dir(dir) else { return (dirs, files) };
    for e in rd.flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue;
        }
        let Ok(ft) = e.file_type() else { continue };
        if ft.is_dir() {
            dirs.push(e.path());
        } else if ft.is_file() && is_audio(&e.path()) {
            files.push(e.path());
        }
    }
    let by_name = |a: &PathBuf, b: &PathBuf| natural_cmp(&a.file_name().unwrap().to_string_lossy(), &b.file_name().unwrap().to_string_lossy());
    dirs.sort_by(by_name);
    files.sort_by(by_name);
    (dirs, files)
}

/// on every level subfolders first, then files — the same order the browser shows
pub fn collect(dir: &Path) -> Vec<Track> {
    let (dirs, files) = entries(dir);
    let mut out: Vec<Track> = dirs.iter().flat_map(|d| collect(d)).collect();
    out.extend(files.iter().map(|f| track(f)));
    out
}

pub fn list(root: &Path, dir: &Path) -> Listing {
    let (dirs, files) = entries(dir);
    Listing {
        root: root.to_string_lossy().into(),
        dir: dir.to_string_lossy().into(),
        dirs: dirs
            .iter()
            .map(|d| Dir { name: d.file_name().unwrap().to_string_lossy().into(), path: d.to_string_lossy().into(), count: collect(d).len() })
            .collect(),
        files: files.iter().map(|f| track(f)).collect(),
    }
}

#[derive(Serialize, Clone, Debug)]
pub struct Meta {
    pub title: String,
    pub artist: String,
    pub album: String,
    pub year: Option<u32>,
    pub duration: Option<f64>,
    pub cover: Option<String>,
}

static META_CACHE: Mutex<Option<HashMap<String, Meta>>> = Mutex::new(None);
const CACHE_LIMIT: usize = 400;

pub fn meta(file: &Path) -> Result<Meta, String> {
    use lofty::prelude::*;
    let key = file.to_string_lossy().to_string();
    if let Some(m) = META_CACHE.lock().unwrap().as_ref().and_then(|c| c.get(&key)) {
        return Ok(m.clone());
    }
    let tagged = lofty::read_from_path(file).map_err(|e| e.to_string())?;
    let tag = tagged.primary_tag().or_else(|| tagged.first_tag());
    let stem = file.file_stem().unwrap_or_default().to_string_lossy().to_string();
    let get = |f: fn(&lofty::tag::Tag) -> Option<std::borrow::Cow<str>>| tag.and_then(f).map(|s| s.to_string()).filter(|s| !s.is_empty());
    // covers can be 1 MB+, the widget only needs a few dozen pixels
    let cover = tag.and_then(|t| t.pictures().first()).and_then(|p| small_cover(p.data()));
    let m = Meta {
        title: get(|t| t.title()).unwrap_or(stem),
        artist: get(|t| t.artist()).unwrap_or_default(),
        album: get(|t| t.album()).unwrap_or_default(),
        year: tag.and_then(|t| t.year()),
        duration: Some(tagged.properties().duration().as_secs_f64()).filter(|d| *d > 0.0),
        cover,
    };
    let mut cache = META_CACHE.lock().unwrap();
    let cache = cache.get_or_insert_with(HashMap::new);
    if cache.len() >= CACHE_LIMIT {
        cache.clear();
    }
    cache.insert(key, m.clone());
    Ok(m)
}

fn small_cover(bytes: &[u8]) -> Option<String> {
    let img = image::load_from_memory(bytes).ok()?.thumbnail(96, 96);
    let mut png = std::io::Cursor::new(Vec::new());
    img.write_to(&mut png, image::ImageFormat::Png).ok()?;
    Some(format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(png.into_inner())))
}

pub fn duration(file: &Path) -> Option<f64> {
    use lofty::prelude::*;
    let opts = lofty::config::ParseOptions::new().read_cover_art(false);
    let f = lofty::probe::Probe::open(file).ok()?.options(opts).read().ok()?;
    Some(f.properties().duration().as_secs_f64()).filter(|d| *d > 0.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tree() -> tempfile::TempDir {
        let t = tempfile::tempdir().unwrap();
        for rel in ["Artist/Album/02 Second.mp3", "Artist/Album/10 Tenth.flac", "Artist/Album/1 First.mp3", "Artist/Album/cover.jpg",
                    "Artist/Запах Крови.mp3", "FL/sample.wav", "loose.ogg", ".stfolder/hidden.mp3", "Artist/.cache/hidden.mp3"] {
            let p = t.path().join(rel);
            fs::create_dir_all(p.parent().unwrap()).unwrap();
            fs::write(p, b"x").unwrap();
        }
        t
    }

    #[test]
    fn inside_accepts_root_and_children_only() {
        let r = Path::new(r"C:\Music");
        assert!(is_inside(r, Path::new(r"C:\Music")));
        assert!(is_inside(r, Path::new(r"C:\music\Artist\a.mp3")));
        assert!(!is_inside(r, Path::new(r"C:\Music\..\Windows")));
        assert!(!is_inside(r, Path::new(r"C:\Music\Artist\..\..\Windows")));
        assert!(!is_inside(r, Path::new(r"C:\Music-evil\a.mp3")));
        assert!(!is_inside(r, Path::new(r"Music\a.mp3")));
    }

    #[test]
    fn list_counts_tracks_and_skips_wav_and_hidden() {
        let t = tree();
        let l = list(t.path(), t.path());
        let dirs: Vec<_> = l.dirs.iter().map(|d| (d.name.as_str(), d.count)).collect();
        assert_eq!(dirs, [("Artist", 4), ("FL", 0)]);
        assert_eq!(l.files.iter().map(|f| f.name.as_str()).collect::<Vec<_>>(), ["loose.ogg"]);
    }

    #[test]
    fn collect_is_recursive_in_natural_order() {
        let t = tree();
        let names: Vec<_> = collect(&t.path().join("Artist"))
            .iter()
            .map(|x| Path::new(&x.path).strip_prefix(t.path()).unwrap().to_string_lossy().replace('\\', "/"))
            .collect();
        assert_eq!(names, ["Artist/Album/1 First.mp3", "Artist/Album/02 Second.mp3", "Artist/Album/10 Tenth.flac", "Artist/Запах Крови.mp3"]);
    }

    #[test]
    fn natural_order() {
        assert_eq!(natural_cmp("2 a", "10 a"), Ordering::Less);
        assert_eq!(natural_cmp("abc", "ABD"), Ordering::Less);
        assert_eq!(natural_cmp("track01", "track1"), Ordering::Equal);
    }
}
