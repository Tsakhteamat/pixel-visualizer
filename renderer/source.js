// What the widget shows: its own player, another app's player (Spotify, a browser... via SMTC) or plain
// system audio. Whatever plays wins; when nothing plays, the one that played last stays on screen.
// `last` is remembered by the caller between calls.
function pickSource({ playerTrack, playerPlaying, media, last }) {
  if (playerPlaying) return { shown: 'player', last: 'player' };
  if (media && media.playing) return { shown: 'external', last: 'external' };
  if (last === 'external' && media) return { shown: 'external', last };
  if (playerTrack) return { shown: 'player', last };
  if (media) return { shown: 'external', last };
  return { shown: 'system', last };
}

// where another player is now: its position as of the last report, moved on while it plays
function mediaTime(media, now) {
  if (!media) return 0;
  const t = media.position + (media.playing && media.updatedAt ? (now - media.updatedAt) / 1000 : 0);
  return media.duration ? Math.min(Math.max(t, 0), media.duration) : Math.max(t, 0);
}

if (typeof module !== 'undefined') module.exports = { pickSource, mediaTime };
