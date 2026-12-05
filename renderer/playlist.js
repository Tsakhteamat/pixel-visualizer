// Folder browser: crumbs, subfolders with track counts, tracks with durations.
// Clicking a track plays that folder from it; "▶ ВСЕ" plays the folder with all subfolders.
const Playlist = (() => {
  const rows = document.getElementById('rows');
  const crumbs = document.getElementById('crumbs');
  const info = document.getElementById('pl-info');
  let listing = null, loadId = 0;

  const fmt = s => (s > 0 && isFinite(s) ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}` : '');
  const sep = p => p.split(/[\\/]/).filter(Boolean);
  const stripExt = n => n.replace(/\.[^.]+$/, '');

  // part is the skin contract name (data-part), see docs/skins.md
  function el(tag, part, text) {
    const e = document.createElement(tag);
    if (part) e.dataset.part = part;
    if (text != null) e.textContent = text;
    return e;
  }

  async function open(dir) {
    const id = ++loadId;
    let r;
    try { r = await window.viz.listDir(dir); }
    catch (e) {
      // folder vanished or was renamed: go back to the root
      console.warn('list failed:', e.message);
      if (dir) return open(null);
      r = { root: null };
    }
    if (id !== loadId) return;
    listing = r;
    render();
    // remember where the browser is, so it reopens there next time
    const browseDir = r.root && r.dir !== r.root ? r.dir : null;
    if (r.root && browseDir !== Settings.get().browseDir) window.viz.update({ browseDir });
    fillDurations(id);
  }

  function render() {
    rows.replaceChildren();
    crumbs.replaceChildren();
    if (!listing?.root) {
      const box = el('div', 'empty', 'Папку з музикою не знайдено.');
      const b = el('button', null, 'ВИБРАТИ ПАПКУ');
      b.onclick = () => window.viz.chooseRoot();
      box.append(document.createElement('br'), b);
      rows.append(box);
      info.textContent = '';
      return;
    }
    // crumbs: root name, then each folder below it
    const rootName = sep(listing.root).pop();
    const rel = sep(listing.dir).slice(sep(listing.root).length);
    const parts = [[rootName, listing.root]];
    rel.forEach((name, i) => parts.push([name, [listing.root, ...rel.slice(0, i + 1)].join('\\')]));
    parts.forEach(([name, path], i) => {
      if (i) crumbs.append(' › ');
      const a = el('a', null, name);
      a.onclick = () => open(path);
      crumbs.append(a);
    });

    if (listing.dir !== listing.root) {
      const up = el('div', 'row');
      up.dataset.dir = '';
      up.append(el('span', 'row-number', '◂'), el('span', 'row-name', '..'));
      up.onclick = () => open(parts[parts.length - 2][1]);
      rows.append(up);
    }
    for (const d of listing.dirs) {
      const r = el('div', 'row');
      r.dataset.dir = '';
      r.append(el('span', 'row-number', '▸'), el('span', 'row-name', d.name), el('span', 'row-duration', d.count || ''));
      r.onclick = () => open(d.path);
      rows.append(r);
    }
    listing.files.forEach((f, i) => {
      const r = el('div', 'row');
      r.dataset.path = f.path;
      r.append(el('span', 'row-number', String(i + 1).padStart(2, '0')), el('span', 'row-name', stripExt(f.name)), el('span', 'row-duration', ''));
      r.onclick = () => Player.playList(listing.files, i);
      rows.append(r);
    });
    if (!listing.dirs.length && !listing.files.length) rows.append(el('div', 'empty', 'Тут немає треків.'));
    info.textContent = listing.files.length ? `${listing.files.length} тр.` : `${listing.dirs.length} пап.`;
    markCurrent();
  }

  async function fillDurations(id) {
    if (!listing?.files?.length) return;
    try {
      const ds = await window.viz.durations(listing.files.map(f => f.path));
      if (id !== loadId) return;
      const fileRows = rows.querySelectorAll('[data-path]');
      ds.forEach((d, i) => { if (fileRows[i]) fileRows[i].querySelector('[data-part="row-duration"]').textContent = fmt(d); });
      const total = ds.reduce((a, d) => a + (d || 0), 0);
      info.textContent = `${listing.files.length} тр. · ${fmt(total)}`;
    } catch (e) { console.warn('durations failed:', e.message); }
  }

  // highlight the playing track with a tiny live equalizer in place of its number
  let eq = null;
  function markCurrent() {
    const cur = Player.track?.path;
    rows.querySelectorAll('[data-path]').forEach((r, i) => {
      const on = r.dataset.path === cur;
      r.toggleAttribute('data-current', on);
      const n = r.querySelector('[data-part="row-number"]');
      if (on && !n.querySelector('canvas')) {
        eq = el('canvas', 'row-eq'); eq.width = 7; eq.height = 7;
        n.replaceChildren(eq);
      } else if (!on && n.querySelector('canvas')) n.textContent = String(i + 1).padStart(2, '0');
    });
  }

  // the skin colors the equalizer through the canvas' CSS color
  function drawEq() {
    if (!eq || !eq.isConnected) return;
    const x = eq.getContext('2d');
    x.clearRect(0, 0, 7, 7);
    x.fillStyle = getComputedStyle(eq).color;
    [0, 2, 4, 6].forEach((col, k) => {
      const h = Player.playing ? 1 + Math.round(audio.bands[k * 10] * 6) : 1;
      x.fillRect(col, 7 - h, 1, h);
    });
  }

  function playAll() {
    if (!listing?.root) return;
    window.viz.collect(listing.dir).then(tracks => {
      if (!tracks.length) return;
      const start = Settings.get().shuffle ? Math.floor(Math.random() * tracks.length) : 0;
      Player.playList(tracks, start);
    }).catch(e => console.warn('collect failed:', e.message));
  }

  return {
    open, markCurrent, drawEq, playAll,
    get loaded() { return !!listing; },
    get dir() { return listing?.dir || null; },
  };
})();
