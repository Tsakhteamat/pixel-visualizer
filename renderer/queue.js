// Play order for a list of tracks: sequential or shuffled, with repeat off / all / one.
// Shuffle plays every track once per cycle; the current track stays current when toggling it.
function createQueue(rand = Math.random) {
  let tracks = [], order = [], pos = -1, shuffle = false, repeat = 'all';

  function shuffled(indices, first) {
    const rest = indices.filter(i => i !== first);
    for (let i = rest.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [rest[i], rest[j]] = [rest[j], rest[i]];
    }
    return first == null ? rest : [first, ...rest];
  }

  function rebuild(currentIndex) {
    const all = tracks.map((_, i) => i);
    order = shuffle ? shuffled(all, currentIndex) : all;
    pos = currentIndex == null ? -1 : order.indexOf(currentIndex);
  }

  const at = p => (p >= 0 && p < order.length ? tracks[order[p]] : null);

  return {
    set(list, startIndex = 0) {
      tracks = list.slice();
      rebuild(tracks.length ? Math.min(Math.max(0, startIndex), tracks.length - 1) : null);
      return at(pos);
    },
    get tracks() { return tracks; },
    get index() { return pos >= 0 ? order[pos] : -1; },
    current: () => at(pos),

    // auto = called because the track ended; only then "repeat one" replays it
    next({ auto = false } = {}) {
      if (!order.length) return null;
      if (auto && repeat === 'one') return at(pos);
      if (pos + 1 < order.length) return at(++pos);
      if (repeat === 'off' && auto) return null;
      // wrap around (manual "next" on the last track also wraps)
      if (shuffle) order = shuffled(tracks.map((_, i) => i), null);
      pos = 0;
      return at(pos);
    },

    prev() {
      if (!order.length) return null;
      pos = pos > 0 ? pos - 1 : (repeat === 'off' ? 0 : order.length - 1);
      return at(pos);
    },

    jump(trackIndex) {
      if (trackIndex < 0 || trackIndex >= tracks.length) return null;
      if (shuffle) rebuild(trackIndex);
      else pos = trackIndex;
      return at(pos);
    },

    setShuffle(on) {
      if (on === shuffle) return;
      shuffle = on;
      rebuild(pos >= 0 ? order[pos] : null);
    },
    setRepeat(r) { repeat = r; },
  };
}

if (typeof module !== 'undefined') module.exports = { createQueue };
