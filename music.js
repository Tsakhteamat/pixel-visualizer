// Music folder access for the main process: listing, recursive track collection, tags.
// Every path coming from the renderer is checked to be inside the chosen music root.
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

// wav is left out on purpose: in this library it means FL Studio samples and renders, not tracks
const AUDIO_EXT = new Set(['.mp3', '.flac', '.ogg', '.opus', '.m4a', '.aac']);
const isAudio = name => AUDIO_EXT.has(path.extname(name).toLowerCase());
// service folders like .stfolder (Syncthing) are not music; symlinks/junctions are not followed
// (Dirent.isDirectory() is false for them), so nothing outside the root is ever listed
const isHiddenPath = (base, full) => path.relative(base, full).split(path.sep).some(s => s.startsWith('.'));
const collator = new Intl.Collator('uk', { numeric: true, sensitivity: 'base' });

function isInside(root, p) {
  if (!root || typeof p !== 'string') return false;
  const rel = path.relative(root, path.resolve(p));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

const track = full => ({ name: path.basename(full), path: full, url: pathToFileURL(full).href });

async function countTracks(dir) {
  try {
    const entries = await fs.promises.readdir(dir, { recursive: true, withFileTypes: true });
    return entries.filter(e => e.isFile() && isAudio(e.name) && !isHiddenPath(dir, path.join(e.parentPath ?? e.path, e.name))).length;
  } catch { return 0; }
}

async function list(root, dir) {
  const entries = await fs.promises.readdir(dir, { withFileTypes: true });
  const dirs = entries.filter(e => e.isDirectory() && !e.name.startsWith('.')).map(e => e.name).sort(collator.compare);
  const files = entries.filter(e => e.isFile() && isAudio(e.name)).map(e => e.name).sort(collator.compare);
  return {
    root, dir,
    dirs: await Promise.all(dirs.map(async name => {
      const full = path.join(dir, name);
      return { name, path: full, count: await countTracks(full) };
    })),
    files: files.map(name => track(path.join(dir, name))),
  };
}

// same order as the folder browser: on every level subfolders first, then files
function treeCompare(base) {
  return (a, b) => {
    const sa = path.relative(base, a).split(path.sep), sb = path.relative(base, b).split(path.sep);
    for (let i = 0; i < Math.min(sa.length, sb.length); i++) {
      if (sa[i] === sb[i]) continue;
      const aIsFile = i === sa.length - 1, bIsFile = i === sb.length - 1;
      if (aIsFile !== bIsFile) return aIsFile ? 1 : -1;
      return collator.compare(sa[i], sb[i]);
    }
    return sa.length - sb.length;
  };
}

async function collect(dir) {
  const entries = await fs.promises.readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter(e => e.isFile() && isAudio(e.name))
    .map(e => path.join(e.parentPath ?? e.path, e.name))
    .filter(full => !isHiddenPath(dir, full))
    .sort(treeCompare(dir))
    .map(track);
}

// music-metadata is ESM-only, load it lazily from CommonJS
let mmPromise = null;
const mm = () => (mmPromise ??= import('music-metadata'));

const metaCache = new Map(); // path -> meta (with a small cover)
const durationCache = new Map();
const CACHE_LIMIT = 400;

function remember(map, key, value) {
  map.set(key, value);
  if (map.size > CACHE_LIMIT) map.delete(map.keys().next().value);
  return value;
}

async function meta(file) {
  if (metaCache.has(file)) return metaCache.get(file);
  const { parseFile, selectCover } = await mm();
  const m = await parseFile(file, { duration: false });
  const pic = selectCover(m.common.picture);
  let cover = null;
  if (pic) {
    // covers can be 1 MB+, the widget only needs a few dozen pixels.
    // electron is required here, not at the top, so the rest of the module runs in plain node tests
    const { nativeImage } = require('electron');
    const img = nativeImage.createFromBuffer(Buffer.from(pic.data));
    if (!img.isEmpty()) cover = img.resize({ width: 96, height: 96, quality: 'good' }).toDataURL();
  }
  const base = path.basename(file, path.extname(file));
  const result = {
    title: m.common.title || base,
    artist: m.common.artist || m.common.albumartist || '',
    album: m.common.album || '',
    year: m.common.year || null,
    duration: m.format.duration || null,
    cover,
  };
  durationCache.set(file, result.duration);
  return remember(metaCache, file, result);
}

async function durations(files) {
  const { parseFile } = await mm();
  const out = [];
  for (const f of files) {
    if (!durationCache.has(f)) {
      try {
        const m = await parseFile(f, { duration: false, skipCovers: true });
        remember(durationCache, f, m.format.duration || null);
      } catch { remember(durationCache, f, null); }
    }
    out.push(durationCache.get(f));
  }
  return out;
}

module.exports = { isInside, isAudio, list, collect, meta, durations };
