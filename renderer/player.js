// Built-in player: an <audio> element driven by a queue. While it plays, the visualizer
// analyses it directly; on pause/stop the source falls back to system audio.
const Player = (() => {
  const el = document.getElementById('player');
  const queue = createQueue();
  const listeners = new Set();
  let meta = null, loadId = 0, errorsInRow = 0;

  audio.attachPlayer(el);

  const emit = () => listeners.forEach(fn => fn());

  async function load(track, autoplay) {
    const id = ++loadId;
    meta = null;
    el.src = track.url;
    emit();
    if (autoplay) play();
    try {
      const m = await window.viz.meta(track.path);
      if (id === loadId) { meta = m; emit(); }
    } catch (e) {
      console.warn('tags not read:', track.path, e.message);
    }
  }

  function play() {
    if (!queue.current()) return false;
    audio.resume();
    el.play().catch(e => console.warn('play failed:', e.message));
    return true;
  }

  function playList(tracks, startIndex = 0) {
    const t = queue.set(tracks, startIndex);
    if (t) load(t, true);
  }

  function next({ auto = false } = {}) {
    const t = queue.next({ auto });
    if (t) load(t, true);
    else { el.pause(); el.currentTime = 0; } // end of the list with repeat off
  }

  function prev() {
    // like most players: first press restarts the track
    if (el.currentTime > 3) { el.currentTime = 0; return; }
    const t = queue.prev();
    if (t) load(t, true);
  }

  el.addEventListener('playing', () => {
    errorsInRow = 0;
    audio.setSource('player');
    window.viz.playerPlaying(true);
    emit();
  });
  el.addEventListener('pause', () => {
    audio.setSource('system');
    window.viz.playerPlaying(false);
    emit();
  });
  el.addEventListener('ended', () => next({ auto: true }));
  el.addEventListener('error', () => {
    console.warn('cannot play:', queue.current()?.path);
    // skip broken files, but do not spin forever over a folder of them
    if (++errorsInRow < 5) next({ auto: true });
    else { errorsInRow = 0; emit(); }
  });

  return {
    onChange: fn => listeners.add(fn),
    playList,
    next: () => next(),
    prev,
    jump(i) { const t = queue.jump(i); if (t) load(t, true); },
    toggle() {
      if (!queue.current()) return false; // caller decides what to start
      if (el.paused) play(); else el.pause();
      return true;
    },
    seek(frac) { if (el.duration) el.currentTime = Math.max(0, Math.min(1, frac)) * el.duration; },
    seekBy(sec) { if (el.duration) el.currentTime = Math.max(0, Math.min(el.duration, el.currentTime + sec)); },
    setVolume(v) { el.volume = v; },
    setShuffle(on) { queue.setShuffle(on); },
    setRepeat(r) { queue.setRepeat(r); },
    get track() { return queue.current(); },
    get tracks() { return queue.tracks; },
    get meta() { return meta; },
    get playing() { return !el.paused; },
    get time() { return el.currentTime || 0; },
    get duration() { return el.duration || meta?.duration || 0; },
  };
})();
